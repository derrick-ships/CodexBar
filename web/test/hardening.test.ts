import {beforeAll, afterAll, beforeEach, describe, it, expect, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import {readFileSync} from 'node:fs';
import worker from '../src/worker/index';
import {hash, encrypt} from '../src/worker/crypto';
import {refresh, validateEndpointUrl, validateAuthHeader} from '../src/worker/refresh';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
const masterKey = btoa('a'.repeat(32));
let db:any; const env:any={VAULT_MASTER_KEY:masterKey,GITHUB_CLIENT_ID:'client',GITHUB_CLIENT_SECRET:'fake',ALLOWED_GITHUB_LOGIN:'derrick-ships'};
const ctx:any={waitUntil(){}};
const request=async(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request('https://example.com'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const logged=(path:string,method='GET',body?:unknown)=>request(path,method,body,{Cookie:'session=test-session'});

beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; for(const sql of readFileSync('migrations/0001_init.sql','utf8').split(';').filter(x=>x.trim())) await db.prepare(sql).run();});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata']) await db.prepare(`DELETE FROM ${table}`).run(); await db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').bind(await hash('test-session'),'derrick-ships','2099-01-01','2025-01-01').run();});
afterAll(async()=>{await mf.dispose();});

// Inserts a vault row directly, bypassing PUT validation, so refresh-time checks are exercised.
const seedVault=async(id:string,kind:string,config:Record<string,unknown>)=>{const e=await encrypt(masterKey,config); await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,id,id,kind,e.encrypted_payload,e.iv,'2025-01-01').run();};
const snapshot=async(id:string)=>(await db.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(id).first()) as any;

describe('GET /api/vault tolerates undecryptable entries', () => {
  it('flags a corrupt entry and still lists healthy ones', async () => {
    await seedVault('good','api_key',{secret:'private-example'});
    await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)').bind('corrupt','refuseless','Corrupt','api_key','bm90LXJlYWwtY2lwaGVydGV4dA==','AAAAAAAAAAAAAAAA','2025-01-01').run();
    const res = await logged('/api/vault');
    expect(res.status).toBe(200);
    const list = await res.json() as any[];
    expect(list).toHaveLength(2);
    const corrupt = list.find(x=>x.id==='corrupt');
    expect(corrupt).toMatchObject({id:'corrupt',provider_id:'refuseless',label:'Corrupt',kind:'api_key',configured:false,decrypt_error:true,updated_at:'2025-01-01'});
    expect(corrupt.secret).toBeUndefined();
    const good = list.find(x=>x.id==='good');
    expect(good).toMatchObject({id:'good',configured:true});
    expect(JSON.stringify(list)).not.toContain('private-example');
  });
});

describe('custom_endpoint URL and header validation', () => {
  it.each([
    'http://example.com/data',
    'https://127.0.0.1/data',
    'https://10.0.0.5/data',
    'https://[::1]/data',
    'https://localhost/data',
    'https://svc.internal/data',
    'https://router.local/data',
    'https://user:pass@example.com/data',
    'https://intranet/data',
  ])('rejects PUT for %s', async (url) => {
    const res = await logged('/api/vault/x','PUT',{provider_id:'custom',label:'Custom',kind:'custom_endpoint',config:{url,remainingPath:'a.b'}});
    expect(res.status).toBe(400);
  });
  it.each(['Authorization','X-Api-Key','x-custom-1'])('accepts safe auth header %s', async (authHeader) => {
    const res = await logged('/api/vault/x','PUT',{provider_id:'custom',label:'Custom',kind:'custom_endpoint',config:{url:'https://example.com/data',authHeader,remainingPath:'a.b'}});
    expect(res.status).toBe(200);
  });
  it.each(['host','Cookie','content-length','Transfer-Encoding','connection','upgrade','proxy-authorization','X-Header\r\nInjected','bad header'])('rejects auth header %j', async (authHeader) => {
    const res = await logged('/api/vault/x','PUT',{provider_id:'custom',label:'Custom',kind:'custom_endpoint',config:{url:'https://example.com/data',authHeader,remainingPath:'a.b'}});
    expect(res.status).toBe(400);
  });
  it('validates URLs and headers at refresh time even if stored directly', async () => {
    expect(() => validateEndpointUrl('https://10.0.0.1/x')).toThrow();
    expect(() => validateEndpointUrl('not a url')).toThrow();
    expect(() => validateEndpointUrl('https://example.com/x')).not.toThrow();
    expect(() => validateAuthHeader('Host')).toThrow();
    expect(validateAuthHeader('')).toBeNull();
  });
  it('marks refresh errored and does not fetch when stored URL is private', async () => {
    await seedVault('custom','custom_endpoint',{url:'https://169.254.169.254/latest/meta-data',remainingPath:'a.b'});
    const spy = vi.fn(async()=>Response.json({a:{b:1}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(spy).not.toHaveBeenCalled();
    const row = await snapshot('custom');
    expect(row.status).toBe('error');
    vi.unstubAllGlobals();
  });
});

describe('refresh parsing and last-good preservation', () => {
  it('marks refuseless error when available is missing or non-numeric', async () => {
    await seedVault('refuseless','api_key',{secret:'fake'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({balance:10,reserved:0,key_spent:5,key_limit:50})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row = await snapshot('refuseless');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/available/i);
    vi.unstubAllGlobals();
  });
  it('marks custom_endpoint error when remainingPath does not resolve to a number', async () => {
    await seedVault('custom','custom_endpoint',{url:'https://example.net/data',remainingPath:'credits.left'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({credits:{left:'not-a-number',total:10}})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row = await snapshot('custom');
    expect(row.status).toBe('error');
    expect(JSON.parse(row.details_json).error).toMatch(/remainingPath/);
    vi.unstubAllGlobals();
  });
  it('keeps last good values when a later refresh fails', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,limit_usd,remaining_percent,reset_at,details_json,updated_at) VALUES ('refuseless','Refuseless','cloud','ok',25,50,50,'2025-04-01','{}','2025-02-01T00:00:00.000Z')").run();
    await seedVault('refuseless','api_key',{secret:'fake'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('boom',{status:500})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row = await snapshot('refuseless');
    expect(row.status).toBe('error');
    expect(row.remaining_usd).toBe(25);
    expect(row.limit_usd).toBe(50);
    expect(row.remaining_percent).toBe(50);
    expect(row.reset_at).toBe('2025-04-01');
    expect(JSON.parse(row.details_json).error).toBeTruthy();
    vi.unstubAllGlobals();
  });
  it('keeps a newer Mac snapshot authoritative over a cloud refresh', async () => {
    await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,limit_usd,remaining_percent,updated_at) VALUES ('refuseless','Refuseless Mac','mac','ok',99,100,99,'2025-06-01T00:00:00.000Z')").run();
    await seedVault('refuseless','api_key',{secret:'fake'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({available:25,key_limit:50})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row = await snapshot('refuseless');
    expect(row.source).toBe('mac');
    expect(row.remaining_usd).toBe(99);
    expect(row.updated_at).toBe('2025-06-01T00:00:00.000Z');
    vi.unstubAllGlobals();
  });
});

describe('/api/sync input validation', () => {
  let token:string;
  beforeEach(async()=>{ token=(await (await logged('/api/device-tokens','POST',{name:'Mac'})).json() as any).token; });
  const sync=(body:unknown)=>request('/api/sync','POST',body,{Authorization:`Bearer ${token}`});
  const base={provider_id:'p',display_name:'P',status:'ok'};
  it('accepts a well-formed snapshot', async () => {
    expect((await sync([{...base,primary_label:'Credits',reset_at:'2025-04-01T00:00:00.000Z',details_json:'{"a":1}'}])).status).toBe(200);
  });
  it.each([
    ['primary_label too long', {...base,primary_label:'x'.repeat(2049)}],
    ['reset_at too long', {...base,reset_at:'2025-04-01T00:00:00.000Z'.padEnd(2049,'0')}],
    ['details_json too long', {...base,details_json:'{"a":"'+'x'.repeat(2049)+'"}'}],
    ['reset_at not a date', {...base,reset_at:'yesterday'}],
    ['details_json invalid JSON', {...base,details_json:'{not json'}],
  ])('rejects %s', async (_name, body) => {
    expect((await sync([body])).status).toBe(400);
  });
});
