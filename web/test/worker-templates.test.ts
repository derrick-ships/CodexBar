import {applyMigrations} from './migrations';
import {beforeAll, afterAll, beforeEach, describe, it, expect, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import worker from '../src/worker/index';
import {hash, encrypt} from '../src/worker/crypto';
import {refresh} from '../src/worker/refresh';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
const masterKey = btoa('a'.repeat(32));
let db:any; const env:any={VAULT_MASTER_KEY:masterKey,GITHUB_CLIENT_ID:'client',GITHUB_CLIENT_SECRET:'fake',ALLOWED_GITHUB_LOGIN:'derrick-ships'};
const ctx:any={waitUntil(){}};
const request=async(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request('https://example.com'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const logged=(path:string,method='GET',body?:unknown)=>request(path,method,body,{Cookie:'session=test-session'});

beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; await applyMigrations(db);});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata','openai_api_state','openai_api_leases','openai_api_scopes']) await db.prepare(`DELETE FROM ${table}`).run(); await db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').bind(await hash('test-session'),'derrick-ships','2099-01-01','2025-01-01').run();});
afterAll(async()=>{await mf.dispose();});

const seedVault=async(id:string,provider_id:string,kind:string,config:Record<string,unknown>,label=id)=>{const e=await encrypt(masterKey,config); await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,provider_id,label,kind,e.encrypted_payload,e.iv,'2025-01-01').run();};
const snapshot=async(id:string)=>(await db.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(id).first()) as any;
const providerFetch=(routes:Record<string,()=>Response>)=>vi.fn(async(input:any)=>{const url=String(input); const match=Object.keys(routes).find(k=>url.includes(k)); if(!match) return new Response('unexpected',{status:404}); return routes[match]();});

describe('GET /api/dashboard is a single-roundtrip boot payload', () => {
  it('returns the signed-in user alongside snapshots', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at,measurement_kind,currency) VALUES ('p1','P1','cloud','ok',12,?,'balance','USD')").bind(new Date().toISOString()).run();
    const res = await logged('/api/dashboard');
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.user).toBe('derrick-ships');
    expect(body.snapshots).toHaveLength(1);
    expect(body.summary.total_remaining_usd).toBe(12);
  });
  it('returns 401 when unauthenticated', async () => {
    const res = await request('/api/dashboard');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({error:'Unauthorized'});
  });
});

describe('refresh runs providers in parallel and isolates failures', () => {
  it('completes every provider even when one upstream fails or rejects', async () => {
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    await seedVault('custom','custom','custom_endpoint',{url:'https://example.net/data',remainingPath:'credits.left'});
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{
      const url=String(input);
      if(url.includes('openrouter')) throw new Error('network down'); // hard rejection, must not abort batch
      if(url.includes('deepseek')) return new Response('boom',{status:500});
      return Response.json({credits:{left:7,total:10}});
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    // The healthy provider still landed; the two failures were contained.
    expect(await snapshot('custom')).toMatchObject({remaining_usd:null,measurement_kind:'unknown',primary_label:'7 remaining'});
    expect((await snapshot('openrouter')).status).toBe('error');
    expect((await snapshot('deepseek')).status).toBe('error');
    vi.unstubAllGlobals();
  });
  it('starts provider requests concurrently rather than sequentially', async () => {
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    const calls:string[]=[]; let release!:()=>void;
    const gate=new Promise<void>(r=>{release=r;});
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{calls.push(String(input)); await gate; return Response.json({data:{total_credits:1,total_usage:0},is_available:true,balance_infos:[{currency:'USD',total_balance:1}]});}));
    const done=refresh(env, new Date('2025-03-01T12:00:00Z'));
    await vi.waitFor(()=>expect(calls.length).toBe(2)); // both dispatched before either resolves
    release(); await done;
    vi.unstubAllGlobals();
  });
});

describe('native openai budget template', () => {
  it('maps a 403 to an actionable Admin-key message instead of "provider failed (403)"', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-proj-not-admin',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>new Response('forbidden',{status:403})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('error');
    const error=JSON.parse(row.details_json).error as string;
    expect(error).toBe('Needs OpenAI Admin key (sk-admin-...)');
    expect(error).not.toContain('provider failed');
    vi.unstubAllGlobals();
  });
  it('maps a 401 to the same Admin-key message', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-proj-not-admin',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>new Response('unauthorized',{status:401})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toBe('Needs OpenAI Admin key (sk-admin-...)');
    vi.unstubAllGlobals();
  });
  it('still reports a generic provider error for a 500', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>new Response('boom',{status:500})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toBe('provider failed (500)');
    vi.unstubAllGlobals();
  });
  it('computes remaining from the month spend against the budget', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>Response.json({data:[{results:[{amount:{value:42.5}}]}]})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('ok');
    expect(row.limit_usd).toBe(100);
    expect(row.remaining_usd).toBe(57.5);
    expect(row.remaining_percent).toBe(57.5);
    vi.unstubAllGlobals();
  });
  it('sends the full CodexBar cost query params', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    const spy=providerFetch({'/v1/organization/costs':()=>Response.json({data:[]})});
    vi.stubGlobal('fetch', spy);
    const now=new Date('2025-03-15T12:00:00Z');
    await refresh(env, now);
    const url=new URL(String(spy.mock.calls[0][0]));
    expect(url.pathname).toBe('/v1/organization/costs');
    expect(url.searchParams.get('start_time')).toBe(String(Math.floor(new Date('2025-03-01T00:00:00Z').getTime()/1000)));
    expect(url.searchParams.get('end_time')).toBe(String(Math.floor(now.getTime()/1000)));
    expect(url.searchParams.get('bucket_width')).toBe('1d');
    expect(url.searchParams.get('limit')).toBe('31');
    vi.unstubAllGlobals();
  });
  it('paginates via has_more/next_page (page=) and sums every bucket', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    const calls:string[]=[];
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{
      const url=String(input); calls.push(url);
      if(url.includes('page=')) return Response.json({data:[{results:[{amount:{value:10}}]}]});
      return Response.json({data:[{results:[{amount:{value:5}}]}],has_more:true,next_page:'p2'});
    }));
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('ok');
    expect(JSON.parse(row.details_json).spent).toBe(15);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('&page=p2');
    vi.unstubAllGlobals();
  });
  it('does not re-send a throttled request in-process: it parks the account and reports a retry time', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    const spy=vi.fn(async()=>new Response('slow down',{status:429,headers:{'Retry-After':'0'}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('error');
    expect(spy).toHaveBeenCalledTimes(1);
    const details=JSON.parse(row.details_json);
    expect(details.error).toMatch(/OpenAI rate limit/);
    expect(details.rate_limited).toBe('throttled');
    expect(Date.parse(details.retry_at)).toBeGreaterThan(new Date('2025-03-15T12:00:00Z').getTime());
    vi.unstubAllGlobals();
  });
  it('never re-sends a quota or billing 429 and gives an actionable message', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    const spy=vi.fn(async()=>Response.json({error:{message:'You exceeded your current quota, secret-xyz',type:'insufficient_quota',code:'credit_balance_exhausted'}},{status:429,headers:{'Retry-After':'0'}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('error');
    expect(spy).toHaveBeenCalledTimes(1);
    const details=JSON.parse(row.details_json);
    expect(details.error).toMatch(/quota or billing limit/);
    expect(details.rate_limited).toBe('quota');
    expect(details.error).not.toContain('secret-xyz');
    vi.unstubAllGlobals();
  });
  it('maps insufficient_quota to the same quota class', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>Response.json({error:{type:'insufficient_quota',code:'insufficient_quota'}},{status:429,headers:{'Retry-After':'0'}})}));
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    expect(JSON.parse((await snapshot('openai')).details_json).rate_limited).toBe('quota');
    vi.unstubAllGlobals();
  });
  it('keeps the last good values while a throttled account waits out its retry time', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,limit_usd,updated_at) VALUES ('openai','OpenAI','cloud','ok',70,100,'2025-02-01T00:00:00.000Z')").run();
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>new Response('slow down',{status:429,headers:{'Retry-After':'0'}})}));
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const row=await snapshot('openai');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/OpenAI rate limit/);
    expect(row.remaining_usd).toBe(70);
    vi.unstubAllGlobals();
  });
  it('classifies a plain 429 (or an unreadable body) as throttled', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'Retry-After':'0'}})}));
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    expect(JSON.parse((await snapshot('openai')).details_json).rate_limited).toBe('throttled');
    await db.prepare('DELETE FROM snapshots').run();
    await db.prepare('DELETE FROM openai_api_state').run();
    vi.stubGlobal('fetch', providerFetch({'/v1/organization/costs':()=>new Response('not json',{status:429,headers:{'Retry-After':'0'}})}));
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    expect(JSON.parse((await snapshot('openai')).details_json).rate_limited).toBe('throttled');
    vi.unstubAllGlobals();
  });
  it('reads sess- keys from credit_grants', async () => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sess-abc',monthlyBudgetUSD:100,resetDayOfMonth:1});
    const spy=vi.fn(async()=>Response.json({object:'credit_summary',total_granted:120,total_used:20,total_available:100}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const url=String(spy.mock.calls[0][0]);
    expect(url).toBe('https://api.openai.com/v1/dashboard/billing/credit_grants');
    expect(((spy.mock.calls[0][1] as RequestInit).headers as any).Authorization).toBe('Bearer sess-abc');
    const row=await snapshot('openai');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(100);
    expect(JSON.parse(row.details_json)).toMatchObject({source:'credit_grants',total_granted:120,total_used:20});
    vi.unstubAllGlobals();
  });
});

describe('native openrouter template', () => {
  it('maps credits to remaining/limit/percent', async () => {
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    const spy=providerFetch({'openrouter':()=>Response.json({data:{total_credits:50,total_usage:12.5}})});
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('openrouter');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(37.5);
    expect(row.limit_usd).toBe(50);
    expect(row.remaining_percent).toBe(75);
    const auth=(spy.mock.calls[0][1] as RequestInit).headers as Record<string,string>;
    expect(auth.Authorization).toBe('Bearer r');
    vi.unstubAllGlobals();
  });
  it('clamps a negative remaining to zero', async () => {
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    vi.stubGlobal('fetch', providerFetch({'openrouter':()=>Response.json({data:{total_credits:5,total_usage:9}})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await snapshot('openrouter')).remaining_usd).toBe(0);
    vi.unstubAllGlobals();
  });
  it('flags an errored refresh for a 500 and keeps the last good values', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,limit_usd,remaining_percent,updated_at) VALUES ('openrouter','OpenRouter','cloud','ok',30,50,60,'2025-02-01T00:00:00.000Z')").run();
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    vi.stubGlobal('fetch', providerFetch({'openrouter':()=>new Response('boom',{status:500})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('openrouter');
    expect(row.status).toBe('error');
    expect(row.remaining_usd).toBe(30);
    expect(row.limit_usd).toBe(50);
    expect(JSON.parse(row.details_json).error).toBeTruthy();
    vi.unstubAllGlobals();
  });
  it('marks error when credit fields are not numeric', async () => {
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    vi.stubGlobal('fetch', providerFetch({'openrouter':()=>Response.json({data:{total_credits:'lots'}})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('openrouter');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/OpenRouter/i);
    vi.unstubAllGlobals();
  });
});

describe('native deepseek template', () => {
  it('prefers the USD balance entry', async () => {
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    const spy=providerFetch({'deepseek':()=>Response.json({is_available:true,balance_infos:[{currency:'CNY',total_balance:100},{currency:'USD',total_balance:8.25}]})});
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('deepseek');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(8.25);
    expect(JSON.parse(row.details_json)).toMatchObject({is_available:true,currency:'USD'});
    vi.unstubAllGlobals();
  });
  it('falls back to the first balance entry when USD is absent', async () => {
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    vi.stubGlobal('fetch', providerFetch({'deepseek':()=>Response.json({is_available:true,balance_infos:[{currency:'EUR',total_balance:3}]})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('deepseek');
    expect(row.remaining_usd).toBeNull();
    expect(JSON.parse(row.details_json)).toMatchObject({currency:'EUR',balance:3,measurement_kind:'balance'});
    vi.unstubAllGlobals();
  });
  it('flags an errored refresh on failure while preserving the last good balance', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('deepseek','DeepSeek','cloud','ok',4.5,'2025-02-01T00:00:00.000Z')").run();
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    vi.stubGlobal('fetch', providerFetch({'deepseek':()=>new Response('nope',{status:401})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('deepseek');
    expect(row.status).toBe('error');
    expect(row.remaining_usd).toBe(4.5);
    expect(JSON.parse(row.details_json).error).toBeTruthy();
    vi.unstubAllGlobals();
  });
  it('marks error when no balance_infos carry a numeric total_balance', async () => {
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    vi.stubGlobal('fetch', providerFetch({'deepseek':()=>Response.json({is_available:false,balance_infos:[]})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('deepseek');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/DeepSeek/i);
    vi.unstubAllGlobals();
  });
});

describe('native claudeplatform template', () => {
  it('reads prepaid credits in minor units and the optional month spend', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sessionKey=abc'});
    const spy=providerFetch({
      '/current_spend':()=>Response.json({amount:1250}),
      '/prepaid/credits':()=>Response.json({amount:7665,currency:'USD',balance:{credits:{exponent:2}}}),
      '/api/organizations':()=>Response.json([{uuid:'org-1',name:'Acme',capabilities:['api']}]),
    });
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('claudeplatform');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(76.65);
    expect(row.primary_label).toBe('Prepaid credits');
    expect(JSON.parse(row.details_json)).toMatchObject({currency:'USD',spent:12.5,organization:'Acme'});
    const headers=(spy.mock.calls.find(c=>String(c[0]).includes('/api/organizations'))?.[1] as RequestInit).headers as Record<string,string>;
    expect(headers.Cookie).toBe('sessionKey=abc');
    vi.unstubAllGlobals();
  });
  it('converts spend against a configured monthly budget', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sessionKey=abc',monthlyBudgetUSD:200,resetDayOfMonth:15});
    vi.stubGlobal('fetch', providerFetch({
      '/current_spend':()=>Response.json({amount:5000}),
      '/prepaid/credits':()=>Response.json({amount:0,currency:'USD'}),
      '/api/organizations':()=>Response.json([{uuid:'org-1',capabilities:['api']}]),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('claudeplatform');
    expect(row.status).toBe('ok');
    expect(row.limit_usd).toBe(200);
    expect(row.remaining_usd).toBe(150);
    expect(row.remaining_percent).toBe(75);
    expect(row.reset_at).toBe('2025-03-15T00:00:00.000Z');
    vi.unstubAllGlobals();
  });
  it('auto-prefixes a bare sk-ant-sid session key with sessionKey=', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sk-ant-sid01-abc'});
    const spy=providerFetch({
      '/prepaid/credits':()=>Response.json({amount:500,currency:'USD'}),
      '/api/organizations':()=>Response.json([{uuid:'org-1',capabilities:['api']}]),
    });
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await snapshot('claudeplatform')).status).toBe('ok');
    const headers=(spy.mock.calls.find(c=>String(c[0]).includes('/api/organizations'))?.[1] as RequestInit).headers as Record<string,string>;
    expect(headers.Cookie).toBe('sessionKey=sk-ant-sid01-abc');
    vi.unstubAllGlobals();
  });
  it('reads spend from the Admin cost_report API for an sk-ant-admin key', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sk-ant-admin01-xyz',monthlyBudgetUSD:100,resetDayOfMonth:1});
    const spy=vi.fn(async()=>Response.json({data:[{results:[{amount:'1500'},{amount:'2500'}]}]}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const row=await snapshot('claudeplatform');
    expect(row.status).toBe('ok');
    const url=new URL(String(spy.mock.calls[0][0]));
    expect(url.origin+url.pathname).toBe('https://api.anthropic.com/v1/organizations/cost_report');
    expect(url.searchParams.get('bucket_width')).toBe('1d');
    expect(url.searchParams.get('starting_at')).toBeTruthy();
    expect(url.searchParams.get('ending_at')).toBeTruthy();
    const headers=(spy.mock.calls[0][1] as RequestInit).headers as Record<string,string>;
    expect(headers['x-api-key']).toBe('sk-ant-admin01-xyz');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    // 1500c + 2500c = $40 spent against a $100 budget.
    expect(row.limit_usd).toBe(100);
    expect(row.remaining_usd).toBe(60);
    expect(row.reset_at).toBe('2025-04-01T00:00:00.000Z');
    vi.unstubAllGlobals();
  });
  it('paginates the Admin cost_report through next_page', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sk-ant-admin01-xyz'});
    const calls:string[]=[];
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{ const url=String(input); calls.push(url); return url.includes('page=') ? Response.json({data:[{results:[{amount:'100'}]}]}) : Response.json({data:[{results:[{amount:'900'}]}],has_more:true,next_page:'np2'}); }));
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const row=await snapshot('claudeplatform');
    expect(row.status).toBe('ok');
    expect(JSON.parse(row.details_json).spent).toBe(10);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('page=np2');
    vi.unstubAllGlobals();
  });
  it('returns a clear message for an sk-ant-api project key without a request', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sk-ant-api03-project'});
    const spy=vi.fn(async()=>Response.json({}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(spy).not.toHaveBeenCalled();
    const row=await snapshot('claudeplatform');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toBe('Needs sk-ant-admin-... from platform.claude.com/settings/admin-keys');
    vi.unstubAllGlobals();
  });
  it('guides an sk-ant-usr user key toward an admin key without a request', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sk-ant-usr-abc'});
    const spy=vi.fn(async()=>Response.json({}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(spy).not.toHaveBeenCalled();
    const row=await snapshot('claudeplatform');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toBe('Needs sk-ant-admin-... from platform.claude.com/settings/admin-keys');
    vi.unstubAllGlobals();
  });
  it('errors when no organization carries Console API billing', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sessionKey=abc'});
    vi.stubGlobal('fetch', providerFetch({'/api/organizations':()=>Response.json([{uuid:'chat-1',capabilities:['chat']}])}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('claudeplatform');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/Claude/);
    vi.unstubAllGlobals();
  });
});

describe('Anthropic (claudeplatform) snapshot display name', () => {
  it('labels the snapshot Anthropic, not the legacy Claude Platform name', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sessionKey=abc'});
    vi.stubGlobal('fetch', providerFetch({
      '/prepaid/credits':()=>Response.json({amount:500,currency:'USD'}),
      '/api/organizations':()=>Response.json([{uuid:'org-1',capabilities:['api']}]),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await snapshot('claudeplatform')).display_name).toBe('Anthropic');
    vi.unstubAllGlobals();
  });
  it('promotes a stored legacy Claude Platform label to Anthropic on refresh', async () => {
    await seedVault('claudeplatform','claudeplatform','api_key',{secret:'sessionKey=abc'},'Claude Platform');
    vi.stubGlobal('fetch', providerFetch({
      '/prepaid/credits':()=>Response.json({amount:500,currency:'USD'}),
      '/api/organizations':()=>Response.json([{uuid:'org-1',capabilities:['api']}]),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await snapshot('claudeplatform')).display_name).toBe('Anthropic');
    vi.unstubAllGlobals();
  });
});

describe('native commandcode template', () => {
  it('maps the monthly grant and rolling windows from an API key', async () => {
    await seedVault('commandcode','commandcode','api_key',{secret:'cc-key'});
    const spy=providerFetch({
      '/billing/credits':()=>Response.json({credits:{monthlyCredits:8.5,purchasedCredits:2,monthlyCreditsGranted:20},windowLimits:{fiveHour:{cap:3,used:0.75,resetAt:1780000000000},weekly:{cap:15,used:1.5,resetAt:1780100000000}}}),
      '/billing/subscriptions':()=>Response.json({success:true,data:{planId:'individual-go',status:'active',currentPeriodEnd:'2025-04-01T00:00:00Z'}}),
    });
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('commandcode');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(8.5);
    expect(row.limit_usd).toBe(20);
    expect(row.remaining_percent).toBe(42.5);
    expect(row.reset_at).toBe('2025-04-01T00:00:00.000Z');
    expect(row.primary_label).toBe('Go');
    const details=JSON.parse(row.details_json);
    expect(details.five_hour).toMatchObject({cap:3,used:0.75,remaining:2.25});
    expect(details.weekly.reset_at).toBe(new Date(1780100000000).toISOString());
    const headers=(spy.mock.calls[0][1] as RequestInit).headers as Record<string,string>;
    expect(headers.Authorization).toBe('Bearer cc-key');
    expect(String(spy.mock.calls[0][0])).toContain('/alpha/billing/credits');
    vi.unstubAllGlobals();
  });
  it('uses the web /internal routes and keeps a good reading when subscriptions fail', async () => {
    await seedVault('commandcode','commandcode','api_key',{secret:'__Secure-commandcode_prod_.session_token=xyz'});
    const calls:string[]=[];
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{
      const url=String(input); calls.push(url);
      if(url.includes('/billing/credits')) return Response.json({credits:{monthlyCredits:4},windowLimits:{}});
      if(url.includes('/billing/subscriptions')) return new Response('nope',{status:500});
      return new Response('unexpected',{status:404});
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('commandcode');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(4);
    expect(row.limit_usd).toBeNull();
    expect(calls.every(u=>u.includes('/internal/'))).toBe(true);
    vi.unstubAllGlobals();
  });
  it('marks error and keeps the last good credits when monthlyCredits is missing', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,limit_usd,updated_at) VALUES ('commandcode','Command Code','cloud','ok',11,30,'2025-02-01T00:00:00.000Z')").run();
    await seedVault('commandcode','commandcode','api_key',{secret:'cc-key'});
    vi.stubGlobal('fetch', providerFetch({'/billing/credits':()=>Response.json({credits:{purchasedCredits:0}})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('commandcode');
    expect(row.status).toBe('error');
    expect(row.remaining_usd).toBe(11);
    expect(row.limit_usd).toBe(30);
    expect(JSON.parse(row.details_json).error).toMatch(/monthlyCredits/);
    vi.unstubAllGlobals();
  });
});

describe('native opencode template', () => {
  it('turns Console micro-cent meters into a monthly budget', async () => {
    await seedVault('opencode','opencode','api_key',{secret:'__Host-console_session=c'});
    const spy=providerFetch({
      '/console/api/orgs':()=>Response.json([{id:'wrk_ABC'}]),
      '/console/api/go/status':()=>Response.json({access:{endsAt:'2025-04-01T00:00:00Z',meters:{fiveHour:{usedMicroCents:'250000000',limitMicroCents:'1000000000'},month:{usedMicroCents:'2500000000',limitMicroCents:'10000000000',resetsAt:'2025-04-01T00:00:00Z'}}}}),
    });
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('opencode');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(75);
    expect(row.limit_usd).toBe(100);
    expect(row.remaining_percent).toBe(75);
    expect(row.reset_at).toBe('2025-04-01T00:00:00.000Z');
    const scoped=(spy.mock.calls.find(c=>String(c[0]).includes('/go/status'))?.[1] as RequestInit).headers as Record<string,string>;
    expect(scoped['x-org-id']).toBe('wrk_ABC');
    vi.unstubAllGlobals();
  });
  it('reports the prepaid balance for a pay-as-you-go workspace with no Go quota', async () => {
    await seedVault('opencode','opencode','api_key',{secret:'__Host-console_session=c'});
    vi.stubGlobal('fetch', providerFetch({
      '/console/api/orgs':()=>Response.json([{id:'wrk_ABC'}]),
      '/console/api/go/status':()=>Response.json(null),
      '/console/api/billing/status':()=>Response.json({billingMode:'prepaid',mode:'pay-as-you-go',balanceMicroCents:'1234567890',availableMicroCents:'9876543210'}),
      '/console/api/usage/summary':()=>Response.json({totalCostMicroCents:'500000000'}),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('opencode');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBeCloseTo(12.3456789,8);
    expect(row.primary_label).toBe('Prepaid balance');
    expect(JSON.parse(row.details_json)).toMatchObject({billing_mode:'prepaid',spent_30d_usd:5});
    vi.unstubAllGlobals();
  });
  it('errors when the console session is rejected, and keeps the last good balance', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('opencode','OpenCode','cloud','ok',9.5,'2025-02-01T00:00:00.000Z')").run();
    await seedVault('opencode','opencode','api_key',{secret:'__Host-console_session=expired'});
    vi.stubGlobal('fetch', providerFetch({'/console/api/orgs':()=>new Response('private-body',{status:401})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('opencode');
    expect(row.status).toBe('error');
    expect(row.remaining_usd).toBe(9.5);
    expect(row.details_json).not.toContain('private-body');
    expect(JSON.parse(row.details_json).error).toMatch(/OpenCode/);
    vi.unstubAllGlobals();
  });
});

describe('native opendesign template', () => {
  it('maps the 5-hour credit window to a percentage', async () => {
    await seedVault('opendesign','opendesign','api_key',{secret:'vela=1'});
    const spy=providerFetch({
      '/workspaces/current':()=>Response.json({workspaceId:'ws_1',workspaceName:'Ship',personalMembershipTier:'pro'}),
      '/coding-plan-usage':()=>Response.json({workspaceId:'ws_1',eligible:true,tier:'pro',windows:[{durationSeconds:18000,usedCredits:30,limitCredits:120,resetsAt:'2025-03-01T17:00:00Z'},{durationSeconds:604800,usedCredits:10,limitCredits:100,resetsAt:'2025-03-05T00:00:00Z'}]}),
    });
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('opendesign');
    expect(row.status).toBe('ok');
    expect(row.remaining_percent).toBe(75);
    expect(row.reset_at).toBe('2025-03-01T17:00:00.000Z');
    expect(JSON.parse(row.details_json)).toMatchObject({workspace_id:'ws_1',unit:'credits',tier:'pro'});
    const scoped=(spy.mock.calls.find(c=>String(c[0]).includes('/coding-plan-usage'))?.[1] as RequestInit).headers as Record<string,string>;
    expect(scoped['X-Vela-Workspace-Id']).toBe('ws_1');
    vi.unstubAllGlobals();
  });
  it('reports the exhausted weekly window and its reset while the 5-hour window has quota', async () => {
    await seedVault('opendesign','opendesign','api_key',{secret:'vela=1'});
    vi.stubGlobal('fetch', providerFetch({
      '/workspaces/current':()=>Response.json({workspaceId:'ws_1'}),
      '/coding-plan-usage':()=>Response.json({workspaceId:'ws_1',eligible:true,windows:[
        {durationSeconds:18000,usedCredits:20,limitCredits:100,resetsAt:'2025-03-01T17:00:00Z'},
        {durationSeconds:604800,usedCredits:100,limitCredits:100,resetsAt:'2025-03-05T00:00:00Z'},
      ]}),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(await snapshot('opendesign')).toMatchObject({
      status:'ok',primary_label:'Weekly',remaining_percent:0,reset_at:'2025-03-05T00:00:00.000Z',
    });
    vi.unstubAllGlobals();
  });
  it('accepts string credit counters', async () => {
    await seedVault('opendesign','opendesign','api_key',{secret:'vela=1'});
    vi.stubGlobal('fetch', providerFetch({
      '/workspaces/current':()=>Response.json({workspaceId:'ws_1'}),
      '/coding-plan-usage':()=>Response.json({workspaceId:'ws_1',eligible:true,windows:[{durationSeconds:604800,usedCredits:'25',limitCredits:'100'}]}),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('opendesign');
    expect(row.status).toBe('ok');
    expect(row.remaining_percent).toBe(75);
    expect(row.primary_label).toBe('Weekly');
    vi.unstubAllGlobals();
  });
  it('sends a bare token as a Bearer and guides toward the cookie on 401', async () => {
    await seedVault('opendesign','opendesign','api_key',{secret:'plain-token'},);
    const spy=vi.fn(async(_input:any, init:any={})=>{
      expect((init.headers as any).Authorization).toBe('Bearer plain-token');
      expect((init.headers as any).Cookie).toBeUndefined();
      return new Response('unauthorized',{status:401});
    });
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('opendesign');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toBe('Needs Open Design browser cookie (or sync from Mac)');
    vi.unstubAllGlobals();
  });
  it('errors on a malformed payload and on an ineligible workspace', async () => {
    await seedVault('opendesign','opendesign','api_key',{secret:'vela=1'});
    vi.stubGlobal('fetch', providerFetch({
      '/workspaces/current':()=>Response.json({workspaceId:'ws_1'}),
      '/coding-plan-usage':()=>Response.json({workspaceId:'ws_1',eligible:true,windows:[{durationSeconds:18000,usedCredits:5,limitCredits:0}]}),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const bad=await snapshot('opendesign');
    expect(bad.status).toBe('error');
    expect(JSON.parse(bad.details_json).error).toMatch(/OpenDesign/);
    vi.stubGlobal('fetch', providerFetch({
      '/workspaces/current':()=>Response.json({workspaceId:'ws_1'}),
      '/coding-plan-usage':()=>Response.json({workspaceId:'ws_1',eligible:false,windows:[]}),
    }));
    await refresh(env, new Date('2025-03-01T12:05:00Z'));
    expect((await snapshot('opendesign')).status).toBe('error');
    vi.unstubAllGlobals();
  });
});

const cloudSync=async()=>(await db.prepare("SELECT * FROM sync_metadata WHERE source = 'cloud'").first()) as any;

describe('sync_metadata advances only on a real sync (SM-D)', () => {
  it('does not advance cloud sync time when every provider fails', async () => {
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{
      const url=String(input);
      if(url.includes('openrouter')) throw new Error('network down');
      return new Response('boom',{status:500});
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(await cloudSync()).toBeFalsy();
    vi.unstubAllGlobals();
  });
  it('advances cloud sync time when at least one provider succeeds', async () => {
    await seedVault('openrouter','openrouter','api_key',{secret:'r'});
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{
      const url=String(input);
      if(url.includes('openrouter')) return Response.json({data:{total_credits:10,total_usage:0}});
      return new Response('boom',{status:500});
    }));
    const now=new Date('2025-03-01T12:00:00Z');
    await refresh(env, now);
    const row=await cloudSync();
    expect(row.updated_at).toBe(now.toISOString());
    vi.unstubAllGlobals();
  });
});

describe('OAuth callback error paths clear oauth_state (SM-C)', () => {
  it('clears the state cookie on an invalid state (400)', async () => {
    const res=await request('/api/auth/github/callback?code=123&state=abc','GET',undefined,{Cookie:'oauth_state=wrong'});
    expect(res.status).toBe(400);
    const setCookie=res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('oauth_state=');
    expect(setCookie).toContain('Max-Age=0');
  });
  it('clears the state cookie when the login is not allowlisted (403)', async () => {
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({access_token:'fake'})).mockResolvedValueOnce(Response.json({login:'intruder'})));
    const res=await request('/api/auth/github/callback?code=123&state=abc','GET',undefined,{Cookie:'oauth_state=abc'});
    expect(res.status).toBe(403);
    const setCookie=res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('oauth_state=');
    expect(setCookie).toContain('Max-Age=0');
    vi.unstubAllGlobals();
  });
});

describe('zombie cloud snapshots (deleted vault entry)', () => {
  it('does not resurrect a cloud snapshot when the entry is deleted mid-refresh', async () => {
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    vi.stubGlobal('fetch', vi.fn(async()=>{
      // The user deletes the entry while the provider request is in flight.
      await db.prepare("DELETE FROM vault_entries WHERE provider_id = 'deepseek'").run();
      return Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:20}]});
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(await snapshot('deepseek')).toBeFalsy();
    vi.unstubAllGlobals();
  });
  it('still writes a cloud snapshot while the entry exists', async () => {
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:20}]})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(await snapshot('deepseek')).toMatchObject({status:'ok',remaining_usd:20});
    vi.unstubAllGlobals();
  });
  it('prunes orphan cloud snapshots on a bulk refresh but keeps mac and live ones', async () => {
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('gone','Gone','cloud','ok',1,'2025-01-01')").run();
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('mac-only','Mac Only','mac','ok',2,'2025-01-01')").run();
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:20}]})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(await snapshot('gone')).toBeFalsy();
    expect(await snapshot('mac-only')).toBeTruthy();
    expect(await snapshot('deepseek')).toBeTruthy();
    vi.unstubAllGlobals();
  });
  it('does not prune on a single-entry (forced) refresh', async () => {
    await seedVault('deepseek','deepseek','api_key',{secret:'d'});
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('gone','Gone','cloud','ok',1,'2025-01-01')").run();
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:20}]})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'), 'deepseek');
    expect(await snapshot('gone')).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

describe('PUT /api/vault/:id?refresh=1', () => {
  it('refreshes the single entry on save and returns its snapshot', async () => {
    await seedVault('other','openrouter','api_key',{secret:'r'});
    vi.stubGlobal('fetch', providerFetch({'deepseek':()=>Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:20}]}),'openrouter':()=>Response.json({data:{total_credits:1,total_usage:0}})}));
    const res=await logged('/api/vault/deepseek?refresh=1','PUT',{provider_id:'deepseek',label:'DeepSeek',kind:'api_key',config:{secret:'d'}},{});
    expect(res.status).toBe(200);
    const body=await res.json() as any;
    expect(body.id).toBe('deepseek');
    expect(body.snapshot).toMatchObject({provider_id:'deepseek',remaining_usd:20});
    vi.unstubAllGlobals();
  });
  it('does not refresh without the flag', async () => {
    const spy=vi.fn(async()=>Response.json({is_available:true,balance_infos:[{currency:'USD',total_balance:20}]}));
    vi.stubGlobal('fetch', spy);
    const res=await logged('/api/vault/deepseek','PUT',{provider_id:'deepseek',label:'DeepSeek',kind:'api_key',config:{secret:'d'}});
    const body=await res.json() as any;
    expect(body).toEqual({id:'deepseek'});
    expect(spy).not.toHaveBeenCalled();
    expect(await snapshot('deepseek')).toBeFalsy();
    vi.unstubAllGlobals();
  });
});

describe('multi-account vault entries (baseProviderId dispatch)', () => {
  it('refreshes two accounts of the same provider under full ids with independent labels', async () => {
    await seedVault('openai:work','openai:work','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1},'OpenAI API · Work');
    await seedVault('openai:personal','openai:personal','openai_budget',{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:50,resetDayOfMonth:1},'OpenAI API · Personal');
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({data:[{results:[{amount:{value:10}}]}]})));
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const work=await snapshot('openai:work'), personal=await snapshot('openai:personal');
    expect(work.status).toBe('ok');
    expect(work.display_name).toBe('OpenAI API · Work');
    expect(work.remaining_usd).toBe(90);
    expect(personal.status).toBe('ok');
    expect(personal.display_name).toBe('OpenAI API · Personal');
    expect(personal.remaining_usd).toBe(40);
    vi.unstubAllGlobals();
  });
  it('dispatches a credit provider by base id while persisting the slashed id', async () => {
    await seedVault('refuseless:b','refuseless:b','api_key',{secret:'r'},'Refuseless · B');
    vi.stubGlobal('fetch', providerFetch({'refuseless':()=>Response.json({available:12,balance:20,reserved:8,key_limit:40})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('refuseless:b');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(12);
    expect(row.limit_usd).toBe(40);
    vi.unstubAllGlobals();
  });
  it('deletes one account without touching the other', async () => {
    await seedVault('refuseless:a','refuseless:a','api_key',{secret:'r'},'A');
    await seedVault('refuseless:b','refuseless:b','api_key',{secret:'r'},'B');
    vi.stubGlobal('fetch', providerFetch({'refuseless':()=>Response.json({available:5,key_limit:10})}));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await logged('/api/vault/refuseless:a','DELETE')).status).toBe(204);
    expect(await snapshot('refuseless:a')).toBeNull();
    expect(await snapshot('refuseless:b')).not.toBeNull();
    vi.unstubAllGlobals();
  });
  it('rejects a provider id with an out-of-range suffix', async () => {
    const res=await logged('/api/vault/x','PUT',{provider_id:'openai:work with space',label:'X',kind:'api_key',config:{secret:'s'}});
    expect(res.status).toBe(400);
  });
});

describe('native tavily template (429 never retried, 120s cooldown)', () => {
  it('computes remaining credits from the account plan counters', async () => {
    await seedVault('tavily','tavily','api_key',{secret:'tvly'});
    const spy=vi.fn(async()=>Response.json({account:{plan_usage:200,plan_limit:1000,paygo_usage:0,paygo_limit:0},key:{usage:5,limit:100}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('tavily');
    expect(row.status).toBe('ok');
    expect(row.remaining_percent).toBe(80);
    expect(row.primary_label).toBe('Plan credits: 800 left');
    const headers=(spy.mock.calls[0][1] as RequestInit).headers as Record<string,string>;
    expect(headers.Authorization).toBe('Bearer tvly');
    vi.unstubAllGlobals();
  });
  it('falls back to the key allowance when no plan pool is set', async () => {
    await seedVault('tavily','tavily','api_key',{secret:'tvly'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({account:{plan_limit:0},key:{usage:25,limit:100}})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('tavily');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('Key credits: 75 left');
    vi.unstubAllGlobals();
  });
  it('does not retry a 429 (single request) and reports rate limited', async () => {
    await seedVault('tavily','tavily','api_key',{secret:'tvly'});
    const spy=vi.fn(async()=>new Response('slow down',{status:429,headers:{'Retry-After':'0'}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('tavily');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/Rate limited/);
    expect(spy).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
  it('skips a bulk refresh when the last reading is under the 120s cooldown', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_percent,updated_at) VALUES ('tavily','Tavily','cloud','ok',90,?)").bind(new Date(Date.now()-60_000).toISOString()).run();
    await seedVault('tavily','tavily','api_key',{secret:'tvly'});
    const spy=vi.fn(async()=>Response.json({account:{plan_limit:1000,plan_usage:100}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env);
    expect(spy).not.toHaveBeenCalled();
    // beyond the cooldown it refreshes again
    await db.prepare("UPDATE snapshots SET updated_at = ? WHERE provider_id = 'tavily'").bind(new Date(Date.now()-130_000).toISOString()).run();
    await refresh(env);
    expect(spy).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe('native apify template', () => {
  it('computes remaining USD from the monthly usage limit and cycle end', async () => {
    await seedVault('apify','apify','api_key',{secret:'apify'});
    const spy=vi.fn(async()=>Response.json({data:{current:{monthlyUsageUsd:35},limits:{maxMonthlyUsageUsd:200},monthlyUsageCycle:{endAt:'2025-04-01T00:00:00.000Z'}}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-15T12:00:00Z'));
    const row=await snapshot('apify');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(165);
    expect(row.limit_usd).toBe(200);
    expect(row.reset_at).toBe('2025-04-01T00:00:00.000Z');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({Authorization:'Bearer apify'});
    vi.unstubAllGlobals();
  });
});

describe('native scrapecreators template', () => {
  it('reads the remaining credit count into the label', async () => {
    await seedVault('scrapecreators','scrapecreators','api_key',{secret:'sc'});
    const spy=vi.fn(async()=>Response.json({creditCount:4820}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('scrapecreators');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('4,820 credits');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({'x-api-key':'sc'});
    vi.unstubAllGlobals();
  });
});

describe('native serper template', () => {
  it('reads the balance and keeps rateLimit in details', async () => {
    await seedVault('serper','serper','api_key',{secret:'ser'});
    const spy=vi.fn(async()=>Response.json({balance:2500,rateLimit:{limit:2500,used:0}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('serper');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('2,500 credits');
    expect(JSON.parse(row.details_json).rateLimit).toEqual({limit:2500,used:0});
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({'X-API-KEY':'ser'});
    vi.unstubAllGlobals();
  });
});

describe('native brightdata template', () => {
  it('subtracts pending costs from the balance', async () => {
    await seedVault('brightdata','brightdata','api_key',{secret:'bd'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({balance:120,credit:120,pending_costs:20})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('brightdata');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(100);
    vi.unstubAllGlobals();
  });
});

describe('native exa template', () => {
  it('computes remaining USD from the cycle cost against the budget', async () => {
    await seedVault('exa','exa','api_key',{secret:'exa',apiKeyId:'key-123',monthlyBudgetUSD:100,resetDayOfMonth:1});
    const spy=vi.fn(async()=>Response.json({total_cost_usd:30}));
    vi.stubGlobal('fetch', spy);
    const now=new Date('2025-03-15T12:00:00Z');
    await refresh(env, now);
    const row=await snapshot('exa');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(70);
    expect(row.limit_usd).toBe(100);
    expect(row.reset_at).toBe('2025-04-01T00:00:00.000Z');
    const url=new URL(String(spy.mock.calls[0][0]));
    expect(url.pathname).toBe('/team-management/api-keys/key-123/usage');
    expect(url.searchParams.get('start_date')).toBeTruthy();
    vi.unstubAllGlobals();
  });
  it('requires the management key id', async () => {
    await seedVault('exa','exa','api_key',{secret:'exa'});
    const spy=vi.fn(async()=>Response.json({}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(spy).not.toHaveBeenCalled();
    expect(JSON.parse((await snapshot('exa')).details_json).error).toMatch(/apiKeyId/);
    vi.unstubAllGlobals();
  });
});

describe('native typesafe template', () => {
  it('reads the billing overview with same-origin headers', async () => {
    await seedVault('typesafe','typesafe','api_key',{secret:'session=abc'});
    const spy=vi.fn(async()=>Response.json({billing:{spent:20,balance:80,plan:'pro',cycleLabel:'March'}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('typesafe');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(80);
    expect(row.limit_usd).toBe(100);
    const url=String(spy.mock.calls[0][0]);
    expect(url).toBe('https://console.typesafe.ai/api/billing/overview');
    const headers=(spy.mock.calls[0][1] as RequestInit).headers as Record<string,string>;
    expect(headers.Cookie).toBe('session=abc');
    expect(headers.Origin).toBe('https://console.typesafe.ai');
    vi.unstubAllGlobals();
  });
  it('maps a 401 to a sign-in-again message', async () => {
    await seedVault('typesafe','typesafe','api_key',{secret:'session=expired'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:401})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('typesafe')).details_json).error).toMatch(/sign in again/i);
    vi.unstubAllGlobals();
  });
  it('validates a bare API key against api.typesafe.ai when the secret has no cookie `=`', async () => {
    await seedVault('typesafe','typesafe','api_key',{secret:'jev-api-key'});
    const spy=vi.fn(async()=>Response.json({data:[{id:'model'}]}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('typesafe');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('Active (API key)');
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'configured',source:'api'});
    const url=String(spy.mock.calls[0][0]);
    expect(url).toBe('https://api.typesafe.ai/v1/models');
    const headers=(spy.mock.calls[0][1] as RequestInit).headers as Record<string,string>;
    expect(headers.Authorization).toBe('Bearer jev-api-key');
    expect(headers.Cookie).toBeUndefined();
    vi.unstubAllGlobals();
  });
  it('maps a rejected API key to a JEV message', async () => {
    await seedVault('typesafe','typesafe','api_key',{secret:'jev-api-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:401})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('typesafe')).details_json).error).toBe('TypeSafe / JEV API key was rejected');
    vi.unstubAllGlobals();
  });
});

describe('native elevenlabs template', () => {
  it('computes remaining characters from the subscription counters', async () => {
    await seedVault('elevenlabs','elevenlabs','api_key',{secret:'xi-key'});
    const spy=vi.fn(async()=>Response.json({character_count:2500,character_limit:10000,next_character_count_reset_unix:1743465600,tier:'creator'}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('elevenlabs');
    expect(row.status).toBe('ok');
    expect(row.remaining_percent).toBe(75);
    expect(row.primary_label).toBe('7,500 chars left');
    expect(row.reset_at).toBe(new Date(1743465600000).toISOString());
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'credits',tier:'creator',character_count:2500,character_limit:10000,remaining_chars:7500});
    const url=String(spy.mock.calls[0][0]);
    expect(url).toBe('https://api.elevenlabs.io/v1/user/subscription');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({'xi-api-key':'xi-key'});
    vi.unstubAllGlobals();
  });
  it('rejects a subscription with no character limit', async () => {
    await seedVault('elevenlabs','elevenlabs','api_key',{secret:'xi-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({character_count:10,character_limit:0})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('elevenlabs');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/character counters/);
    vi.unstubAllGlobals();
  });
  it('maps a 401 to a rejected-key message', async () => {
    await seedVault('elevenlabs','elevenlabs','api_key',{secret:'xi-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:401})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('elevenlabs')).details_json).error).toBe('ElevenLabs API key was rejected');
    vi.unstubAllGlobals();
  });
});

describe('native fishaudio template', () => {
  it('reads the available credit and enrichment package', async () => {
    await seedVault('fishaudio','fishaudio','api_key',{secret:'fish-key'});
    const spy=providerFetch({
      '/wallet/self/api-credit':()=>Response.json({available_credit:'12.5',cumulative_top_up:20}),
      '/wallet/self/package':()=>Response.json({package_balance:3,package_total:10,finished_at:'2025-04-01T00:00:00.000Z'}),
    });
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('fishaudio');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(12.5);
    expect(row.limit_usd).toBe(20);
    expect(row.primary_label).toBe('API credits');
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'balance',available_credit:12.5,cumulative_top_up:20,package_balance:3,package_total:10,package_finished_at:'2025-04-01T00:00:00.000Z'});
    const headers=(spy.mock.calls[0][1] as RequestInit).headers as Record<string,string>;
    expect(headers.Authorization).toBe('Bearer fish-key');
    vi.unstubAllGlobals();
  });
  it('keeps the balance when the package lookup fails', async () => {
    await seedVault('fishaudio','fishaudio','api_key',{secret:'fish-key'});
    vi.stubGlobal('fetch', providerFetch({
      '/wallet/self/api-credit':()=>Response.json({credit:5}),
      '/wallet/self/package':()=>new Response('boom',{status:500}),
    }));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('fishaudio');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBe(5);
    expect(JSON.parse(row.details_json).package_balance).toBeNull();
    vi.unstubAllGlobals();
  });
  it('maps a 403 to a rejected-key message', async () => {
    await seedVault('fishaudio','fishaudio','api_key',{secret:'fish-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:403})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('fishaudio')).details_json).error).toBe('Fish Audio API key was rejected');
    vi.unstubAllGlobals();
  });
});

describe('native kieai template', () => {
  it('reads numeric credit balance with Bearer auth without counting as USD', async () => {
    await seedVault('kieai','kieai','api_key',{secret:'kie-key'});
    const spy=vi.fn(async()=>Response.json({code:200,msg:'success',data:1080.0}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('kieai');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBeNull();
    expect(row.primary_label).toBe('1,080 credits');
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'credits',remaining_credits:1080,source:'api'});
    expect(String(spy.mock.calls[0][0])).toBe('https://api.kie.ai/api/v1/chat/credit');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({Authorization:'Bearer kie-key'});
    vi.unstubAllGlobals();
  });
  it('maps HTTP 200 code 401 and HTTP 401 to a rejected-key message', async () => {
    await seedVault('kieai','kieai','api_key',{secret:'kie-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({code:401,msg:'Unauthorized'})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('kieai')).details_json).error).toBe('KIE AI API key was rejected');
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:401})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('kieai')).details_json).error).toBe('KIE AI API key was rejected');
    vi.unstubAllGlobals();
  });
  it('fails cleanly when data is missing or non-numeric', async () => {
    await seedVault('kieai','kieai','api_key',{secret:'kie-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({code:200,msg:'success',data:null})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('kieai')).details_json).error).toBe('KIE AI credit response had no numeric data');
    vi.unstubAllGlobals();
  });
});

describe('native scaledown template', () => {
  it('validates the key against the models API and shows Active', async () => {
    await seedVault('scaledown','scaledown','api_key',{secret:'sd-key'});
    const spy=vi.fn(async()=>Response.json({data:[{id:'compress'},{id:'classify'}]}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('scaledown');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('Active');
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'configured',source:'api',models:2});
    const url=String(spy.mock.calls[0][0]);
    expect(url).toBe('https://api.scaledown.ai/v1/models');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({'x-api-key':'sd-key'});
    vi.unstubAllGlobals();
  });
  it('shows a configured monthly budget when present', async () => {
    await seedVault('scaledown','scaledown','api_key',{secret:'sd-key',monthlyBudgetUSD:100});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({data:[]})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('scaledown');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('Configured budget');
    expect(row.limit_usd).toBe(100);
    vi.unstubAllGlobals();
  });
  it('maps a 401 to a rejected-key message', async () => {
    await seedVault('scaledown','scaledown','api_key',{secret:'sd-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:401})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('scaledown')).details_json).error).toBe('ScaleDown API key was rejected');
    vi.unstubAllGlobals();
  });
});

describe('native higgsfield template', () => {
  it('sends Key auth without a colon and reads the balance', async () => {
    await seedVault('higgsfield','higgsfield','api_key',{secret:'hfkey'});
    const spy=vi.fn(async()=>Response.json({balance:75}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('higgsfield');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBeNull();
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'credits',remaining_credits:75});
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({Authorization:'Key hfkey'});
    vi.unstubAllGlobals();
  });
  it('sends Bearer auth when the secret carries a colon', async () => {
    await seedVault('higgsfield','higgsfield','api_key',{secret:'id:secret'});
    const spy=vi.fn(async()=>Response.json({balance:50}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({Authorization:'Bearer id:secret'});
    vi.unstubAllGlobals();
  });
  it('falls back to a configured balance when the endpoint is unsupported', async () => {
    await seedVault('higgsfield','higgsfield','api_key',{secret:'hfkey',creditBalance:120});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('not found',{status:404})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('higgsfield');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBeNull();
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'configured',remaining_credits:120});
    vi.unstubAllGlobals();
  });
  it('shows a clear auth error on 401', async () => {
    await seedVault('higgsfield','higgsfield','api_key',{secret:'hfkey'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:401})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('higgsfield')).details_json).error).toMatch(/rejected/i);
    vi.unstubAllGlobals();
  });
});

describe('native gemini template', () => {
  it('validates an API key against the models endpoint', async () => {
    await seedVault('gemini','gemini','api_key',{secret:'g-key'});
    const spy=vi.fn(async()=>Response.json({models:[{name:'gemini-2.0'}]}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('gemini');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('Active');
    const url=String(spy.mock.calls[0][0]);
    expect(url).toContain('/v1beta/models');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({'x-goog-api-key':'g-key'});
    vi.unstubAllGlobals();
  });
  it('shows a monthly budget when configured', async () => {
    await seedVault('gemini','gemini','api_key',{secret:'g-key',monthlyBudgetUSD:100});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({models:[{name:'gemini-2.0'}]})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('gemini');
    expect(row.status).toBe('ok');
    expect(row.primary_label).toBe('Configured budget');
    expect(row.remaining_usd).toBeNull();
    expect(row.limit_usd).toBe(100);
    vi.unstubAllGlobals();
  });
  it('maps a 403 to a rejected-key message', async () => {
    await seedVault('gemini','gemini','api_key',{secret:'g-key'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('no',{status:403})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(JSON.parse((await snapshot('gemini')).details_json).error).toMatch(/rejected/i);
    vi.unstubAllGlobals();
  });
});

describe('Cost report integrity', () => {
  it.each([
    ['missing buckets',{}],
    ['missing results',{data:[{}]}],
    ['missing amount',{data:[{results:[{amount:{currency:'USD'}}]}]}],
    ['mixed currencies',{data:[{results:[{amount:{currency:'EUR',value:10}}]}]}],
    ['missing next page',{data:[],has_more:true}],
    ['unfinished fifth page',{data:[],has_more:true,next_page:'same-page'}],
  ])('marks an OpenAI report with %s incomplete', async (_label,payload) => {
    await seedVault('openai','openai','openai_budget',{adminApiKey:'sk-admin-test',monthlyBudgetUSD:100,resetDayOfMonth:1});
    vi.stubGlobal('fetch',async()=>Response.json(payload));
    try {
      expect(await refresh(env,new Date(),'openai')).toMatchObject({updated:0,providerFailures:1});
      expect(await snapshot('openai')).toMatchObject({status:'error',remaining_usd:null});
    } finally {vi.unstubAllGlobals();}
  });
});

it('does not infer unused Tavily credits from a plan limit alone', async () => {
  await seedVault('tavily','tavily','api_key',{secret:'fixture'});
  vi.stubGlobal('fetch',async()=>Response.json({account:{plan_limit:1000}}));
  try {
    const result = await refresh(env,new Date(),'tavily');
    expect(result.providerFailures).toBe(1);
    expect(await snapshot('tavily')).toMatchObject({status:'error',remaining_percent:null});
  } finally {vi.unstubAllGlobals();}
});
