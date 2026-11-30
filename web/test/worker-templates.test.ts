import {beforeAll, afterAll, beforeEach, describe, it, expect, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import {readFileSync} from 'node:fs';
import worker from '../src/worker/index';
import {hash, encrypt} from '../src/worker/crypto';
import {refresh} from '../src/worker/refresh';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
const masterKey = btoa('a'.repeat(32));
let db:any; const env:any={VAULT_MASTER_KEY:masterKey,GITHUB_CLIENT_ID:'client',GITHUB_CLIENT_SECRET:'fake',ALLOWED_GITHUB_LOGIN:'derrick-ships'};
const ctx:any={waitUntil(){}};
const request=async(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request('https://example.com'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const logged=(path:string,method='GET',body?:unknown)=>request(path,method,body,{Cookie:'session=test-session'});

beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; for(const sql of readFileSync('migrations/0001_init.sql','utf8').split(';').filter(x=>x.trim())) await db.prepare(sql).run();});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata']) await db.prepare(`DELETE FROM ${table}`).run(); await db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').bind(await hash('test-session'),'derrick-ships','2099-01-01','2025-01-01').run();});
afterAll(async()=>{await mf.dispose();});

const seedVault=async(id:string,provider_id:string,kind:string,config:Record<string,unknown>)=>{const e=await encrypt(masterKey,config); await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,provider_id,id,kind,e.encrypted_payload,e.iv,'2025-01-01').run();};
const snapshot=async(id:string)=>(await db.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(id).first()) as any;
const providerFetch=(routes:Record<string,()=>Response>)=>vi.fn(async(input:any)=>{const url=String(input); const match=Object.keys(routes).find(k=>url.includes(k)); if(!match) return new Response('unexpected',{status:404}); return routes[match]();});

describe('GET /api/dashboard is a single-roundtrip boot payload', () => {
  it('returns the signed-in user alongside snapshots', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('p1','P1','cloud','ok',12,'2025-01-01')").run();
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
    expect((await snapshot('custom')).remaining_usd).toBe(7);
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
    expect(row.remaining_usd).toBe(3);
    expect(JSON.parse(row.details_json).currency).toBe('EUR');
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
