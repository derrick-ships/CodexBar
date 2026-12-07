import {auth,session} from './auth';
import {encrypt,decrypt,hash,randomToken} from './crypto';
import {refresh,validateEndpointUrl,validateAuthHeader} from './refresh';
import {clearOpenAIState} from './openai-limits';
import {start as oauthStart,complete as oauthComplete} from './oauth';
import {MAC_FRESH_MS,measurementKinds,prepareSnapshots,type Env,type Snapshot,type VaultEntryKind} from './types';
const bad=(message:string,status=400)=>Response.json({error:message},{status});
const string=(v:unknown):v is string=>typeof v==='string' && v.length>0 && v.length<=2048;
// Provider ids may carry a multi-account suffix (`openai:work`), so colons are
// allowed after the first character. The base id is the part before the colon.
const PROVIDER_ID=/^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const isObject=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v);
// Bounded optional string: null/undefined pass, otherwise must be a string within `max` chars.
const optionalString=(v:unknown,max=2048):boolean=>v==null || (typeof v==='string' && v.length<=max);
// `sink.sessionCookie` carries a slid session's refreshed Set-Cookie from the auth
// check back up to `fetch`, which appends it to whatever response the route produced
// (so headers a route already set, like the PKCE cookie clear, are preserved).
type Sink = {sessionCookie:string|null};
async function handler(r:Request, env:Env, sink:Sink):Promise<Response> { const url=new URL(r.url), p=url.pathname, method=r.method;
 if(!p.startsWith('/api/')) return env.ASSETS.fetch(r);
 if(p.startsWith('/api/auth/')) { if(method==='POST' && r.headers.has('Origin') && r.headers.get('Origin')!==url.origin) return bad('Forbidden',403); return auth(r,env); }
 // Older pairing screens supplied a base URL ending in /api to clients that append /api/sync.
 if((p==='/api/sync' || p==='/api/api/sync') && method==='POST') return acceptMacSync(r,env);
 const authed=await session(r,env); if(!authed) return bad('Unauthorized',401); const user=authed.user;
 // A session inside its sliding window was just extended; hand the refreshed
 // cookie to the outer fetch so it rides on whatever response this route returns.
 if(authed.refreshCookie) sink.sessionCookie=authed.refreshCookie;
 if(!['GET','HEAD'].includes(method) && r.headers.has('Origin') && r.headers.get('Origin')!==url.origin) return bad('Forbidden',403);
 if(p==='/api/oauth/start' && method==='POST') return oauthStart(r,env);
 if(p==='/api/oauth/complete' && method==='POST') return oauthComplete(r,env);
 if(p==='/api/vault' && method==='GET') return listVault(env);
 const vault=p.match(/^\/api\/vault\/([^/]+)$/);
 let entryId='';
 if(vault) {
   try { entryId=decodeURIComponent(vault[1]); } catch { return bad('Invalid account id'); }
   if(!string(entryId)) return bad('Invalid account id');
   if(method==='DELETE') return deleteVault(env,entryId);
   if(method==='PUT') return putVault(r,env,entryId,url.searchParams.get('refresh')==='1');
 }
 const snapshotPath=p.match(/^\/api\/snapshots\/([^/]+)$/); if(snapshotPath && method==='DELETE') { let providerId:string; try { providerId=decodeURIComponent(snapshotPath[1]); } catch { return bad('Invalid provider id'); } await env.DB.prepare('DELETE FROM snapshots WHERE provider_id = ?').bind(providerId).run(); return new Response(null,{status:204}); }
 if(p==='/api/device-tokens' && method==='POST') { const b:unknown=await r.json(); if(!isObject(b)||!string(b.name)) return bad('Invalid name'); const id=crypto.randomUUID(), token=randomToken(), created_at=new Date().toISOString(); await env.DB.prepare('INSERT INTO device_tokens (id,name,token_hash,created_at) VALUES (?,?,?,?)').bind(id,b.name,await hash(token),created_at).run(); return Response.json({id,name:b.name,token,created_at},{status:201}); }
 if(p==='/api/device-tokens' && method==='GET') return Response.json((await env.DB.prepare('SELECT id,name,last_seen_at,created_at FROM device_tokens ORDER BY created_at').all()).results);
 const device=p.match(/^\/api\/device-tokens\/([^/]+)$/); if(device && method==='DELETE') { await env.DB.prepare('DELETE FROM device_tokens WHERE id = ?').bind(device[1]).run(); return new Response(null,{status:204}); }
 if(p==='/api/refresh' && method==='POST') {
   const counts=await refresh(env);
   const failures=counts.providerFailures+counts.writeFailures;
   const totalFailure=failures>0 && counts.updated===0 && counts.skipped===0;
   const error=counts.writeFailures ? 'Some readings could not be saved.' : 'Some accounts could not refresh.';
   return Response.json({ok:failures===0,...counts,...(failures ? {error} : {})},
     {status:totalFailure ? (counts.writeFailures ? 503 : 502) : 200});
 }
 if(p==='/api/dashboard' && method==='GET') return dashboard(env,user.github_login);
 return bad('Not found',404);
}
export default {async fetch(r:Request,env:Env):Promise<Response> { const sink:Sink={sessionCookie:null}; try {const response=await handler(r,env,sink); if(new URL(r.url).pathname.startsWith('/api/')) { const headers=new Headers(response.headers); headers.set('Cache-Control','no-store'); if(sink.sessionCookie) headers.append('Set-Cookie',sink.sessionCookie); return new Response(response.body,{status:response.status,statusText:response.statusText,headers}); } return response;} catch(e) { if(e instanceof SyntaxError) return bad('Invalid JSON'); return bad('Internal server error',500); } }, async scheduled(_event:ScheduledController,env:Env,ctx:ExecutionContext) {ctx.waitUntil(refresh(env));}};

async function acceptMacSync(r:Request, env:Env) {
  const token=r.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
  if(!token) return bad('Unauthorized',401);
  const device=await env.DB.prepare('SELECT id FROM device_tokens WHERE token_hash=?').bind(await hash(token)).first<{id:string}>();
  if(!device) return bad('Unauthorized',401);
  const body:unknown=await r.json();
  if(!Array.isArray(body) || body.length>500) return bad('Expected snapshots array');
  const now=new Date().toISOString();
  const snapshots:Snapshot[]=[];
  for(const x of body) {
    if(!isObject(x) || !string(x.provider_id) || !string(x.display_name) ||
       !['ok','error','stale'].includes(String(x.status)) ||
       ['remaining_usd','limit_usd','remaining_percent'].some(k=>x[k]!=null && (typeof x[k]!=='number' || !Number.isFinite(x[k])))) return bad('Invalid snapshot');
    if(!optionalString(x.primary_label)) return bad('Invalid primary_label');
    for(const key of ['reset_at','observed_at']) {
      const v=x[key];
      if(v!=null && (!string(v) || !Number.isFinite(Date.parse(v)))) return bad('Invalid '+key);
    }
    if(!optionalString(x.details_json)) return bad('Invalid details_json');
    if(typeof x.details_json==='string') {
      try {JSON.parse(x.details_json);} catch {return bad('Invalid details_json');}
    }
    if(x.measurement_kind!=null && !measurementKinds.some(kind=>kind===x.measurement_kind)) return bad('Invalid measurement_kind');
    if(x.currency!=null && (typeof x.currency!=='string' || !/^[A-Z]{3}$/.test(x.currency))) return bad('Invalid currency');
    const observed=x.observed_at ? new Date(Math.min(Date.parse(x.observed_at as string),Date.parse(now))).toISOString() : now;
    // Old Mac senders used remaining_usd for budget headroom. The unit is known,
    // but those untyped rows cannot safely contribute to a verified balance.
    snapshots.push({provider_id:x.provider_id,display_name:x.display_name,source:'mac',status:x.status as Snapshot['status'],
      primary_label:x.primary_label as string|null,remaining_usd:x.remaining_usd as number|null,limit_usd:x.limit_usd as number|null,
      remaining_percent:x.remaining_percent as number|null,reset_at:x.reset_at as string|null,details_json:x.details_json as string|null,
      measurement_kind:(x.measurement_kind as Snapshot['measurement_kind']) ?? 'unknown',currency:x.currency as string|null,
      updated_at:observed,last_attempt_at:now});
  }
  const statements:D1PreparedStatement[]=[];
  for(let i=0;i<snapshots.length;i+=40) statements.push(prepareSnapshots(env.DB,snapshots.slice(i,i+40)));
  const writeCount=statements.length;
  statements.push(env.DB.prepare('UPDATE device_tokens SET last_seen_at=? WHERE id=?').bind(now,device.id));
  if(snapshots.some(s=>s.status==='ok')) {
    statements.push(env.DB.prepare(`INSERT INTO sync_metadata(source,updated_at)
      SELECT 'mac',max(last_success_at) FROM snapshots WHERE source='mac' AND last_attempt_at=? AND status='ok'
      HAVING count(*)>0 ON CONFLICT(source) DO UPDATE SET updated_at=max(sync_metadata.updated_at,excluded.updated_at)`).bind(now));
  }
  const results=await env.DB.batch(statements);
  const updated=results.slice(0,writeCount).reduce((n,result)=>n+result.meta.changes,0);
  return Response.json({updated});
}

interface VaultRow {id:string;provider_id:string;label:string;kind:VaultEntryKind;encrypted_payload:string;iv:string;updated_at:string}
async function listVault(env:Env) {
  const entries=(await env.DB.prepare('SELECT * FROM vault_entries ORDER BY label,id').all<VaultRow>()).results;
  const result=await Promise.all(entries.map(async ({encrypted_payload,iv,...entry})=>{
    try {
      const c=await decrypt(env.VAULT_MASTER_KEY,encrypted_payload,iv);
      return {...entry,configured:true,
        monthlyBudgetUSD:c.monthlyBudgetUSD,monthlyBudget:c.monthlyBudget,resetDayOfMonth:c.resetDayOfMonth,
        apiKeyId:c.apiKeyId,organizationId:c.organizationId,creditBalance:c.creditBalance,currency:c.currency,
        ...(c.manual === true ? {manual:true} : {}),
        renewalAt:typeof c.renewalAt === 'string' ? c.renewalAt : undefined,
        ...(entry.kind==='custom_endpoint'?{url:typeof c.url==='string'?c.url.split(/[?#]/)[0]:undefined,
          authHeader:c.authHeader,authPrefix:c.authPrefix,remainingPath:c.remainingPath,limitPath:c.limitPath,resetAtPath:c.resetAtPath}:{})};
    } catch {return {...entry,configured:false,decrypt_error:true};}
  }));
  return Response.json(result);
}

// True when the incoming OpenAI key or organization differs from what is stored.
// An unreadable stored config counts as changed, since replacing it is the fix.
async function openaiCredentialChanged(env:Env, existing:VaultRow, next:Record<string,unknown>):Promise<boolean> {
  try {
    const old=await decrypt(env.VAULT_MASTER_KEY,existing.encrypted_payload,existing.iv);
    return String(old.adminApiKey ?? '').trim() !== String(next.adminApiKey ?? '').trim()
      || String(old.organizationId ?? '').trim() !== String(next.organizationId ?? '').trim();
  } catch { return true; }
}

async function deleteVault(env:Env,id:string) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM snapshots WHERE provider_id=(SELECT provider_id FROM vault_entries WHERE id=?)
      AND NOT EXISTS (SELECT 1 FROM vault_entries other WHERE other.provider_id=snapshots.provider_id AND other.id<>?)`).bind(id,id),
    env.DB.prepare('DELETE FROM vault_entries WHERE id=?').bind(id),
    env.DB.prepare('DELETE FROM openai_api_state WHERE account_id=?').bind(id),
  ]);
  return new Response(null,{status:204});
}

async function putVault(r:Request, env:Env, id:string, refreshNow:boolean) {
  const b:unknown=await r.json();
  if(!isObject(b) || !string(b.provider_id) || !PROVIDER_ID.test(b.provider_id) || !string(b.label) ||
    !['api_key','openai_budget','custom_endpoint'].includes(String(b.kind)) || !isObject(b.config)) return bad('Invalid entry');
  const c=b.config;
  if(b.kind==='api_key' && !string(c.secret)) return bad('Invalid secret');
  if(b.kind==='openai_budget' && (!string(c.adminApiKey) || typeof c.monthlyBudgetUSD!=='number' ||
    !Number.isFinite(c.monthlyBudgetUSD) || c.monthlyBudgetUSD<=0 || !Number.isInteger(c.resetDayOfMonth) ||
    Number(c.resetDayOfMonth)<1 || Number(c.resetDayOfMonth)>31)) return bad('Invalid budget');
  if(b.kind==='custom_endpoint') {
    try {validateEndpointUrl(c.url); validateAuthHeader(c.authHeader);} catch {return bad('Invalid endpoint');}
    if(!string(c.remainingPath)) return bad('Invalid endpoint');
  }
  // Older PWA clients put a named account in the path but only the provider type
  // in the body. A legacy opaque credential id may also differ from provider_id.
  const account=id.startsWith(b.provider_id+':') ? id : b.provider_id;
  if(!PROVIDER_ID.test(account)) return bad('Invalid account id');
  const existing=await env.DB.prepare('SELECT * FROM vault_entries WHERE id=?').bind(id).first<VaultRow>();
  const creating=r.headers.get('If-None-Match')==='*';
  const updating=r.headers.get('If-Match')==='*';
  if(((creating || updating) && !existing || id.includes(':')) && id!==account) return bad('Account id does not match the provider.',400);
  if(creating && existing) return bad('An account with this name already exists.',409);
  if(updating && !existing) return bad('Account no longer exists.',404);
  if(existing && existing.provider_id!==account) return bad('Account identity cannot be changed.',409);
  // Query parameters are intentionally omitted from the settings response.
  // Preserve the configured URL when rotating a credential for the same path.
  if(existing?.kind==='custom_endpoint' && b.kind==='custom_endpoint' && typeof c.url==='string') {
    try {
      const old=await decrypt(env.VAULT_MASTER_KEY,existing.encrypted_payload,existing.iv);
      if(typeof old.url==='string' && old.url.split(/[?#]/)[0]===c.url) c.url=old.url;
    } catch { /* Allow replacing unreadable credentials. */ }
  }
  // A reconnect for an OpenAI credential is a *changed* key or organization;
  // re-saving the same one must not lift its poll cooldown.
  const reconnected = existing?.kind==='openai_budget' && b.kind==='openai_budget' && await openaiCredentialChanged(env,existing,c);
  const encrypted=await encrypt(env.VAULT_MASTER_KEY,c);
  const now=new Date().toISOString();
  const result=existing
    ? await env.DB.prepare(`UPDATE vault_entries SET label=?,kind=?,encrypted_payload=?,iv=?,updated_at=?
        WHERE id=? AND encrypted_payload=?`).bind(b.label,b.kind,encrypted.encrypted_payload,encrypted.iv,now,id,existing.encrypted_payload).run()
    : await env.DB.prepare(`INSERT INTO vault_entries(id,provider_id,label,kind,encrypted_payload,iv,updated_at)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).bind(id,account,b.label,b.kind,encrypted.encrypted_payload,encrypted.iv,now).run();
  if(!result.meta.changes) return bad(existing?'Account changed. Reload and retry.':'An account with this name already exists.',409);
  // Retire the old credential's backoff streak so the next refresh tries the new
  // key; a server-directed Retry-After is preserved inside clearOpenAIState.
  if(reconnected) await clearOpenAIState(env.DB,id,Date.now());
  if(!refreshNow) return Response.json({id});
  const outcome=await refresh(env,undefined,id);
  const snapshot=await env.DB.prepare('SELECT * FROM snapshots WHERE provider_id=?').bind(account).first<Snapshot>();
  return Response.json({id,refresh:outcome,...(snapshot?{snapshot}:{})});
}

async function dashboard(env:Env,login:string) {
  const [snapshotRows,metadataRows]=await env.DB.batch<Snapshot|{source:string;updated_at:string}>([
    env.DB.prepare('SELECT * FROM snapshots ORDER BY display_name COLLATE NOCASE, provider_id'),
    env.DB.prepare('SELECT source,updated_at FROM sync_metadata'),
  ]);
  const now=Date.now();
  const snapshots=(snapshotRows.results as Snapshot[]).map(s=>{
    const freshFor=s.source==='mac'?MAC_FRESH_MS:45*60_000;
    const observed=Date.parse(s.last_success_at ?? s.updated_at);
    if(s.status==='ok' && (!Number.isFinite(observed) || now-observed>freshFor)) s.status='stale';
    s.measurement_kind??='unknown';
    return s;
  });
  const verified=snapshots.filter(s=>s.status==='ok' && s.measurement_kind==='balance' && s.currency==='USD' && s.remaining_usd!=null);
  const last=(source:string)=>(metadataRows.results as {source:string;updated_at:string}[]).find(row=>row.source===source)?.updated_at ?? null;
  return Response.json({user:login,snapshots,summary:{total_remaining_usd:verified.reduce((sum,s)=>sum+s.remaining_usd!,0),
    verified_usd_accounts:verified.length,active_providers:snapshots.filter(s=>s.status==='ok').length,
    last_mac_sync_at:last('mac'),last_cloud_refresh_at:last('cloud')}});
}
