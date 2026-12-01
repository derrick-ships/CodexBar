import {beforeAll, afterAll, beforeEach, describe, it, expect, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import {readFileSync} from 'node:fs';
import worker from '../src/worker/index';
import {hash} from '../src/worker/crypto';
import {refresh} from '../src/worker/refresh';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
let db:any; const env:any={VAULT_MASTER_KEY:btoa('a'.repeat(32)),GITHUB_CLIENT_ID:'client',GITHUB_CLIENT_SECRET:'fake',ALLOWED_GITHUB_LOGIN:'derrick-ships'};
const ctx:any={waitUntil(){}};
const request=async(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request('https://example.com'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const logged=(path:string,method='GET',body?:unknown)=>request(path,method,body,{Cookie:'session=test-session'});
beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; for(const sql of readFileSync('migrations/0001_init.sql','utf8').split(';').filter(x=>x.trim())) await db.prepare(sql).run();});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata']) await db.prepare(`DELETE FROM ${table}`).run(); await db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').bind(await hash('test-session'),'derrick-ships','2099-01-01','2025-01-01').run();});
afterAll(async()=>{await mf.dispose();});
describe('Worker API',()=>{
 it.each([['derrick-ships',302],['intruder',403]])('OAuth allowlist %s',async(login,status)=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({access_token:'fake'})).mockResolvedValueOnce(Response.json({login}))); const res=await request('/api/auth/github/callback?code=123&state=abc','GET',undefined,{Cookie:'oauth_state=abc'}); expect(res.status).toBe(status); expect(res.headers.get('set-cookie')?.includes('session=') ?? false).toBe(status===302); vi.unstubAllGlobals();});
 it('stores encrypted vault and never returns secrets',async()=>{const secret='private-example'; expect((await logged('/api/vault/a','PUT',{provider_id:'refuseless',label:'Refuseless',kind:'api_key',config:{secret}})).status).toBe(200); expect(JSON.stringify(await (await logged('/api/vault')).json())).not.toContain(secret); expect(JSON.stringify(await db.prepare('SELECT * FROM vault_entries').all())).not.toContain(secret); expect((await logged('/api/vault/a','DELETE')).status).toBe(204); expect(await (await logged('/api/vault')).json()).toEqual([]);});
 it('mints a token, authenticates sync and merges dashboard',async()=>{const created=await (await logged('/api/device-tokens','POST',{name:'Mac'})).json() as any; expect(created.token).toBeTruthy(); expect(JSON.stringify(await (await logged('/api/device-tokens')).json())).not.toContain(created.token); const body=[{provider_id:'mac-provider',display_name:'Mac provider',status:'ok',remaining_usd:12}]; expect((await request('/api/sync','POST',body)).status).toBe(401); expect((await request('/api/sync','POST',body,{Authorization:`Bearer ${created.token}`})).status).toBe(200); await db.prepare("INSERT INTO snapshots (provider_id,display_name,source,status,remaining_usd,updated_at) VALUES ('cloud','Cloud','cloud','ok',8,'2025-01-01')").run(); const dashboard=await (await logged('/api/dashboard')).json() as any; expect(dashboard.snapshots).toHaveLength(2); expect(dashboard.summary.total_remaining_usd).toBe(20); expect(dashboard.summary.last_mac_sync_at).toBeTruthy(); expect((await logged('/api/device-tokens/'+created.id,'DELETE')).status).toBe(204); expect((await request('/api/sync','POST',body,{Authorization:`Bearer ${created.token}`})).status).toBe(401);});
 it('refreshes all three cloud providers',async()=>{for(const [id,kind,config] of [['refuseless','api_key',{secret:'fake'}],['openai','openai_budget',{adminApiKey:'fake',monthlyBudgetUSD:100,resetDayOfMonth:31}],['custom','custom_endpoint',{url:'https://example.net/data',remainingPath:'credits.left',limitPath:'credits.total',resetAtPath:'reset'}]] as const) expect((await logged('/api/vault/'+id,'PUT',{provider_id:id,label:id,kind,config})).status).toBe(200); vi.stubGlobal('fetch',vi.fn(async(input:any)=>{const url=String(input); if(url.includes('refuseless')) return Response.json({available:25,balance:30,reserved:5,key_limit:50,key_spent:20}); if(url.includes('openai')) {expect(url).toContain('start_time=1740700800');return Response.json({data:[{results:[{amount:{value:30}}]}]});} return Response.json({credits:{left:4,total:10},reset:'2025-04-01'});})); await refresh(env,new Date('2025-03-01T12:00:00Z')); const rows=(await db.prepare('SELECT * FROM snapshots ORDER BY provider_id').all()).results; expect(rows.map((x:any)=>[x.provider_id,x.remaining_usd,x.limit_usd])).toEqual([['custom',4,10],['openai',70,100],['refuseless',25,50]]); expect(rows[1].reset_at).toBe('2025-03-31T00:00:00.000Z'); vi.unstubAllGlobals();});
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

 it('keeps the snapshot while another vault entry still owns the provider',async()=>{
  await put('cp-1','claudeplatform');
  await put('cp-2','claudeplatform');
  await seedSnapshot('claudeplatform');
  expect((await logged('/api/vault/cp-1','DELETE')).status).toBe(204);
  expect(await snapshotRow('claudeplatform')).not.toBeNull();
  expect((await logged('/api/vault/cp-2','DELETE')).status).toBe(204);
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
