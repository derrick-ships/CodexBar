import {applyMigrations} from './migrations';
import {beforeAll, afterAll, beforeEach, describe, it, expect, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import worker from '../src/worker/index';
import {hash} from '../src/worker/crypto';
import {refresh} from '../src/worker/refresh';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
let db:any; const env:any={VAULT_MASTER_KEY:btoa('a'.repeat(32)),GITHUB_CLIENT_ID:'client',GITHUB_CLIENT_SECRET:'fake',ALLOWED_GITHUB_LOGIN:'derrick-ships'};
const ctx:any={waitUntil(){}};
const request=async(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request('https://example.com'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const logged=(path:string,method='GET',body?:unknown)=>request(path,method,body,{Cookie:'session=test-session'});
beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; await applyMigrations(db);});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata','openai_api_state','openai_api_leases','openai_api_scopes']) await db.prepare(`DELETE FROM ${table}`).run(); await db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').bind(await hash('test-session'),'derrick-ships','2099-01-01','2025-01-01').run();});
afterAll(async()=>{await mf.dispose();});
describe('Worker API',()=>{
 it.each([['derrick-ships',302],['intruder',403]])('OAuth allowlist %s',async(login,status)=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({access_token:'fake'})).mockResolvedValueOnce(Response.json({login}))); const res=await request('/api/auth/github/callback?code=123&state=abc','GET',undefined,{Cookie:'oauth_state=abc'}); expect(res.status).toBe(status); expect(res.headers.get('set-cookie')?.includes('session=') ?? false).toBe(status===302); vi.unstubAllGlobals();});
 it('stores encrypted vault and never returns secrets',async()=>{const secret='private-example'; expect((await logged('/api/vault/a','PUT',{provider_id:'refuseless',label:'Refuseless',kind:'api_key',config:{secret}})).status).toBe(200); expect(JSON.stringify(await (await logged('/api/vault')).json())).not.toContain(secret); expect(JSON.stringify(await db.prepare('SELECT * FROM vault_entries').all())).not.toContain(secret); expect((await logged('/api/vault/a','DELETE')).status).toBe(204); expect(await (await logged('/api/vault')).json()).toEqual([]);});
 it('mints a token, authenticates sync and merges dashboard',async()=>{const created=await (await logged('/api/device-tokens','POST',{name:'Mac'})).json() as any; expect(created.token).toBeTruthy(); expect(JSON.stringify(await (await logged('/api/device-tokens')).json())).not.toContain(created.token); const body=[{provider_id:'mac-provider',display_name:'Mac provider',status:'ok',remaining_usd:12,measurement_kind:'balance',currency:'USD'}]; expect((await request('/api/sync','POST',body)).status).toBe(401); expect((await request('/api/sync','POST',body,{Authorization:`Bearer ${created.token}`})).status).toBe(200); await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('cloud','Cloud','cloud','ok',8,'2025-01-01')").run(); const dashboard=await (await logged('/api/dashboard')).json() as any; expect(dashboard.snapshots).toHaveLength(2); expect(dashboard.summary.total_remaining_usd).toBe(12); expect(dashboard.snapshots.find((s:any)=>s.provider_id==='cloud').status).toBe('stale'); expect(dashboard.summary.last_mac_sync_at).toBeTruthy(); expect((await logged('/api/device-tokens/'+created.id,'DELETE')).status).toBe(204); expect((await request('/api/sync','POST',body,{Authorization:`Bearer ${created.token}`})).status).toBe(401);});
 it('refreshes all three cloud providers',async()=>{for(const [id,kind,config] of [['refuseless','api_key',{secret:'fake'}],['openai','openai_budget',{adminApiKey:'fake',monthlyBudgetUSD:100,resetDayOfMonth:31}],['custom','custom_endpoint',{url:'https://example.net/data',remainingPath:'credits.left',limitPath:'credits.total',resetAtPath:'reset',currency:'USD'}]] as const) expect((await logged('/api/vault/'+id,'PUT',{provider_id:id,label:id,kind,config})).status).toBe(200); vi.stubGlobal('fetch',vi.fn(async(input:any)=>{const url=String(input); if(url.includes('refuseless')) return Response.json({available:25,balance:30,reserved:5,key_limit:50,key_spent:20}); if(url.includes('openai')) {expect(url).toContain('start_time=1740700800');return Response.json({data:[{results:[{amount:{value:30}}]}]});} return Response.json({credits:{left:4,total:10},reset:'2025-04-01'});})); await refresh(env,new Date('2025-03-01T12:00:00Z')); const rows=(await db.prepare('SELECT * FROM snapshots ORDER BY provider_id').all()).results; expect(rows.map((x:any)=>[x.provider_id,x.remaining_usd,x.limit_usd])).toEqual([['custom',4,10],['openai',70,100],['refuseless',25,50]]); expect(rows[1].reset_at).toBe('2025-03-31T00:00:00.000Z'); vi.unstubAllGlobals();});
});
describe('DELETE removes the dashboard card, not just the vault row',()=>{
 const seedSnapshot=(providerId:string,display='Anthropic')=>db.prepare('INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES (?,?,?,?,?,?)').bind(providerId,display,'cloud','ok',10,'2025-01-01').run();
 const snapshotRow=async(providerId:string)=>db.prepare('SELECT provider_id,display_name FROM snapshots WHERE provider_id = ?').bind(providerId).first();
 const put=async(id:string,providerId:string)=>logged('/api/vault/'+id,'PUT',{provider_id:providerId,label:providerId,kind:'api_key',config:{secret:'s'+id}});

 it('drops the matching snapshot when its last vault entry is removed',async()=>{
  await put('cp-1','claudeplatform');
  await seedSnapshot('claudeplatform');
  expect(await (await logged('/api/dashboard')).json()).toMatchObject({snapshots:[{provider_id:'claudeplatform'}]});
  expect((await logged('/api/vault/cp-1','DELETE')).status).toBe(204);
  expect(await snapshotRow('claudeplatform')).toBeNull();
  expect(await (await logged('/api/vault')).json()).toEqual([]);
  expect((await (await logged('/api/dashboard')).json() as any).snapshots).toEqual([]);
 });

 it('rejects a second credential that would take over the same snapshot',async()=>{
  expect((await put('cp-1','claudeplatform')).status).toBe(200);
  expect((await put('cp-2','claudeplatform')).status).toBe(409);
  await seedSnapshot('claudeplatform');
  expect((await logged('/api/vault/cp-2','DELETE')).status).toBe(204);
  expect(await snapshotRow('claudeplatform')).not.toBeNull();
  expect((await logged('/api/vault/cp-1','DELETE')).status).toBe(204);
  expect(await snapshotRow('claudeplatform')).toBeNull();
 });

 it('leaves unrelated provider snapshots untouched',async()=>{
  await put('cp-1','claudeplatform');
  await seedSnapshot('claudeplatform');
  await seedSnapshot('refuseless','Refuseless');
  await logged('/api/vault/cp-1','DELETE');
  expect(await snapshotRow('refuseless')).toMatchObject({provider_id:'refuseless'});
 });

 it('deletes a bare Mac-synced snapshot through DELETE /api/snapshots/:providerId',async()=>{
  await seedSnapshot('mac-only','Mac Only');
  expect((await logged('/api/snapshots/mac-only','DELETE')).status).toBe(204);
  expect(await snapshotRow('mac-only')).toBeNull();
  expect((await (await logged('/api/dashboard')).json() as any).snapshots).toEqual([]);
 });

 it('decodes a provider id that needed URL encoding',async()=>{
  await seedSnapshot('provider/with space','Encoded');
  expect((await logged('/api/snapshots/provider%2Fwith%20space','DELETE')).status).toBe(204);
  expect(await snapshotRow('provider/with space')).toBeNull();
 });

 it('requires a session for both deletes',async()=>{
  await put('cp-1','claudeplatform');
  await seedSnapshot('claudeplatform');
  await seedSnapshot('mac-only','Mac Only');
  expect((await request('/api/vault/cp-1','DELETE')).status).toBe(401);
  expect((await request('/api/snapshots/mac-only','DELETE')).status).toBe(401);
  expect(await snapshotRow('claudeplatform')).not.toBeNull();
  expect(await snapshotRow('mac-only')).not.toBeNull();
 });

 it('is a no-op 204 for an unknown vault id or snapshot id',async()=>{
  expect((await logged('/api/vault/missing','DELETE')).status).toBe(204);
  expect((await logged('/api/snapshots/missing','DELETE')).status).toBe(204);
 });
});
describe('Sliding 90-day sessions',()=>{
 const DAY=86_400_000;
 const sessionRow=async()=>db.prepare("SELECT expires_at FROM sessions WHERE id = ?").bind(await hash('test-session')).first() as Promise<any>;
 const setExpiry=async(ms:number)=>db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').bind(new Date(Date.now()+ms).toISOString(),await hash('test-session')).run();

 it('issues a 90-day session on GitHub sign-in', async () => {
   await db.prepare('DELETE FROM sessions').run();
   vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({access_token:'fake'})).mockResolvedValueOnce(Response.json({login:'derrick-ships'})));
   const before = Date.now();
   const res = await request('/api/auth/github/callback?code=123&state=abc','GET',undefined,{Cookie:'oauth_state=abc'});
   expect(res.status).toBe(302);
   expect(res.headers.get('set-cookie')).toContain('Max-Age=7776000');
   const row:any = await db.prepare('SELECT expires_at AS expiry FROM sessions').first();
   expect(Date.parse(row.expiry) - before).toBeGreaterThanOrEqual(89.99 * DAY);
   expect(Date.parse(row.expiry) - before).toBeLessThanOrEqual(90 * DAY + 5000);
   vi.unstubAllGlobals();
 });

 it('leaves a session with more than 60 days left untouched', async () => {
   await setExpiry(75 * DAY);
   const original = (await sessionRow()).expires_at;
   const res = await logged('/api/dashboard');
   expect(res.status).toBe(200);
   expect(res.headers.get('set-cookie')).toBeNull();
   expect((await sessionRow()).expires_at).toBe(original);
 });

 it('slides a session with under 60 days left to a full 90 days and refreshes the cookie', async () => {
   await setExpiry(30 * DAY);
   const before = Date.now();
   const res = await logged('/api/dashboard');
   expect(res.status).toBe(200);
   const cookie = res.headers.get('set-cookie') ?? '';
   expect(cookie).toContain('session=test-session');
   expect(cookie).toContain('HttpOnly');
   expect(cookie).toContain('SameSite=Lax');
   expect(cookie).toContain('Max-Age=7776000');
   const expiry = Date.parse((await sessionRow()).expires_at);
   expect(expiry - before).toBeGreaterThanOrEqual(89.99 * DAY);
   expect(expiry - before).toBeLessThanOrEqual(90 * DAY + 5000);
 });

 it('rejects and does not slide an already-expired session', async () => {
   await setExpiry(-DAY);
   const res = await logged('/api/dashboard');
   expect(res.status).toBe(401);
   expect(res.headers.get('set-cookie')).toBeNull();
 });

 it('slides the session on any authenticated request, not just GET', async () => {
   await setExpiry(10 * DAY);
   const cookie = await (await logged('/api/oauth/start','POST',{provider:'codex'})).headers.get('set-cookie') ?? '';
   expect(cookie).toContain('session=test-session');
   expect(cookie).toContain('Max-Age=7776000');
 });
});

describe('audit regressions',()=>{
  it.each(['/api/sync', '/api/api/sync'])('records Mac contact separately from usage on %s', async(path) => {
    const created = await (await logged('/api/device-tokens', 'POST', { name: 'Office Mac' })).json() as { token: string };
    const devices = async () => (await logged('/api/device-tokens')).json();
    expect(await devices()).toMatchObject([{ name: 'Office Mac', last_seen_at: null }]);
    expect((await logged(path, 'POST', [])).status).toBe(401);
    expect((await request(path, 'POST', [], { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await request(path, 'POST', [], { Authorization: 'Bearer ' + created.token })).status).toBe(200);
    expect(await devices()).toMatchObject([{ name: 'Office Mac', last_seen_at: expect.any(String) }]);
    expect(await (await logged('/api/dashboard')).json()).toMatchObject({ summary: { last_mac_sync_at: null } });
  });

  it('saves two named accounts, rejects duplicate creation and removes only the requested credential', async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({creditCount:17})));
    try {
      const headers={Cookie:'session=test-session','If-None-Match':'*'};
      const put=(name:string)=>request('/api/vault/scrapecreators%3A'+name+'?refresh=1','PUT',{
        provider_id:'scrapecreators',label:name,kind:'api_key',config:{secret:'synthetic-account-key'},
      },headers);
      const created=await Promise.all([put('work'),put('work'),put('personal')]);
      expect(created.map(r=>r.status).sort()).toEqual([200,200,409]);
      const entries:any=await (await logged('/api/vault')).json();
      expect(entries.map((row:any)=>row.id)).toEqual(['scrapecreators:personal','scrapecreators:work']);
      expect((await (await logged('/api/dashboard')).json() as any).snapshots).toHaveLength(2);
      await logged('/api/vault/'+encodeURIComponent(entries[0].id),'DELETE');
      expect((await (await logged('/api/vault')).json() as any[]).map(e=>e.id)).toEqual(['scrapecreators:work']);
      expect((await (await logged('/api/dashboard')).json() as any).snapshots.map((s:any)=>s.provider_id)).toEqual(['scrapecreators:work']);
      expect((await request('/api/vault/scrapecreators%3Apersonal','PUT',{
        provider_id:'scrapecreators:personal',label:'Personal',kind:'api_key',config:{secret:'dummy'},
      },{Cookie:'session=test-session','If-Match':'*'})).status).toBe(404);
    } finally {vi.unstubAllGlobals();}
  });

  it('rolls back earlier groups and the device heartbeat on a rejected snapshot', async()=>{
    const token:any=await (await logged('/api/device-tokens','POST',{name:'fixture'})).json();
    await db.prepare("CREATE TRIGGER reject_row BEFORE INSERT ON snapshots WHEN NEW.provider_id='row-48' BEGIN SELECT RAISE(ABORT,'test'); END").run();
    try {
      const rows=Array.from({length:50},(_,n)=>({provider_id:'row-'+n,display_name:'Fixture',status:'ok'}));
      expect((await request('/api/sync','POST',rows,{Authorization:'Bearer '+token.token})).status).toBe(500);
      expect((await db.prepare('SELECT count(*) AS n FROM snapshots').first()).n).toBe(0);
      expect((await db.prepare('SELECT last_seen_at FROM device_tokens WHERE id=?').bind(token.id).first()).last_seen_at).toBeNull();
      expect(await db.prepare("SELECT * FROM sync_metadata WHERE source='mac'").first()).toBeNull();
    } finally {await db.prepare('DROP TRIGGER reject_row').run();}
  });

  it('retains a failed Mac account’s last measured amount and timestamp without counting it as live cash',async()=>{
    const token:any=await (await logged('/api/device-tokens','POST',{name:'fixture'})).json();
    const fields={provider_id:'account',display_name:'Account'};
    const send=(row:any)=>request('/api/sync','POST',[{...fields,...row}],{Authorization:'Bearer '+token.token});
    const observed=new Date(Date.now()-60_000).toISOString();
    expect((await send({status:'ok',remaining_usd:12,currency:'USD',measurement_kind:'balance',observed_at:observed})).status).toBe(200);
    expect((await send({status:'error',details_json:'{"error":"Needs login"}'})).status).toBe(200);
    const dash:any=await (await logged('/api/dashboard')).json();
    expect(dash.snapshots[0]).toMatchObject({remaining_usd:12,status:'error',last_success_at:observed,measurement_kind:'balance'});
    expect(dash.summary).toMatchObject({verified_usd_accounts:0,total_remaining_usd:0,active_providers:0,last_mac_sync_at:observed});
  });

  it('returns safe configuration for credential editing',async()=>{
    const result=await logged('/api/vault/exa%3Awork','PUT',{provider_id:'exa:work',label:'Exa',kind:'api_key',
      config:{secret:'private-secret',monthlyBudgetUSD:9,resetDayOfMonth:7,apiKeyId:'managed-id'}});
    expect(result.status).toBe(200);
    const rows=await (await logged('/api/vault')).json() as any[];
    expect(rows[0]).toMatchObject({id:'exa:work',provider_id:'exa:work',apiKeyId:'managed-id',monthlyBudgetUSD:9,resetDayOfMonth:7});
    expect(JSON.stringify(rows)).not.toContain('private-secret');
  });

  it('round-trips a manual plan and surfaces its provenance and renewal without a secret',async()=>{
    const renewal='2026-12-28';
    expect((await logged('/api/vault/higgsfield-plan','PUT',{provider_id:'higgsfield-plan',
      label:'Higgsfield Plan',kind:'api_key',
      config:{manual:true,secret:'manual',creditBalance:40,monthlyBudget:100,renewalAt:new Date(renewal).toISOString()}})).status).toBe(200);
    const rows=await (await logged('/api/vault')).json() as any[];
    expect(rows[0]).toMatchObject({id:'higgsfield-plan',manual:true,creditBalance:40,monthlyBudget:100,renewalAt:new Date(renewal).toISOString()});
    /* The sentinel credential never leaves the vault. */
    expect(JSON.stringify(rows)).not.toContain('"secret"');
    /* A refresh stamps the reading and carries the user's date — no network call. */
    vi.stubGlobal('fetch',vi.fn());
    await refresh(env,new Date('2026-12-01T12:00:00Z'));
    vi.unstubAllGlobals();
    const row=await db.prepare("SELECT * FROM snapshots WHERE provider_id='higgsfield-plan'").first() as any;
    expect(row.reset_at).toBe(new Date(renewal).toISOString());
    expect(JSON.parse(row.details_json)).toMatchObject({manual:true,renewal_at:new Date(renewal).toISOString()});
  });
});

it('records the Mac device heartbeat without creating missing cards or replacing a cloud reading on Mac failure',async()=>{
  const token:any=await (await logged('/api/device-tokens','POST',{name:'test'})).json();
  await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,updated_at) VALUES ('codex','Codex','cloud','ok',?)").bind(new Date().toISOString()).run();
  const failures=['codex','claude'].map(id=>({provider_id:id,display_name:id,status:'error',details_json:'{"error":"No credentials"}'}));
  const res=await request('/api/sync','POST',failures,{Authorization:'Bearer '+token.token});
  expect(await res.json()).toEqual({updated:0});
  const dash:any=await (await logged('/api/dashboard')).json();
  expect(dash.snapshots).toHaveLength(1);
  expect(dash.snapshots[0]).toMatchObject({provider_id:'codex',source:'cloud',status:'ok'});
  expect(dash.summary.last_mac_sync_at).toBeNull();
  expect((await db.prepare('SELECT last_seen_at FROM device_tokens').first()).last_seen_at).toBeTruthy();
});

it('reports total upstream failure, partial success and complete storage failure to manual refresh', async()=>{
  const seed=(id:string)=>logged('/api/vault/'+id,'PUT',{provider_id:id,label:id,kind:'api_key',config:{secret:'fixture'}});
  await seed('gemini');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:403})));
  try {
    const total=await logged('/api/refresh','POST');
    expect(total.status).toBe(502);
    expect(await total.json()).toMatchObject({ok:false,updated:0,providerFailures:1,writeFailures:0});
    await seed('refuseless');
    vi.stubGlobal('fetch',vi.fn(async(input:string)=>String(input).includes('refuseless')?Response.json({available:9}):new Response(null,{status:403})));
    const partial=await logged('/api/refresh','POST');
    expect(partial.status).toBe(200);
    expect(await partial.json()).toMatchObject({ok:false,updated:1,providerFailures:1,writeFailures:0});
    await db.prepare("CREATE TRIGGER reject_writes BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT,'fixture'); END").run();
    try {
      const storage=await logged('/api/refresh','POST');
      expect(storage.status).toBe(503);
      expect(await storage.json()).toMatchObject({ok:false,updated:0,writeFailures:2});
    } finally {await db.prepare('DROP TRIGGER reject_writes').run();}
  } finally {vi.unstubAllGlobals();}
});
