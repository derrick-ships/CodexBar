import {applyMigrations} from './migrations';
import {beforeAll, afterAll, beforeEach, describe, it, expect, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import worker from '../src/worker/index';
import {hash, encrypt, decrypt} from '../src/worker/crypto';
import {refresh} from '../src/worker/refresh';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
const masterKey = btoa('a'.repeat(32));
let db:any; const env:any={VAULT_MASTER_KEY:masterKey,GITHUB_CLIENT_ID:'client',GITHUB_CLIENT_SECRET:'fake',ALLOWED_GITHUB_LOGIN:'derrick-ships'};
const ctx:any={waitUntil(){}};
const request=async(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request('https://example.com'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const logged=(path:string,method='GET',body?:unknown,cookie='session=test-session')=>request(path,method,body,{Cookie:cookie});

beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; await applyMigrations(db);});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata','openai_api_state','openai_api_leases','openai_api_scopes']) await db.prepare(`DELETE FROM ${table}`).run(); await db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').bind(await hash('test-session'),'derrick-ships','2099-01-01','2025-01-01').run();});
afterAll(async()=>{await mf.dispose();});

const seedVault=async(id:string,kind:string,config:Record<string,unknown>,label=id)=>{const e=await encrypt(masterKey,config); await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,id,label,kind,e.encrypted_payload,e.iv,'2025-01-01').run();};
const entryConfig=async(id:string)=>{const row:any=await db.prepare('SELECT * FROM vault_entries WHERE id = ?').bind(id).first(); return decrypt(masterKey,row.encrypted_payload,row.iv);};
const snapshot=async(id:string)=>(await db.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(id).first()) as any;
const pkceCookie=(res:Response)=>{const raw=res.headers.get('set-cookie') ?? ''; const m=raw.match(/ub_pkce=([^;]*)/); return m ? `ub_pkce=${m[1]}` : '';};

describe('PKCE start', () => {
  it('requires an authenticated session', async () => {
    expect((await request('/api/oauth/start','POST',{provider:'codex'})).status).toBe(401);
  });
  it('rejects an unknown provider', async () => {
    expect((await logged('/api/oauth/start','POST',{provider:'grok'})).status).toBe(400);
  });
  it('builds the ChatGPT authorize URL and an encrypted PKCE cookie', async () => {
    const res = await logged('/api/oauth/start','POST',{provider:'codex'});
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body).toMatchObject({provider:'codex',mode:'redirect_url'});
    const url = new URL(body.authorize_url);
    expect(url.origin + url.pathname).toBe('https://auth.openai.com/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('app_EMoamEEZ73f0CkXaXp7hrann');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:1455/auth/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe('openid profile email offline_access');
    expect(url.searchParams.get('codex_cli_simplified_flow')).toBe('true');
    expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Max-Age=600');
    const [iv, payload] = setCookie.match(/ub_pkce=([^;]*)/)![1].split('.');
    const record = await decrypt(masterKey, payload, iv);
    expect(record.provider).toBe('codex');
    expect(record.state).toBe(url.searchParams.get('state'));
    expect(String(record.code_verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(body)).not.toContain(String(record.code_verifier));
  });
  it('builds the Claude authorize URL in code mode', async () => {
    const body = await (await logged('/api/oauth/start','POST',{provider:'claude'})).json() as any;
    expect(body.mode).toBe('code');
    const url = new URL(body.authorize_url);
    expect(url.origin + url.pathname).toBe('https://claude.com/cai/oauth/authorize');
    expect(url.searchParams.get('code')).toBe('true');
    expect(url.searchParams.get('redirect_uri')).toBe('https://platform.claude.com/oauth/code/callback');
    expect(url.searchParams.get('scope')).toBe('user:profile user:inference user:sessions:claude_code');
  });
});

describe('PKCE complete', () => {
  const startCodex=async()=>{const res=await logged('/api/oauth/start','POST',{provider:'codex'}); const body=await res.json() as any; return {cookie:pkceCookie(res), state: new URL(body.authorize_url).searchParams.get('state')!};};

  it('rejects a missing PKCE cookie', async () => {
    expect((await logged('/api/oauth/complete','POST',{provider:'codex',input:'abc'})).status).toBe(400);
  });
  it('rejects a mismatched state in a callback URL', async () => {
    const {cookie} = await startCodex();
    const res = await logged('/api/oauth/complete','POST',{provider:'codex',input:'http://localhost:1455/auth/callback?code=abc&state=WRONG'},'session=test-session; '+cookie);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/state/i);
  });
  it('rejects a provider mismatch against the cookie', async () => {
    const {cookie} = await startCodex();
    expect((await logged('/api/oauth/complete','POST',{provider:'claude',input:'abc#def'},'session=test-session; '+cookie)).status).toBe(400);
  });
  it('exchanges a callback URL, stores tokens, refreshes usage and clears the cookie', async () => {
    const {cookie, state} = await startCodex();
    let tokenBody:any;
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/oauth/token')) { tokenBody = JSON.parse(String(init.body)); return Response.json({access_token:'access-1',refresh_token:'refresh-1',expires_in:3600,id_token:`h.${btoa(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:'acct_1'}}))}.s`}); }
      if(url.includes('/backend-api/wham/usage')) return Response.json({plan_type:'plus',rate_limit:{primary_window:{used_percent:20,reset_at:1893456000},secondary_window:{used_percent:40,reset_at:1893456000}}});
      return new Response('unexpected',{status:404});
    }));
    const res = await logged('/api/oauth/complete','POST',{provider:'codex',input:`http://localhost:1455/auth/callback?code=the-code&state=${state}`},'session=test-session; '+cookie);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.ok).toBe(true);
    expect(tokenBody).toMatchObject({grant_type:'authorization_code',code:'the-code',client_id:'app_EMoamEEZ73f0CkXaXp7hrann',redirect_uri:'http://localhost:1455/auth/callback'});
    expect(tokenBody.code_verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    const row:any = await db.prepare("SELECT * FROM vault_entries WHERE id = 'codex'").first();
    expect(row).toMatchObject({provider_id:'codex',label:'ChatGPT Plan',kind:'api_key'});
    const stored = await decrypt(masterKey,row.encrypted_payload,row.iv);
    expect(stored).toMatchObject({oauth:true,access_token:'access-1',refresh_token:'refresh-1',account_id:'acct_1'});
    expect(JSON.stringify(body)).not.toContain('access-1');
    expect(JSON.stringify(body)).not.toContain('refresh-1');
    expect(body.snapshot).toMatchObject({provider_id:'codex',status:'ok',remaining_percent:60,primary_label:'60% left'});
    vi.unstubAllGlobals();
  });
  it('accepts Claude code#state and posts state to the token endpoint', async () => {
    const start = await logged('/api/oauth/start','POST',{provider:'claude'});
    const state = new URL((await start.json() as any).authorize_url).searchParams.get('state')!;
    let tokenBody:any;
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/v1/oauth/token')) { tokenBody = JSON.parse(String(init.body)); return Response.json({access_token:'claude-access',refresh_token:'claude-refresh',expires_in:3600}); }
      if(url.includes('/api/oauth/usage')) return Response.json({five_hour:{utilization:10,resets_at:'2026-01-01T00:00:00.000Z'},seven_day:{utilization:25,resets_at:'2026-01-02T00:00:00.000Z'}});
      return new Response('unexpected',{status:404});
    }));
    const res = await logged('/api/oauth/complete','POST',{provider:'claude',input:`the-claude-code#${state}`},'session=test-session; '+pkceCookie(start));
    expect(res.status).toBe(200);
    expect(tokenBody).toMatchObject({grant_type:'authorization_code',code:'the-claude-code',client_id:'9d1c250a-e61b-44d9-88ed-5944d1962f5e',redirect_uri:'https://platform.claude.com/oauth/code/callback',state});
    expect(await entryConfig('claude')).toMatchObject({oauth:true,access_token:'claude-access'});
    const snap = await snapshot('claude');
    expect(snap).toMatchObject({status:'ok',remaining_percent:75,primary_label:'75% left'});
    expect(JSON.parse(snap.details_json)).toMatchObject({window:'Weekly limit',plan:'Claude',five_hour_left:90,seven_day_left:75});
    vi.unstubAllGlobals();
  });
});

describe('Claude setup-token sign-in', () => {
  it('accepts a pasted sk-ant-oat01 token without a PKCE session and uses it directly', async () => {
    const calls:string[] = [];
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      calls.push(url);
      if(url.endsWith('/v1/oauth/token')) throw new Error('setup token must not be exchanged');
      if(url.includes('/api/oauth/usage')) {
        expect((init.headers as any).Authorization).toBe('Bearer sk-ant-oat01-pasted');
        expect((init.headers as any)['anthropic-beta']).toBe('oauth-2025-04-20');
        return Response.json({five_hour:{utilization:10,resets_at:'2026-01-01T00:00:00.000Z'},seven_day:{utilization:20,resets_at:'2026-01-02T00:00:00.000Z'}});
      }
      return new Response('unexpected',{status:404});
    }));
    // No ub_pkce cookie: a setup token is not an authorization code.
    const res = await logged('/api/oauth/complete','POST',{provider:'claude',input:'  sk-ant-oat01-pasted  '});
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.ok).toBe(true);
    expect(calls.some(url => url.endsWith('/v1/oauth/token'))).toBe(false);
    const row:any = await db.prepare("SELECT * FROM vault_entries WHERE id = 'claude'").first();
    expect(row).toMatchObject({provider_id:'claude',label:'Claude Plan',kind:'api_key'});
    const stored = await decrypt(masterKey,row.encrypted_payload,row.iv);
    expect(stored).toMatchObject({oauth:true,access_token:'sk-ant-oat01-pasted',refresh_token:null,expires_at:null});
    expect(JSON.stringify(body)).not.toContain('sk-ant-oat01-pasted');
    expect(body.snapshot).toMatchObject({provider_id:'claude',status:'ok',remaining_percent:80,primary_label:'80% left'});
    vi.unstubAllGlobals();
  });
});

describe('Codex 403 classification', () => {
  it('reports a Cloudflare block, not expired credentials, and leaves the token intact', async () => {
    await seedVault('codex','api_key',{oauth:true,access_token:'good',refresh_token:'refresh-1',expires_at:'2099-01-01T00:00:00.000Z',account_id:'acct_1'},'ChatGPT Plan');
    const tokens:string[] = [];
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/oauth/token')) return Response.json({access_token:'fresh',refresh_token:'refresh-2',expires_in:3600});
      tokens.push((init.headers as any).Authorization);
      return new Response('<html>Just a moment...</html>',{status:403,headers:{'Content-Type':'text/html'}});
    }));
    await refresh(env, new Date(), 'codex');
    // No refresh attempt: a 403 is bot mitigation, not a dead bearer.
    expect(tokens).toEqual(['Bearer good']);
    const snap = await snapshot('codex');
    expect(snap.status).toBe('error');
    expect(JSON.parse(snap.details_json).error).toContain('Cloudflare');
    expect(JSON.parse(snap.details_json).error).not.toContain('expired');
    expect(await entryConfig('codex')).toMatchObject({access_token:'good',refresh_token:'refresh-1'});
    vi.unstubAllGlobals();
  });
});

describe('Cloud error never clobbers a fresh Mac snapshot', () => {
  const seedMac=(updatedAt:string)=>db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('openrouter','OpenRouter','mac','ok',42,?)").bind(updatedAt).run();
  const failFetch=()=>vi.stubGlobal('fetch', vi.fn(async()=>new Response('boom',{status:500})));

  it('keeps a healthy mac snapshot updated within 15 minutes without calling cloud or counting a failure', async () => {
    await seedVault('openrouter','api_key',{secret:'fake'},'OpenRouter');
    await seedMac(new Date(Date.now() - 10 * 60_000).toISOString());
    const fetchSpy = vi.fn(async()=>new Response('boom',{status:500}));
    vi.stubGlobal('fetch', fetchSpy);
    const outcome = await refresh(env, new Date());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(outcome.providerFailures).toBe(0);
    const snap = await snapshot('openrouter');
    expect(snap).toMatchObject({source:'mac',status:'ok',remaining_usd:42});
    vi.unstubAllGlobals();
  });
  it('returns skipped with zero providerFailures when a forced cloud error hits the Mac-fresh SQL guard', async () => {
    await seedVault('openrouter','api_key',{secret:'fake'},'OpenRouter');
    await seedMac(new Date(Date.now() - 10 * 60_000).toISOString());
    failFetch();
    const outcome = await refresh(env, new Date(), 'openrouter');
    expect(outcome.providerFailures).toBe(0);
    expect(outcome.skipped).toBe(1);
    const snap = await snapshot('openrouter');
    expect(snap).toMatchObject({source:'mac',status:'ok',remaining_usd:42});
    vi.unstubAllGlobals();
  });
  it('replaces a mac snapshot once it is older than 15 minutes', async () => {
    await seedVault('openrouter','api_key',{secret:'fake'},'OpenRouter');
    await seedMac(new Date(Date.now() - 16 * 60_000).toISOString());
    failFetch();
    await refresh(env, new Date());
    const snap = await snapshot('openrouter');
    expect(snap.source).toBe('cloud');
    expect(snap.status).toBe('error');
    vi.unstubAllGlobals();
  });
});

describe('OAuth token auto-refresh', () => {
  it('renews an expired ChatGPT token, persists it and retries with the new bearer', async () => {
    await seedVault('codex','api_key',{oauth:true,access_token:'stale',refresh_token:'refresh-1',expires_at:'2000-01-01T00:00:00.000Z',account_id:'acct_1'},'ChatGPT Plan');
    const seen:string[] = [];
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/oauth/token')) { expect(JSON.parse(String(init.body))).toMatchObject({grant_type:'refresh_token',refresh_token:'refresh-1',client_id:'app_EMoamEEZ73f0CkXaXp7hrann'}); return Response.json({access_token:'fresh',refresh_token:'refresh-2',expires_in:7200}); }
      seen.push((init.headers as any).Authorization);
      expect((init.headers as any)['ChatGPT-Account-Id']).toBe('acct_1');
      return Response.json({plan_type:'pro',rate_limit:{primary_window:{used_percent:90,reset_at:1893456000}}});
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(seen).toEqual(['Bearer fresh']);
    const stored = await entryConfig('codex');
    expect(stored).toMatchObject({access_token:'fresh',refresh_token:'refresh-2',account_id:'acct_1'});
    expect(Date.parse(String(stored.expires_at))).toBeGreaterThan(Date.now());
    const snap = await snapshot('codex');
    expect(snap).toMatchObject({status:'ok',remaining_percent:10,primary_label:'10% left'});
    expect(JSON.parse(snap.details_json)).toMatchObject({window:'5h limit',plan:'pro',primary_used:90});
    vi.unstubAllGlobals();
  });
  it('renews a Claude token on a 401 and sends the OAuth beta header', async () => {
    await seedVault('claude','api_key',{oauth:true,access_token:'rejected',refresh_token:'claude-refresh',expires_at:'2099-01-01T00:00:00.000Z'},'Claude Plan');
    let refreshed = false;
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/v1/oauth/token')) { refreshed = true; expect(String(init.body)).toBe('grant_type=refresh_token&refresh_token=claude-refresh&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e'); expect((init.headers as any)['Content-Type']).toBe('application/x-www-form-urlencoded'); return Response.json({access_token:'claude-fresh',expires_in:3600}); }
      if((init.headers as any).Authorization !== 'Bearer claude-fresh') return new Response('unauthorized',{status:401});
      expect((init.headers as any)['anthropic-beta']).toBe('oauth-2025-04-20');
      expect((init.headers as any)['User-Agent']).toBe('claude-cli/1.0 (external, cli)');
      return Response.json({five_hour:{utilization:5,resets_at:'2026-01-01T00:00:00.000Z'}});
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(refreshed).toBe(true);
    expect(await entryConfig('claude')).toMatchObject({access_token:'claude-fresh',refresh_token:'claude-refresh'});
    const snap = await snapshot('claude');
    expect(snap).toMatchObject({status:'ok',remaining_percent:95,primary_label:'95% left'});
    expect(JSON.parse(snap.details_json)).toMatchObject({window:'5h limit',plan:'Claude',five_hour_left:95,seven_day_left:null});
    vi.unstubAllGlobals();
  });
  it('renews proactively when the access token expires within 15 minutes', async () => {
    await seedVault('claude','api_key',{oauth:true,access_token:'almost-gone',refresh_token:'claude-refresh',expires_at:new Date(Date.now() + 5 * 60_000).toISOString()},'Claude Plan');
    let refreshed = false;
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/v1/oauth/token')) { refreshed = true; return Response.json({access_token:'early-fresh',expires_in:3600}); }
      expect((init.headers as any).Authorization).toBe('Bearer early-fresh');
      return Response.json({five_hour:{utilization:5,resets_at:'2026-01-01T00:00:00.000Z'}});
    }));
    await refresh(env, new Date(), 'claude');
    // Renewed before the first usage call — no 401 round trip.
    expect(refreshed).toBe(true);
    expect((await snapshot('claude')).status).toBe('ok');
    vi.unstubAllGlobals();
  });
  it('records an error without a refresh token when the ChatGPT token has expired', async () => {
    await seedVault('codex','api_key',{oauth:true,access_token:'stale',refresh_token:null,expires_at:'2000-01-01T00:00:00.000Z'},'ChatGPT Plan');
    const spy = vi.fn(async()=>Response.json({}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(spy).not.toHaveBeenCalled();
    const snap = await snapshot('codex');
    expect(snap.status).toBe('error');
    expect(JSON.parse(snap.details_json).error).toMatch(/refresh token/i);
    vi.unstubAllGlobals();
  });
});

describe('OAuth refresh-token race guards', () => {
  it('skips a healthy OAuth entry whose snapshot is under 25s old on a bulk refresh', async () => {
    await seedVault('codex','api_key',{oauth:true,access_token:'good',refresh_token:'refresh-1',expires_at:'2000-01-01T00:00:00.000Z',account_id:'acct_1'},'ChatGPT Plan');
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_percent,updated_at) VALUES ('codex','ChatGPT Plan','cloud','ok',60,?)").bind(new Date(Date.now() - 10_000).toISOString()).run();
    const spy = vi.fn(async()=>Response.json({}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date());
    expect(spy).not.toHaveBeenCalled();
    const stored = await entryConfig('codex');
    expect(stored).toMatchObject({refresh_token:'refresh-1'}); // token untouched
    vi.unstubAllGlobals();
  });
  it('refreshes a stale-but-healthy entry once the snapshot is older than 25s', async () => {
    await seedVault('codex','api_key',{oauth:true,access_token:'stale',refresh_token:'refresh-1',expires_at:'2000-01-01T00:00:00.000Z'},'ChatGPT Plan');
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_percent,updated_at) VALUES ('codex','ChatGPT Plan','cloud','ok',60,?)").bind(new Date(Date.now() - 40_000).toISOString()).run();
    const spy = vi.fn(async(input:any)=>String(input).endsWith('/oauth/token') ? Response.json({access_token:'fresh',refresh_token:'refresh-2',expires_in:3600}) : Response.json({rate_limit:{primary_window:{used_percent:10}}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date());
    expect(spy).toHaveBeenCalled();
    expect(await entryConfig('codex')).toMatchObject({refresh_token:'refresh-2'});
    vi.unstubAllGlobals();
  });
  it('refreshes a fresh OAuth entry when forced by a single-entry refresh', async () => {
    await seedVault('codex','api_key',{oauth:true,access_token:'good',refresh_token:'refresh-1',expires_at:'2099-01-01T00:00:00.000Z'},'ChatGPT Plan');
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_percent,updated_at) VALUES ('codex','ChatGPT Plan','cloud','ok',60,?)").bind(new Date().toISOString()).run();
    const spy = vi.fn(async()=>Response.json({rate_limit:{primary_window:{used_percent:10}}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date(), 'codex');
    expect(spy).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it('refreshes and retries wham/usage on a 401 when a refresh token is present', async () => {
    await seedVault('codex','api_key',{oauth:true,access_token:'expired',refresh_token:'refresh-1',expires_at:'2099-01-01T00:00:00.000Z'},'ChatGPT Plan');
    const tokens:string[] = [];
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/oauth/token')) return Response.json({access_token:'fresh',refresh_token:'refresh-2',expires_in:3600});
      tokens.push((init.headers as any).Authorization);
      if((init.headers as any).Authorization !== 'Bearer fresh') return new Response('unauthorized',{status:401});
      return Response.json({rate_limit:{primary_window:{used_percent:30}}});
    }));
    await refresh(env, new Date(), 'codex');
    expect(tokens).toEqual(['Bearer expired','Bearer fresh']);
    expect(await entryConfig('codex')).toMatchObject({access_token:'fresh',refresh_token:'refresh-2'});
    expect((await snapshot('codex')).status).toBe('ok');
    vi.unstubAllGlobals();
  });
});

describe('OAuth token rotation compare-and-swap (CAS)', () => {
  it('adopts the concurrently-rotated token instead of clobbering it when the CAS update loses', async () => {
    const seed=await encrypt(masterKey,{oauth:true,access_token:'stale',refresh_token:'refresh-1',expires_at:'2000-01-01T00:00:00.000Z',account_id:'acct_1'});
    await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)').bind('codex','codex','ChatGPT Plan','api_key',seed.encrypted_payload,seed.iv,'2025-01-01').run();
    const seen:string[] = [];
    let rotated = false;
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      const url = String(input);
      if(url.endsWith('/oauth/token')) {
        // Simulate a concurrent refresh winning the race while our token request is in flight.
        if(!rotated) {
          rotated = true;
          const winner = await encrypt(masterKey,{oauth:true,access_token:'winner',refresh_token:'refresh-winner',expires_at:'2099-01-01T00:00:00.000Z',account_id:'acct_1'});
          await db.prepare('UPDATE vault_entries SET encrypted_payload = ?, iv = ? WHERE id = ?').bind(winner.encrypted_payload,winner.iv,'codex').run();
        }
        return Response.json({access_token:'loser',refresh_token:'refresh-loser',expires_in:3600});
      }
      seen.push((init.headers as any).Authorization);
      if((init.headers as any).Authorization !== 'Bearer winner') return new Response('unauthorized',{status:401});
      return Response.json({plan_type:'pro',rate_limit:{primary_window:{used_percent:20}}});
    }));
    await refresh(env, new Date(), 'codex');
    // The loser re-read the winning row and used its access token for the usage fetch.
    expect(seen).toEqual(['Bearer winner']);
    // The winning rotation is still in the vault; the stale loser was not written over it.
    expect(await entryConfig('codex')).toMatchObject({access_token:'winner',refresh_token:'refresh-winner'});
    expect((await snapshot('codex')).remaining_percent).toBe(80);
    vi.unstubAllGlobals();
  });
});

describe('Grok Plan usage mapping', () => {
  it('maps creditUsagePercent and billing period end', async () => {
    await seedVault('grok','api_key',{secret:'grok-key'},'Grok Plan');
    vi.stubGlobal('fetch', vi.fn(async(input:any, init:any={})=>{
      expect(String(input)).toBe('https://cli-chat-proxy.grok.com/v1/billing?format=credits');
      expect((init.headers as any).Authorization).toBe('Bearer grok-key');
      expect((init.headers as any)['x-xai-token-auth']).toBe('xai-grok-cli');
      return Response.json({config:{creditUsagePercent:'37.5',subscriptionTier:'SuperGrok',billingPeriodEnd:'2026-02-01T00:00:00.000Z'}});
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const snap = await snapshot('grok');
    expect(snap).toMatchObject({status:'ok',remaining_percent:62.5,primary_label:'63% left',reset_at:'2026-02-01T00:00:00.000Z'});
    expect(JSON.parse(snap.details_json)).toMatchObject({plan:'SuperGrok',window:'Weekly limit'});
    vi.unstubAllGlobals();
  });
  it('falls back to currentPeriod.end and marks error without creditUsagePercent', async () => {
    await seedVault('grok','api_key',{secret:'grok-key'},'Grok Plan');
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({config:{currentPeriod:{end:1893456000}}})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await snapshot('grok')).status).toBe('error');
    vi.unstubAllGlobals();
  });
  it('clamps a >100 usage to zero left', async () => {
    await seedVault('grok','api_key',{secret:'grok-key'},'Grok Plan');
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({config:{creditUsagePercent:140,currentPeriod:{end:1893456000}}})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const snap = await snapshot('grok');
    expect(snap).toMatchObject({status:'ok',remaining_percent:0,primary_label:'0% left',reset_at:new Date(1893456000 * 1000).toISOString()});
    vi.unstubAllGlobals();
  });
});

describe('Multi-account OAuth sign-in', () => {
  const startCodex=async()=>{const res=await logged('/api/oauth/start','POST',{provider:'codex'}); const body=await res.json() as any; return {cookie:pkceCookie(res), state: new URL(body.authorize_url).searchParams.get('state')!};};
  const usageFetch=()=>vi.fn(async(input:any)=>{
    const url = String(input);
    if(url.endsWith('/oauth/token')) return Response.json({access_token:'access-1',refresh_token:'refresh-1',expires_in:3600});
    if(url.includes('/backend-api/wham/usage')) return Response.json({plan_type:'plus',rate_limit:{primary_window:{used_percent:20,reset_at:1893456000},secondary_window:{used_percent:40,reset_at:1893456000}}});
    return new Response('unexpected',{status:404});
  });

  it('namespaces a second ChatGPT account under codex:<slug> and keeps the default entry', async () => {
    // First, the plain (default) sign-in.
    const first = await startCodex();
    vi.stubGlobal('fetch', usageFetch());
    await logged('/api/oauth/complete','POST',{provider:'codex',input:`http://localhost:1455/auth/callback?code=c1&state=${first.state}`},'session=test-session; '+first.cookie);
    // Then a slugged second account.
    const second = await startCodex();
    vi.stubGlobal('fetch', usageFetch());
    const res = await logged('/api/oauth/complete','POST',{provider:'codex',input:`http://localhost:1455/auth/callback?code=c2&state=${second.state}`,slug:'work'},'session=test-session; '+second.cookie);
    expect(res.status).toBe(200);
    const rows:any = (await db.prepare('SELECT id,provider_id,label FROM vault_entries ORDER BY id').all()).results;
    expect(rows).toEqual([
      {id:'codex',provider_id:'codex',label:'ChatGPT Plan'},
      {id:'codex:work',provider_id:'codex:work',label:'ChatGPT Plan · work'},
    ]);
    // Both accounts get independent snapshots, keyed off the base fetcher.
    expect(await snapshot('codex')).toMatchObject({status:'ok',remaining_percent:60});
    expect(await snapshot('codex:work')).toMatchObject({status:'ok',remaining_percent:60});
    vi.unstubAllGlobals();
  });

  it('honours a custom account label', async () => {
    const {cookie, state} = await startCodex();
    vi.stubGlobal('fetch', usageFetch());
    await logged('/api/oauth/complete','POST',{provider:'codex',input:`http://localhost:1455/auth/callback?code=c&state=${state}`,slug:'client-a',label:'ChatGPT · Client A'},'session=test-session; '+cookie);
    const row:any = await db.prepare("SELECT id,label FROM vault_entries WHERE id = 'codex:client-a'").first();
    expect(row).toMatchObject({id:'codex:client-a',label:'ChatGPT · Client A'});
    vi.unstubAllGlobals();
  });

  it('rejects an invalid account slug without writing a vault row', async () => {
    const {cookie, state} = await startCodex();
    vi.stubGlobal('fetch', usageFetch());
    const res = await logged('/api/oauth/complete','POST',{provider:'codex',input:`http://localhost:1455/auth/callback?code=c&state=${state}`,slug:'Bad Slug!'},'session=test-session; '+cookie);
    expect(res.status).toBe(400);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM vault_entries').first()).toMatchObject({n:0});
    vi.unstubAllGlobals();
  });
});

describe('Account-scoped credential recovery', () => {
  it('keeps the second rotated credential after a proactive renewal and usage rejection', async () => {
    await seedVault('codex:work','api_key',{oauth:true,access_token:'expired',refresh_token:'r0',expires_at:'2000-01-01'});
    const exchanged:string[] = [];
    vi.stubGlobal('fetch', async(url:string, init:RequestInit) => {
      if(String(url).endsWith('/oauth/token')) {
        exchanged.push(JSON.parse(String(init.body)).refresh_token);
        const n = exchanged.length;
        return Response.json({access_token:'a'+n,refresh_token:'r'+n,expires_in:3600});
      }
      if(new Headers(init.headers).get('Authorization') === 'Bearer a1') return new Response(null,{status:401});
      return Response.json({rate_limit:{primary_window:{used_percent:100},secondary_window:{used_percent:10}}});
    });
    try {
      expect(await refresh(env,new Date(),'codex:work')).toMatchObject({updated:1,providerFailures:0});
      expect(exchanged).toEqual(['r0','r1']);
      expect(await entryConfig('codex:work')).toMatchObject({access_token:'a2',refresh_token:'r2'});
      expect(await snapshot('codex:work')).toMatchObject({remaining_percent:0,status:'ok'});
    } finally {vi.unstubAllGlobals();}
  });

  it('skips a concurrent refresh while its account lease is owned by another Worker', async () => {
    await seedVault('claude:work','api_key',{oauth:true,access_token:'sk-ant-oat01-old',refresh_token:'r0',expires_at:'2000-01-01'});
    let release!:()=>void, entered!:()=>void;
    const waiting = new Promise<void>(resolve=>release=resolve);
    const started = new Promise<void>(resolve=>entered=resolve);
    let exchanges=0;
    vi.stubGlobal('fetch', async(url:string) => {
      if(String(url).endsWith('/oauth/token')) {
        exchanges++;
        entered();
        await waiting;
        return Response.json({access_token:'fresh',refresh_token:'r1',expires_in:3600});
      }
      return Response.json({five_hour:{utilization:85},seven_day:{utilization:12}});
    });
    const first = refresh(env,new Date(),'claude:work');
    try {
      await started;
      expect(await refresh(env,new Date(),'claude:work')).toMatchObject({skipped:1});
      release();
      expect(await first).toMatchObject({updated:1});
      expect(exchanges).toBe(1);
      expect((await snapshot('claude:work')).remaining_percent).toBe(15);
    } finally {release(); await first; vi.unstubAllGlobals();}
  });

  it('rejects a duplicate create and reconnects only the selected existing account', async () => {
    vi.stubGlobal('fetch', async()=>Response.json({five_hour:{utilization:50}}));
    const complete=(fields:Record<string,unknown>)=>logged('/api/oauth/complete','POST',{provider:'claude',...fields});
    try {
      expect((await complete({mode:'create',slug:'work',input:'sk-ant-oat01-original'})).status).toBe(200);
      expect((await complete({mode:'create',slug:'work',input:'sk-ant-oat01-overwrite'})).status).toBe(409);
      expect(await entryConfig('claude:work')).toMatchObject({access_token:'sk-ant-oat01-original'});
      expect((await complete({mode:'update',id:'claude:missing',input:'sk-ant-oat01-new'})).status).toBe(404);
      expect((await complete({mode:'update',id:'claude:work',input:'sk-ant-oat01-new'})).status).toBe(200);
      expect(await entryConfig('claude:work')).toMatchObject({access_token:'sk-ant-oat01-new'});
      expect(await snapshot('claude')).toBeNull();
    } finally {vi.unstubAllGlobals();}
  });
});
