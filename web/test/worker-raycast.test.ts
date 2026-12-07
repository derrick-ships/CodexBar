import {applyMigrations} from './migrations';
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import {encrypt} from '../src/worker/crypto';
import {raycastCookie, refresh} from '../src/worker/refresh';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
const masterKey = btoa('a'.repeat(32));
let db:any; const env:any={VAULT_MASTER_KEY:masterKey};
const status=(value:number,headers:Record<string,string>={})=>new Response('denied',{status:value,headers});

beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; await applyMigrations(db);});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata','openai_api_state','openai_api_leases','openai_api_scopes']) await db.prepare(`DELETE FROM ${table}`).run();});
afterAll(async()=>{await mf.dispose();});

const seedVault=async(id:string,provider_id:string,kind:string,config:Record<string,unknown>,updated_at='2025-01-01')=>{
  const e=await encrypt(masterKey,config);
  await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)')
    .bind(id,provider_id,'Raycast',kind,e.encrypted_payload,e.iv,updated_at).run();
};
const snapshot=async(id:string)=>(await db.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(id).first()) as any;
const errorOf=(row:any)=>JSON.parse(row.details_json).error as string;

describe('raycast cookie normalization', () => {
  it('boxes a bare session value into the one permitted cookie', () => {
    expect(raycastCookie('abc123')).toBe('__raycast_session=abc123');
  });
  it('keeps only __raycast_session and an optional csrf_token from a header', () => {
    expect(raycastCookie('__raycast_session=s1; csrf_token=t1; other=leak')).toBe('__raycast_session=s1; csrf_token=t1');
    expect(raycastCookie('Cookie: __raycast_session=s1; csrf_token=t1')).toBe('__raycast_session=s1; csrf_token=t1');
  });
  it('drops a csrf_token without a session and rejects malformed input', () => {
    expect(raycastCookie('csrf_token=only')).toBeNull();
    expect(raycastCookie('')).toBeNull();
    expect(raycastCookie('   ')).toBeNull();
    expect(raycastCookie('__raycast_session=')).toBeNull();
    expect(raycastCookie('__raycast_session=a;b')).toBeNull();
    expect(raycastCookie('__raycast_session=has space')).toBeNull();
    expect(raycastCookie('__raycast_session=bad\nvalue')).toBeNull();
  });
});

describe('native raycast template', () => {
  it('sends only the session cookie, to exactly the credits route, and maps the credits', async () => {
    await seedVault('raycast','raycast','api_key',{secret:'__raycast_session=s1; csrf_token=t1; tracker=leak'});
    const spy=vi.fn(async()=>Response.json({remaining_balance_credits:337.38,total_balance_credits:500,next_credits_at:'2026-07-01T00:00:00Z',funding_subscription:{tier:'pro_plus'}}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('raycast');
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBeNull();
    expect(row.remaining_percent).toBeCloseTo(67.476);
    expect(row.reset_at).toBe('2026-07-01T00:00:00.000Z');
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'credits',window:'Credits',remaining_credits:337.38,total_credits:500,tier:'Pro+'});
    const [url,init]=spy.mock.calls[0] as [string,RequestInit];
    expect(url).toBe('https://www.raycast.com/frontend_api/current_user/ai_credits');
    expect(init.redirect).toBe('error');
    const headers=init.headers as Record<string,string>;
    expect(headers.Cookie).toBe('__raycast_session=s1; csrf_token=t1');
    expect(headers.Origin).toBe('https://www.raycast.com');
    expect(headers.Authorization).toBeUndefined();
    vi.unstubAllGlobals();
  });
  it('accepts a bare session value and a decimal-string payload', async () => {
    await seedVault('raycast','raycast','api_key',{secret:'plain-session'});
    const spy=vi.fn(async()=>Response.json({remaining_balance_credits:'12.5',total_balance_credits:'20'}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('raycast');
    expect(row.status).toBe('ok');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({Cookie:'__raycast_session=plain-session'});
    expect(JSON.parse(row.details_json)).toMatchObject({remaining_credits:12.5,total_credits:20});
    vi.unstubAllGlobals();
  });
  it('maps a 401 to a sign-in-again message without echoing the cookie', async () => {
    await seedVault('raycast','raycast','api_key',{secret:'secret-session'});
    vi.stubGlobal('fetch', vi.fn(async()=>status(401)));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('raycast');
    expect(row.status).toBe('error');
    expect(errorOf(row)).toMatch(/sign in|expired/i);
    expect(errorOf(row)).not.toContain('secret-session');
    vi.unstubAllGlobals();
  });
  it.each([
    [403,/denied/i],
    [429,/rate limited/i],
    [503,/unavailable/i],
    [418,/HTTP 418/i],
  ] as const)('maps HTTP %i to a clear error', async (code,pattern) => {
    await seedVault('raycast','raycast','api_key',{secret:'s1'});
    vi.stubGlobal('fetch', vi.fn(async()=>status(code)));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(errorOf(await snapshot('raycast'))).toMatch(pattern);
    vi.unstubAllGlobals();
  });
  it.each([
    ['both amounts missing',{}],
    ['a negative remaining',{remaining_balance_credits:-1,total_balance_credits:10}],
    ['a non-decimal string',{remaining_balance_credits:'ten',total_balance_credits:10}],
    ['a boolean amount',{remaining_balance_credits:true,total_balance_credits:10}],
    ['an invalid date',{remaining_balance_credits:1,total_balance_credits:2,next_credits_at:'soon'}],
  ])('rejects a malformed payload with %s', async (_label,payload) => {
    await seedVault('raycast','raycast','api_key',{secret:'s1'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json(payload)));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('raycast');
    expect(row.status).toBe('error');
    expect(errorOf(row)).toMatch(/Invalid Raycast credits response/);
    vi.unstubAllGlobals();
  });
  it('rejects a non-JSON body', async () => {
    await seedVault('raycast','raycast','api_key',{secret:'s1'});
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('<html>gateway</html>',{status:200})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(errorOf(await snapshot('raycast'))).toBe('Invalid Raycast credits response: expected JSON');
    vi.unstubAllGlobals();
  });
  it('never calls fetch for a missing or malformed session', async () => {
    await seedVault('raycast','raycast','api_key',{secret:'csrf_token=only'});
    const spy=vi.fn();
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(spy).not.toHaveBeenCalled();
    expect(errorOf(await snapshot('raycast'))).toMatch(/session cookie/i);
    vi.unstubAllGlobals();
  });
  it('does not treat a rollover balance above the allowance as over 100%', async () => {
    await seedVault('raycast','raycast','api_key',{secret:'s1'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({remaining_balance_credits:750,total_balance_credits:500})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await snapshot('raycast')).remaining_percent).toBe(100);
    vi.unstubAllGlobals();
  });
  it('keeps a per-account raycast id distinct', async () => {
    await seedVault('raycast:work','raycast:work','api_key',{secret:'s1'});
    vi.stubGlobal('fetch', vi.fn(async()=>Response.json({remaining_balance_credits:5,total_balance_credits:10})));
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect(await snapshot('raycast:work')).toMatchObject({status:'ok'});
    vi.unstubAllGlobals();
  });
});

describe('manual higgsfield plan template', () => {
  it('reports the entered credits with no request and no inferred values', async () => {
    await seedVault('higgsfield-plan','higgsfield-plan','api_key',{manual:true,secret:'manual',creditBalance:40});
    const spy=vi.fn();
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('higgsfield-plan');
    expect(spy).not.toHaveBeenCalled();
    expect(row.status).toBe('ok');
    expect(row.remaining_usd).toBeNull();
    expect(row.remaining_percent).toBeNull();
    expect(row.reset_at).toBeNull();
    expect(row.primary_label).toBe('40 credits (manual)');
    expect(JSON.parse(row.details_json)).toMatchObject({measurement_kind:'credits',source:'manual',status:'manual',verified:false,remaining_credits:40,monthly_credits:null});
    vi.unstubAllGlobals();
  });
  it('computes a percentage only when an allotment is present', async () => {
    await seedVault('higgsfield-plan','higgsfield-plan','api_key',{manual:true,secret:'manual',creditBalance:40,monthlyBudget:100});
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const row=await snapshot('higgsfield-plan');
    expect(row.remaining_percent).toBe(40);
    expect(row.reset_at).toBeNull();
  });
  it('keeps an explicit zero, rather than treating a missing amount as zero', async () => {
    await seedVault('higgsfield-plan','higgsfield-plan','api_key',{manual:true,secret:'manual',creditBalance:0});
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((await snapshot('higgsfield-plan')).remaining_percent).toBeNull();
    expect((await snapshot('higgsfield-plan')).primary_label).toBe('0 credits (manual)');
    await db.prepare("DELETE FROM snapshots WHERE provider_id='higgsfield-plan'").run();
    await db.prepare("DELETE FROM vault_entries WHERE id='higgsfield-plan'").run();
    await seedVault('higgsfield-plan','higgsfield-plan','api_key',{manual:true,secret:'manual'});
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    const missing=await snapshot('higgsfield-plan');
    expect(missing.status).toBe('error');
    expect(errorOf(missing)).toMatch(/remaining credit balance/i);
  });
  it('stamps the reading with the user edit, so a cron re-read never restamps or counts as a change', async () => {
    /* The vault row was last edited at the user's save; the cron runs much later. */
    await seedVault('higgsfield-plan','higgsfield-plan','api_key',
      {manual:true,secret:'manual',creditBalance:40},'2026-11-20T09:00:00.000Z');
    const first=await refresh(env, new Date('2026-12-01T12:00:00Z'),'higgsfield-plan');
    const row=await snapshot('higgsfield-plan');
    /* The observation belongs to the edit, not to the cron clock. */
    expect(row.updated_at).toBe('2026-11-20T09:00:00.000Z');
    expect(row.last_success_at).toBe('2026-11-20T09:00:00.000Z');
    expect(JSON.parse(row.details_json)).toMatchObject({manual:true,reported_at:'2026-11-20T09:00:00.000Z'});
    /* A second cron pass over unchanged local values leaves every stamp put:
       the reading never looks freshly measured just because the cron ran. */
    expect(first.updated).toBe(1);
    await refresh(env, new Date('2026-12-02T12:00:00Z'),'higgsfield-plan');
    const again=await snapshot('higgsfield-plan');
    expect(again.updated_at).toBe('2026-11-20T09:00:00.000Z');
    expect(again.last_success_at).toBe('2026-11-20T09:00:00.000Z');
    expect(JSON.parse(again.details_json)).toMatchObject({reported_at:'2026-11-20T09:00:00.000Z'});
  });
  it('carries a user-entered renewal date and refuses to infer one', async () => {
    await seedVault('higgsfield-plan','higgsfield-plan','api_key',
      {manual:true,secret:'manual',creditBalance:40,renewalAt:'2026-12-28'});
    await refresh(env, new Date('2026-12-01T12:00:00Z'));
    const row=await snapshot('higgsfield-plan');
    expect(row.reset_at).toBe(new Date('2026-12-28').toISOString());
    expect(JSON.parse(row.details_json)).toMatchObject({renewal_at:row.reset_at});
    /* A legacy entry with no date keeps none — never a billing-cycle guess. */
    await db.prepare('DELETE FROM snapshots').run();
    await db.prepare('DELETE FROM vault_entries').run();
    await seedVault('higgsfield-plan','higgsfield-plan','api_key',{manual:true,secret:'manual',creditBalance:10});
    await refresh(env, new Date('2026-12-01T12:00:00Z'));
    expect((await snapshot('higgsfield-plan')).reset_at).toBeNull();
  });
  it('does not alter the API-key Higgsfield identity', async () => {
    await seedVault('higgsfield','higgsfield','api_key',{secret:'hfkey',creditBalance:120});
    const spy=vi.fn(async()=>Response.json({balance:75}));
    vi.stubGlobal('fetch', spy);
    await refresh(env, new Date('2025-03-01T12:00:00Z'));
    expect((spy.mock.calls[0][0] as string)).toBe('https://platform.higgsfield.ai/api/v1/balance');
    expect(await snapshot('higgsfield')).toMatchObject({status:'ok'});
    expect(await snapshot('higgsfield-plan')).toBeNull();
    vi.unstubAllGlobals();
  });
});
