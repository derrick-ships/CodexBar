import {applyMigrations} from './migrations';
import {beforeAll, afterAll, beforeEach, describe, it, expect, vi} from 'vitest';
import {Miniflare} from 'miniflare';
import worker from '../src/worker/index';
import {hash, encrypt} from '../src/worker/crypto';
import {refresh, REQUEST_TIMEOUT_MS} from '../src/worker/refresh';
import {saveSnapshot} from '../src/worker/types';
import {
  OPENAI_COOLDOWN_MS,
  OPENAI_LEASE_MS,
  OPENAI_ATTEMPT_BUDGET_MS,
  OPENAI_QUOTA_CAP_MS,
  OPENAI_THROTTLE_CAP_MS,
  acquireOpenAILease,
  clearOpenAIState,
  openaiBackoffMs,
  openaiNextAttempt,
  openaiScope,
  openaiSnapshotGuard,
  recordOpenAILimit,
  recordOpenAISuccess,
  releaseOpenAILease,
  retryAfterMs,
} from '../src/worker/openai-limits';

const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
const masterKey = btoa('a'.repeat(32));
let db:any; const env:any={VAULT_MASTER_KEY:masterKey,GITHUB_CLIENT_ID:'client',GITHUB_CLIENT_SECRET:'fake',ALLOWED_GITHUB_LOGIN:'derrick-ships'};
const ctx:any={waitUntil(){}};
const request=async(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>worker.fetch(new Request('https://example.com'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const logged=(path:string,method='GET',body?:unknown)=>request(path,method,body,{Cookie:'session=test-session'});

beforeAll(async()=>{db=await mf.getD1Database('DB'); env.DB=db; await applyMigrations(db);});
beforeEach(async()=>{vi.restoreAllMocks(); for(const table of ['sessions','vault_entries','device_tokens','snapshots','sync_metadata','openai_api_state','openai_api_leases','openai_api_scopes']) await db.prepare(`DELETE FROM ${table}`).run(); await db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').bind(await hash('test-session'),'derrick-ships','2099-01-01','2025-01-01').run();});
afterAll(async()=>{await mf.dispose();});

const seedOpenAI=async(id:string,config:Record<string,unknown>={})=>{
  const e=await encrypt(masterKey,{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1,...config});
  await db.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,id,id,'openai_budget',e.encrypted_payload,e.iv,'2025-01-01').run();
};
const snapshot=async(id:string)=>(await db.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(id).first()) as any;
const state=(id:string)=>db.prepare('SELECT * FROM openai_api_state WHERE account_id = ?').bind(id).first() as Promise<any>;
const costsOk=()=>Response.json({data:[{results:[{amount:{value:10}}]}]});
/* The guard an in-flight attempt holds, built from the credential still on disk. */
const guardFor=async(accountId:string,scope:string,owner:string,nowMs:number)=>({
  accountId, scope, owner, nowMs,
  credential:await db.prepare('SELECT encrypted_payload,updated_at FROM vault_entries WHERE id=?').bind(accountId).first()
    .then((r:any)=>({payload:String(r.encrypted_payload),updatedAt:String(r.updated_at)}))});

describe('openaiScope', () => {
  it('keys a known organization and shares one conservative slot otherwise', () => {
    expect(openaiScope({organizationId:'org-abc123'})).toBe('org:org-abc123');
    /* Aliases/keys of the same recorded org collapse to one scope. */
    expect(openaiScope({organizationId:'org-abc123',adminApiKey:'k2'})).toBe(openaiScope({organizationId:'org-abc123',adminApiKey:'k1'}));
    /* Unknown or malformed orgs never guess an identity; they share one slot. */
    for (const bad of [undefined, '', 'not-an-org', 'org-', ' pem ', 42]) expect(openaiScope({organizationId:bad})).toBe('openai:unknown');
  });
});

describe('retryAfterMs', () => {
  const headers=(v:string)=>new Headers({'Retry-After':v});
  it('takes positive seconds and a future HTTP-date as a floor', () => {
    expect(retryAfterMs(headers('120'), 0)).toBe(120_000);
    const at=new Date(10_000).toUTCString();
    expect(retryAfterMs(headers(at), 4_000)).toBe(6_000);
    expect(retryAfterMs(headers('12.5'), 0)).toBe(12_500);
  });
  it('ignores absent, zero, negative and past hints', () => {
    expect(retryAfterMs(new Headers(), 0)).toBeNull();
    expect(retryAfterMs(headers('0'), 0)).toBeNull();
    expect(retryAfterMs(headers('-30'), 0)).toBeNull();
    expect(retryAfterMs(headers(new Date(1_000).toUTCString()), 5_000)).toBeNull();
    expect(retryAfterMs(headers('soon'), 0)).toBeNull();
  });
});

describe('openaiBackoffMs', () => {
  it('grows exponentially, bounded, and never undercuts a server hint', () => {
    const jitter=()=>0.5;
    const one=openaiBackoffMs('throttled', 1, null, jitter);
    const two=openaiBackoffMs('throttled', 2, null, jitter);
    expect(two).toBeGreaterThan(one);
    expect(openaiBackoffMs('throttled', 100, null, jitter)).toBeLessThanOrEqual(OPENAI_THROTTLE_CAP_MS);
    expect(openaiBackoffMs('quota', 100, null, jitter)).toBeLessThanOrEqual(OPENAI_QUOTA_CAP_MS);
    /* A 15-minute Retry-After beats a small first-throttle backoff. */
    expect(openaiBackoffMs('throttled', 1, 15 * 60_000, jitter)).toBe(15 * 60_000);
  });
});

describe('organization lease', () => {
  it('lets one owner hold the slot and refuses a second live owner', async()=>{
    expect(await acquireOpenAILease(db,'org:x','a','a',1_000)).toBe(true);
    expect(await acquireOpenAILease(db,'org:x','b','b',1_000)).toBe(false);
    expect(await openaiNextAttempt(db,'none')).toBeNull();
  });
  it('replaces an expired lease so a crashed writer cannot wedge the org', async()=>{
    expect(await acquireOpenAILease(db,'org:x','dead','dead',1_000)).toBe(true);
    expect(await acquireOpenAILease(db,'org:x','live','live',1_000+OPENAI_LEASE_MS)).toBe(true);
  });
  it('releases only its own lease; a takeover survives a stale release', async()=>{
    await acquireOpenAILease(db,'org:x','owner-a','owner-a',1_000);
    await acquireOpenAILease(db,'org:x','owner-b','owner-b',1_000+OPENAI_LEASE_MS);
    await releaseOpenAILease(db,'org:x','owner-a');
    expect((await db.prepare("SELECT owner FROM openai_api_leases WHERE scope='org:x'").first()).owner).toBe('owner-b');
  });
  it('refuses to persist timing for a writer that no longer owns the lease', async()=>{
    await seedOpenAI('openai:work',{organizationId:'org-x'});
    await acquireOpenAILease(db,'org:org-x','winner','openai:work',1_000);
    const loser=await guardFor('openai:work','org:org-x','loser',5_000);
    expect(await recordOpenAISuccess(db,loser)).toBeNull();
    expect(await recordOpenAILimit(db,loser,'throttled',null)).toBeNull();
    expect(await openaiNextAttempt(db,'openai:work')).toBeNull();
  });
  it('gates lease acquisition atomically on the account cooldown and the known-org hint', async()=>{
    await seedOpenAI('openai:a',{organizationId:'org-x'});
    await seedOpenAI('openai:b',{organizationId:'org-x'});
    /* A's persisted next attempt blocks A even with no lease row. */
    await db.prepare("INSERT INTO openai_api_state (account_id,scope,next_attempt_at,failure_streak,last_outcome,updated_at) VALUES ('openai:a','org:org-x',?,0,'throttled','2025-01-01')").bind(10_000).run();
    expect(await acquireOpenAILease(db,'org:org-x','openai:a','owner',5_000)).toBe(false);
    /* A server hint recorded for the org gates a sibling account of that org. */
    await db.prepare("INSERT INTO openai_api_scopes (scope,retry_at,updated_at) VALUES ('org:org-x',?, '2025-01-01')").bind(10_000).run();
    expect(await acquireOpenAILease(db,'org:org-x','openai:b','owner',5_000)).toBe(false);
    /* An unrelated org is unaffected by that organization's gate. */
    expect(await acquireOpenAILease(db,'org:org-y','openai:c','owner',5_000)).toBe(true);
    /* An unknown-org account is unaffected by a known org's hint. */
    expect(await acquireOpenAILease(db,'openai:unknown','openai:d','owner',5_000)).toBe(true);
  });
});

describe('persisted Retry-After', () => {
  it('persists a known org hint and gates select siblings from it', async()=>{
    await seedOpenAI('openai:a',{organizationId:'org-x'});
    await acquireOpenAILease(db,'org:org-x','openai:a','owner',0);
    await recordOpenAILimit(db,await guardFor('openai:a','org:org-x','owner',0),'throttled',900_000,()=>0.5);
    const scope=await db.prepare("SELECT retry_at FROM openai_api_scopes WHERE scope='org:org-x'").first();
    expect(scope.retry_at).toBeGreaterThanOrEqual(900_000);
    /* Zero-call: the sibling is refused before any upstream attempt. */
    expect(await acquireOpenAILease(db,'org:org-x','openai:b','owner2',1_000)).toBe(false);
  });
  it('does not persist a scope hint for an unknown org: only serialization applies', async()=>{
    await seedOpenAI('openai:a');
    await acquireOpenAILease(db,'openai:unknown','openai:a','owner',0);
    await recordOpenAILimit(db,await guardFor('openai:a','openai:unknown','owner',0),'throttled',900_000,()=>0.5);
    expect(await db.prepare("SELECT * FROM openai_api_scopes WHERE scope='openai:unknown'").first()).toBeNull();
    /* A is gated by its own state, but after release B (no hint of its own) proceeds. */
    expect(await acquireOpenAILease(db,'openai:unknown','openai:a','owner2',1_000)).toBe(false);
    await releaseOpenAILease(db,'openai:unknown','owner');
    expect(await acquireOpenAILease(db,'openai:unknown','openai:b','owner2',1_000)).toBe(true);
  });
  it('honours a Retry-After longer than 24h without an early clamp, including HTTP-dates', async()=>{
    expect(openaiBackoffMs('throttled',1,36*3_600_000,()=>0.5)).toBe(36*3_600_000);
    const at=new Date(2*86_400_000).toUTCString();
    expect(retryAfterMs(new Headers({'Retry-After':at}),0)).toBe(2*86_400_000);
  });
});

describe('attempt deadline', () => {
  it('keeps the whole-attempt budget inside the lease margin', ()=>{
    /* One deadline covers every fetch and body read, and it fires before the
       lease can be taken over, so a slow body cannot outlive its owner. */
    expect(OPENAI_ATTEMPT_BUDGET_MS).toBeLessThan(OPENAI_LEASE_MS);
    expect(REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(OPENAI_ATTEMPT_BUDGET_MS);
    expect(OPENAI_LEASE_MS-OPENAI_ATTEMPT_BUDGET_MS).toBeGreaterThanOrEqual(10_000);
  });
});

describe('live rotation race', () => {
  it('a credential rotated mid-flight is not overwritten by the old response', async()=>{
    await seedOpenAI('openai:a',{adminApiKey:'sk-admin-old'});
    let release!:()=>void; const gate=new Promise<void>(r=>{release=r;});
    vi.stubGlobal('fetch', vi.fn(async()=>{ await gate; return costsOk(); }));
    try {
      const pending=refresh(env,new Date('2025-03-15T12:00:00Z'));
      /* While A's response is in flight, rotate its key the way PUT does. */
      await new Promise(r=>setTimeout(r,10));
      const e=await encrypt(masterKey,{adminApiKey:'sk-admin-new',monthlyBudgetUSD:100,resetDayOfMonth:1});
      await db.prepare("UPDATE vault_entries SET encrypted_payload=?,iv=?,updated_at='2025-01-02' WHERE id='openai:a'").bind(e.encrypted_payload,e.iv).run();
      release();
      await pending;
      /* The stale success neither writes a snapshot nor persists a cooldown. */
      expect(await snapshot('openai:a')).toBeNull();
      expect(await openaiNextAttempt(db,'openai:a')).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
  it('a deleted entry mid-flight is not recreated by the old response', async()=>{
    await seedOpenAI('openai:a');
    let release!:()=>void; const gate=new Promise<void>(r=>{release=r;});
    vi.stubGlobal('fetch', vi.fn(async()=>{ await gate; return costsOk(); }));
    try {
      const pending=refresh(env,new Date('2025-03-15T12:00:00Z'));
      await new Promise(r=>setTimeout(r,10));
      await db.prepare("DELETE FROM vault_entries WHERE id='openai:a'").run();
      release();
      await pending;
      expect(await snapshot('openai:a')).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('atomic guarded snapshot write', () => {
  it('refuses a rotated credential so an old response cannot overwrite or recreate', async()=>{
    await seedOpenAI('openai:a',{organizationId:'org-x'});
    const before=await db.prepare("SELECT id,encrypted_payload,updated_at FROM vault_entries WHERE id='openai:a'").first();
    const guard={accountId:'openai:a',scope:'org:org-x',owner:'o',nowMs:0,credential:{payload:before.encrypted_payload,updatedAt:before.updated_at}};
    /* The writing attempt holds the org lease while its snapshot lands. */
    await db.prepare("INSERT INTO openai_api_leases (scope,owner,expires_at,updated_at) VALUES ('org:org-x','o',?, '2025-01-01')").bind(OPENAI_LEASE_MS).run();
    await saveSnapshot(db,{provider_id:'openai:a',display_name:'A',source:'cloud',status:'ok',remaining_usd:1,limit_usd:2,updated_at:new Date(0).toISOString()},openaiSnapshotGuard(guard));
    expect((await snapshot('openai:a')).remaining_usd).toBe(1);
    /* Rotate the credential: the old guard no longer matches. */
    const e=await encrypt(masterKey,{adminApiKey:'sk-admin-new',monthlyBudgetUSD:100,resetDayOfMonth:1,organizationId:'org-x'});
    await db.prepare("UPDATE vault_entries SET encrypted_payload=?,iv=?,updated_at='2025-01-02' WHERE id='openai:a'").bind(e.encrypted_payload,e.iv).run();
    const stale=await saveSnapshot(db,{provider_id:'openai:a',display_name:'A',source:'cloud',status:'ok',remaining_usd:99,limit_usd:100,updated_at:new Date(1_000).toISOString()},openaiSnapshotGuard(guard));
    expect(stale.meta.changes).toBe(0);
    expect((await snapshot('openai:a')).remaining_usd).toBe(1);
    /* Deleting the entry cannot be resurrected by the stale guard either. */
    await db.prepare("DELETE FROM vault_entries WHERE id='openai:a'").run();
    const resurrect=await saveSnapshot(db,{provider_id:'openai:a',display_name:'A',source:'cloud',status:'ok',remaining_usd:5,limit_usd:5,updated_at:new Date(2_000).toISOString()},openaiSnapshotGuard(guard));
    expect(resurrect.meta.changes).toBe(0);
    expect(await snapshot('openai:a')).toMatchObject({remaining_usd:1});
  });
});

describe('success cooldown', () => {
  const now=new Date('2025-03-15T12:00:00Z');
  it('parks a successful account for ten minutes, then polls again', async()=>{
    await seedOpenAI('openai');
    const spy=vi.fn(async()=>costsOk());
    vi.stubGlobal('fetch', spy);
    try {
      await refresh(env,now);
      expect(spy).toHaveBeenCalledTimes(1);
      const saved=await state('openai');
      expect(saved.last_outcome).toBe('ok');
      expect(saved.next_attempt_at).toBe(now.getTime()+OPENAI_COOLDOWN_MS);
      /* A second poll inside the cooldown skips without touching upstream. */
      expect(await refresh(env,new Date(now.getTime()+60_000))).toMatchObject({skipped:1});
      expect(spy).toHaveBeenCalledTimes(1);
      /* Past the cooldown it reads again. */
      await refresh(env,new Date(now.getTime()+OPENAI_COOLDOWN_MS+1));
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('tenancy and fairness', () => {
  it('shares one unknown-org slot, so same-org aliases do not run concurrently', async()=>{
    await seedOpenAI('openai:a',{adminApiKey:'sk-admin-a'});
    await seedOpenAI('openai:b',{adminApiKey:'sk-admin-b'});
    const live=[] as string[]; let peak=0; let release!:()=>void;
    const gate=new Promise<void>(r=>{release=r;});
    vi.stubGlobal('fetch', vi.fn(async(input:any)=>{ live.push(String(input)); peak=Math.max(peak,live.length); await gate; live.pop(); return costsOk(); }));
    const done=refresh(env,new Date('2025-03-15T12:00:00Z'));
    await vi.waitFor(()=>expect(live.length).toBe(1)); // only one in flight despite two accounts
    await new Promise(r=>setTimeout(r,20));
    expect(peak).toBe(1);
    release();
    await done;
    /* Both accounts still get their own reading in the same run. */
    expect((await snapshot('openai:a')).status).toBe('ok');
    expect((await snapshot('openai:b')).status).toBe('ok');
    vi.unstubAllGlobals();
  });
  it('keeps a lease for one organization from blocking a different known org', async()=>{
    await seedOpenAI('openai:a',{adminApiKey:'sk-admin-a',organizationId:'org-alpha'});
    await seedOpenAI('openai:b',{adminApiKey:'sk-admin-b',organizationId:'org-beta'});
    expect(openaiScope({organizationId:'org-alpha'})).not.toBe(openaiScope({organizationId:'org-beta'}));
    /* A live alpha lease (expiry far ahead of the run clock) gates only alpha. */
    await acquireOpenAILease(db,'org:org-alpha','openai:a','held',Date.now()+OPENAI_LEASE_MS*100);
    vi.stubGlobal('fetch', vi.fn(async()=>costsOk()));
    try {
      const done=await refresh(env,new Date('2025-03-15T12:00:00Z'));
      expect(done).toMatchObject({updated:1,skipped:1});
      expect(await snapshot('openai:a')).toBeNull();
      expect((await snapshot('openai:b')).status).toBe('ok');
    } finally { vi.unstubAllGlobals(); await releaseOpenAILease(db,'org:org-alpha','held'); }
  });
  it('skips a concurrent refresh while another isolate holds the account', async()=>{
    await seedOpenAI('openai');
    let release!:()=>void, entered!:()=>void;
    const waiting=new Promise<void>(r=>{release=r;});
    const started=new Promise<void>(r=>{entered=r;});
    vi.stubGlobal('fetch', vi.fn(async()=>{ entered(); await waiting; return costsOk(); }));
    const first=refresh(env,new Date('2025-03-15T12:00:00Z'));
    try {
      await started;
      expect(await refresh(env,new Date('2025-03-15T12:00:00Z'))).toMatchObject({skipped:1});
      release();
      expect(await first).toMatchObject({updated:1});
      expect(await snapshot('openai')).toMatchObject({status:'ok'});
    } finally { release(); await first; vi.unstubAllGlobals(); }
  });
});

describe('lease safety on failure', () => {
  it('releases the org slot after an upstream error so the next run can try again', async()=>{
    await seedOpenAI('openai');
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('boom',{status:500})));
    try {
      await refresh(env,new Date('2025-03-15T12:00:00Z'));
      expect((await snapshot('openai')).status).toBe('error');
      const lease=await db.prepare("SELECT * FROM openai_api_leases WHERE scope='openai:unknown'").first();
      expect(lease).toBeNull();
      /* No cooldown was persisted for a non-429 failure, so the next run retries. */
      expect(await openaiNextAttempt(db,'openai')).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });
  it('lets another isolate recover an org slot left by a terminated worker', async()=>{
    /* A crashed writer left a lease expiring in the past relative to the run clock. */
    await db.prepare('INSERT INTO openai_api_leases (scope,owner,expires_at,updated_at) VALUES (?,?,?,?)')
      .bind('openai:unknown','dead-worker',1_000,'2025-01-01').run();
    await seedOpenAI('openai');
    const spy=vi.fn(async()=>costsOk());
    vi.stubGlobal('fetch', spy);
    try {
      const done=await refresh(env,new Date('2025-03-15T12:00:00Z'));
      expect(done).toMatchObject({updated:1});
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('persisted exponential backoff', () => {
  it('doubles the fallback window across repeated throttles and caps it', async()=>{
    await seedOpenAI('openai');
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('slow',{status:429,headers:{'Retry-After':'0'}})));
    try {
      const clock=Date.now();
      await refresh(env,new Date(clock));
      const first=(await state('openai')).next_attempt_at-clock;
      await db.prepare('DELETE FROM openai_api_state').run();
      await acquireOpenAILease(db,'openai:unknown','openai','own',clock);
      const guard=await guardFor('openai','openai:unknown','own',clock);
      await recordOpenAILimit(db,guard,'throttled',null,()=>0.5);
      await recordOpenAILimit(db,guard,'throttled',null,()=>0.5);
      const streakTwo=await state('openai');
      expect(streakTwo.failure_streak).toBe(2);
      expect(streakTwo.next_attempt_at-clock).toBeGreaterThan(first);
      for(let i=0;i<20;i++) await recordOpenAILimit(db,guard,'throttled',null,()=>1);
      expect((await state('openai')).next_attempt_at-clock).toBeLessThanOrEqual(OPENAI_THROTTLE_CAP_MS);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('throttle and quota 429s', () => {
  const now=new Date('2025-03-15T12:00:00Z');
  it('defers a long Retry-After to a persisted next attempt without sleeping', async()=>{
    await seedOpenAI('openai');
    const spy=vi.fn(async()=>new Response('slow',{status:429,headers:{'Retry-After':'900'}}));
    vi.stubGlobal('fetch', spy);
    try {
      const before=Date.now();
      await refresh(env,now);
      expect(Date.now()-before).toBeLessThan(5_000); // no inline sleep
      expect(spy).toHaveBeenCalledTimes(1);           // no in-request resend
      const row=await snapshot('openai');
      expect(row.status).toBe('error');
      const details=JSON.parse(row.details_json);
      expect(details.rate_limited).toBe('throttled');
      const persisted=await state('openai');
      expect(persisted.next_attempt_at).toBeGreaterThanOrEqual(now.getTime()+900_000);
      expect(Date.parse(details.retry_at)).toBe(persisted.next_attempt_at);
      /* The persisting next-attempt time gates the next cron pass too. */
      expect(await refresh(env,new Date(now.getTime()+300_000))).toMatchObject({skipped:1});
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it('does not retry a quota 429 and says what to do about it', async()=>{
    await seedOpenAI('openai');
    const spy=vi.fn(async()=>Response.json({error:{code:'insufficient_quota'}},{status:429}));
    vi.stubGlobal('fetch', spy);
    try {
      await refresh(env,now);
      expect(spy).toHaveBeenCalledTimes(1);
      const details=JSON.parse((await snapshot('openai')).details_json);
      expect(details.rate_limited).toBe('quota');
      expect(details.error).toMatch(/add credits|billing/i);
      expect((await state('openai')).failure_streak).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it('resets the streak after a success so a later limit starts small again', async()=>{
    await seedOpenAI('openai');
    try {
      vi.stubGlobal('fetch', vi.fn(async()=>new Response('slow',{status:429,headers:{'Retry-After':'0'}})));
      await refresh(env,now);
      expect((await state('openai')).failure_streak).toBe(1);
      await db.prepare('DELETE FROM openai_api_state').run();
      vi.stubGlobal('fetch', vi.fn(async()=>costsOk()));
      await refresh(env,now);
      expect((await state('openai')).failure_streak).toBe(0);
      expect((await state('openai')).last_outcome).toBe('ok');
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('recovery', () => {
  const now=new Date('2025-03-15T12:00:00Z');
  it('a saved credential retires the backoff streak but honours a server Retry-After', async()=>{
    await seedOpenAI('openai');
    await acquireOpenAILease(db,'openai:unknown','openai','owner',now.getTime());
    const serverHint=now.getTime()+30*60_000;
    await recordOpenAILimit(db,await guardFor('openai','openai:unknown','owner',now.getTime()),'quota',30*60_000,()=>0.5);
    await releaseOpenAILease(db,'openai:unknown','owner');
    await clearOpenAIState(db,'openai',now.getTime()+1_000);
    const after=await state('openai');
    expect(after.failure_streak).toBe(0);
    expect(after.next_attempt_at).toBe(serverHint);
  });
  it('a changed OpenAI key clears the cooldown; re-saving the same key does not', async()=>{
    await seedOpenAI('openai');
    vi.stubGlobal('fetch', vi.fn(async()=>costsOk()));
    try {
      await refresh(env,now);
      expect((await state('openai')).next_attempt_at).toBeGreaterThan(now.getTime());
      /* Re-saving the same credential is not a reconnect: the park stands. */
      const same=await logged('/api/vault/openai','PUT',{provider_id:'openai',label:'OpenAI',kind:'openai_budget',
        config:{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1}},{'If-Match':'*'});
      expect(same.status).toBe(200);
      expect((await state('openai')).last_outcome).toBe('ok');
      /* A new key does clear it for the next refresh. */
      const res=await logged('/api/vault/openai','PUT',{provider_id:'openai',label:'OpenAI',kind:'openai_budget',
        config:{adminApiKey:'sk-admin-new',monthlyBudgetUSD:100,resetDayOfMonth:1}},{'If-Match':'*'});
      expect(res.status).toBe(200);
      const next=await state('openai');
      expect(next.last_outcome).toBe('reset');
      expect(next.next_attempt_at).toBeLessThanOrEqual(Date.now());
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('entry points share the cooldown', () => {
  it('a manual POST refresh and a PUT ?refresh=1 both honour the 10-minute park', async()=>{
    await seedOpenAI('openai');
    const spy=vi.fn(async()=>costsOk());
    vi.stubGlobal('fetch', spy);
    try {
      /* First reading through the manual refresh route. */
      expect((await logged('/api/refresh','POST')).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
      /* A cron-style refresh inside the window reads nothing upstream. */
      await refresh(env);
      expect(spy).toHaveBeenCalledTimes(1);
      /* A save-triggered refresh inside the window also stands down. */
      const saved=await logged('/api/vault/openai?refresh=1','PUT',{provider_id:'openai',label:'OpenAI',kind:'openai_budget',
        config:{adminApiKey:'sk-admin-ok',monthlyBudgetUSD:100,resetDayOfMonth:1}},{'If-Match':'*'});
      expect(saved.status).toBe(200);
      expect((await saved.json() as any).refresh).toMatchObject({skipped:1});
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('dashboard status', () => {
  it('exposes the persisted retry time and limit class on the snapshot row', async()=>{
    await seedOpenAI('openai');
    vi.stubGlobal('fetch', vi.fn(async()=>new Response('slow',{status:429,headers:{'Retry-After':'60'}})));
    try {
      await refresh(env,new Date('2025-03-15T12:00:00Z'));
      const body=await (await logged('/api/dashboard')).json() as any;
      const row=body.snapshots.find((s:any)=>s.provider_id==='openai');
      expect(JSON.parse(row.details_json)).toMatchObject({rate_limited:'throttled'});
      expect(JSON.parse(row.details_json).retry_at).toBeTruthy();
    } finally { vi.unstubAllGlobals(); }
  });
});
