// OpenAI API rate-limit coordination for the cloud refresh runner.
//
// OpenAI sends `429` for both ordinary throttling and exhausted quota/billing,
// and documents `Retry-After` (seconds or HTTP-date) on some of them:
// https://developers.openai.com/api/docs/guides/rate-limits
// https://developers.openai.com/api/docs/error-codes
//
// Three D1-backed primitives keep cron, the manual refresh route and a
// `PUT ?refresh=1` save from stampeding one account or one organization:
//
//  * `openai_api_state` — one row per account holding the persisted next-attempt
//    time. A success parks the account for `OPENAI_COOLDOWN_MS` (10 minutes) so
//    every entry point shares the same poll cooldown. A 429 parks it for a
//    bounded, jittered exponential backoff that never undercuts a valid
//    `Retry-After`, so nothing sleeps inside the Worker and a long hint is
//    deferred to a later request instead of being truncated.
//  * `openai_api_scopes` — one row per *known* organization holding a
//    server-directed `Retry-After`. A 429 with a hint for one account of an
//    organization gates every other account of that same organization, because
//    they share its upstream quota. An unknown organization never writes here,
//    so unrelated accounts stay independent (only their own state gates them).
//  * `openai_api_leases` — one row per organization scope, so at most one
//    upstream call per organization is in flight across aliases, keys and
//    isolates. Acquisition is a single statement that also refuses while the
//    account or organization scope is still cooling down. A crashed Worker's
//    lease expires and can be taken over; a stale writer only ever releases and
//    persists for its own lease.
//
// Every write (state timing and snapshot) is conditioned atomically on this
// attempt still owning an unexpired lease *and* the vault credential it read
// being unchanged, so a response that arrives after a credential rotation, a
// delete or a lease takeover cannot overwrite or recreate anything.
//
// The organization is only known when the user supplied `organizationId`.
// Without it every OpenAI API account shares one conservative "unknown"
// scope, which serializes them rather than guessing that two keys belong to
// the same org (that would cost an extra discovery call the plan forbids).
export const OPENAI_COOLDOWN_MS = 10 * 60_000;
export const OPENAI_LEASE_MS = 60_000;
// The whole attempt — fetches *and* body reads — must finish inside the lease,
// taking over only after it expires. 45s leaves a 15s renewal margin.
export const OPENAI_ATTEMPT_BUDGET_MS = 45_000;
export const OPENAI_THROTTLE_BASE_MS = 60_000;
export const OPENAI_THROTTLE_CAP_MS = 30 * 60_000;
export const OPENAI_QUOTA_BASE_MS = 30 * 60_000;
export const OPENAI_QUOTA_CAP_MS = 2 * 60 * 60_000;

export type OpenAILimitKind = 'throttled' | 'quota';

/** A classified 429, carrying the server's Retry-After hint in milliseconds. */
export class OpenAIRateLimited extends Error {
  constructor(readonly kind: OpenAILimitKind, readonly retryAfter: number | null, text: string) { super(text); }
}

const ORGANIZATION_ID = /^org-[A-Za-z0-9]{1,64}$/;
const KNOWN_SCOPE = 'org:';

/**
 * The lease scope for an OpenAI API credential: the trusted organization id when
 * the user recorded one, otherwise one shared conservative slot for every
 * unknown-org account. Aliases and separate keys for the same recorded org land
 * on the same scope, so they can never call that organization concurrently.
 */
export function openaiScope(config: Record<string, unknown>): string {
  const organization = typeof config.organizationId === 'string' ? config.organizationId.trim() : '';
  return ORGANIZATION_ID.test(organization) ? `${KNOWN_SCOPE}${organization}` : 'openai:unknown';
}

/** True only for a scope the user pinned to one organization. */
export function isKnownOpenAIScope(scope: string): boolean {
  return scope.startsWith(KNOWN_SCOPE);
}

/** The credential an attempt read, as stored: any edit changes both columns. */
export type OpenAICredential = { payload: string; updatedAt: string };

/**
 * Everything a write needs to prove it is still the attempt that read the data:
 * the lease it owns, the refresh clock it ran on, and the vault rows it decrypted.
 */
export type OpenAIGuard = {
  accountId: string;
  scope: string;
  owner: string;
  nowMs: number;
  credential: OpenAICredential;
};

// A write only lands while this attempt still owns its unexpired lease and the
// vault entry still holds the exact credential bytes it read. Rotating a key,
// deleting the account or being taken over by another owner fails every clause.
const GUARD = `EXISTS (SELECT 1 FROM openai_api_leases WHERE scope=? AND owner=? AND expires_at>?)
  AND EXISTS (SELECT 1 FROM vault_entries WHERE id=? AND encrypted_payload=? AND updated_at=?)`;
function guardBinds(guard: OpenAIGuard, nowMs = guard.nowMs): unknown[] {
  return [guard.scope, guard.owner, nowMs, guard.accountId, guard.credential.payload, guard.credential.updatedAt];
}

/**
 * A predicate + binds that make a snapshot write conditional on the same guard.
 * `types.ts` appends it to the snapshot upsert while the lease is still held.
 */
export function openaiSnapshotGuard(guard: OpenAIGuard, nowMs = guard.nowMs): { sql: string; binds: unknown[] } {
  return { sql: GUARD, binds: guardBinds(guard, nowMs) };
}

/**
 * Takes the organization's upstream slot for one attempt. A live lease owned by
 * anyone else wins; an expired lease (a Worker that terminated mid-fetch) is
 * replaced. The same statement refuses when this account's persisted next
 * attempt or, for a known organization, the organization's server-directed
 * retry is still in the future — so the gate is atomic with the claim and no
 * caller can slip a call in between the check and the lease. Returns false when
 * this attempt must stand down.
 */
export async function acquireOpenAILease(db: D1Database, scope: string, accountId: string, owner: string, nowMs: number): Promise<boolean> {
  const result = await db.prepare(`INSERT INTO openai_api_leases (scope,owner,expires_at,updated_at)
    SELECT ?,?,?,?
    WHERE NOT EXISTS (SELECT 1 FROM openai_api_state WHERE account_id=? AND next_attempt_at>?)
      AND NOT EXISTS (SELECT 1 FROM openai_api_scopes WHERE scope=? AND retry_at>?)
    ON CONFLICT(scope) DO UPDATE SET owner=excluded.owner, expires_at=excluded.expires_at, updated_at=excluded.updated_at
    WHERE openai_api_leases.expires_at<=?
      AND NOT EXISTS (SELECT 1 FROM openai_api_state WHERE account_id=? AND next_attempt_at>?)
      AND NOT EXISTS (SELECT 1 FROM openai_api_scopes WHERE scope=? AND retry_at>?)`)
    .bind(scope, owner, nowMs + OPENAI_LEASE_MS, new Date(nowMs).toISOString(),
      accountId, nowMs, scope, nowMs,
      nowMs, accountId, nowMs, scope, nowMs).run();
  return result.meta.changes > 0;
}

/** Releases only this attempt's own lease; a takeover by another owner survives. */
export async function releaseOpenAILease(db: D1Database, scope: string, owner: string): Promise<void> {
  await db.prepare('DELETE FROM openai_api_leases WHERE scope=? AND owner=?').bind(scope, owner).run();
}

/** The account's persisted next-attempt time in epoch ms, or null when it has none. */
export async function openaiNextAttempt(db: D1Database, accountId: string): Promise<number | null> {
  const row = await db.prepare('SELECT next_attempt_at FROM openai_api_state WHERE account_id=?')
    .bind(accountId).first<{ next_attempt_at: number }>();
  return row ? Number(row.next_attempt_at) : null;
}

/** The organization's persisted server-directed retry time, or null. */
export async function openaiScopeRetry(db: D1Database, scope: string): Promise<number | null> {
  const row = await db.prepare('SELECT retry_at FROM openai_api_scopes WHERE scope=?')
    .bind(scope).first<{ retry_at: number }>();
  return row ? Number(row.retry_at) : null;
}

/**
 * A credential or scope change (a new key, a corrected organization) retires the
 * old account's own backoff streak so a reconnect is not stuck behind it, but a
 * server-directed Retry-After already issued still gates the next attempt.
 */
export async function clearOpenAIState(db: D1Database, accountId: string, nowMs: number): Promise<void> {
  await db.prepare(`UPDATE openai_api_state SET failure_streak=0, last_outcome='reset',
      next_attempt_at=COALESCE(server_retry_at, ?), updated_at=?
    WHERE account_id=?`)
    .bind(nowMs, new Date(nowMs).toISOString(), accountId).run();
}

/**
 * A successful reading parks the account for the shared 10-minute poll cooldown
 * and lifts any organization gate for its scope (the upstream just accepted a
 * call, so the organization is callable again). Both writes are conditioned on
 * the guard; a superseded attempt persists nothing and returns null.
 */
export async function recordOpenAISuccess(db: D1Database, guard: OpenAIGuard): Promise<number | null> {
  const nextAttemptAt = guard.nowMs + OPENAI_COOLDOWN_MS;
  const state = db.prepare(`INSERT INTO openai_api_state (account_id,scope,next_attempt_at,server_retry_at,failure_streak,last_outcome,last_note,updated_at)
    SELECT ?,?,?,NULL,0,'ok',NULL,?
    WHERE ${GUARD}
    ON CONFLICT(account_id) DO UPDATE SET scope=excluded.scope, next_attempt_at=excluded.next_attempt_at,
      server_retry_at=NULL, failure_streak=0, last_outcome='ok', last_note=NULL, updated_at=excluded.updated_at`)
    .bind(guard.accountId, guard.scope, nextAttemptAt, new Date(guard.nowMs).toISOString(), ...guardBinds(guard));
  const statements: D1PreparedStatement[] = [state];
  if (isKnownOpenAIScope(guard.scope)) {
    statements.push(db.prepare(`UPDATE openai_api_scopes SET retry_at=0, updated_at=?
      WHERE scope=? AND retry_at>0 AND ${GUARD}`)
      .bind(new Date(guard.nowMs).toISOString(), guard.scope, ...guardBinds(guard)));
  }
  const [result] = await db.batch(statements);
  return result.meta.changes > 0 ? nextAttemptAt : null;
}

/**
 * Records a classified 429 and returns the persisted next-attempt time, or null
 * when this writer no longer owns the lease (its timing must not be adopted).
 * The delay is the larger of a jittered bounded exponential and the server's
 * `Retry-After`; a valid hint is honoured in full and is never truncated.
 *
 * Only the lease owner reaches the read and write, and both are guarded on that
 * same lease, so the streak read and its increment cannot be interleaved by a
 * competing writer. `server_retry_at` only ever moves later, so a hinted delay
 * already issued survives this and every later limit record.
 */
export async function recordOpenAILimit(db: D1Database, guard: OpenAIGuard, kind: OpenAILimitKind, retryAfter: number | null, random: () => number = Math.random): Promise<number | null> {
  // The guard (not the state row) is what proves this writer is still the
  // attempt; the streak defaults to 0 for a first 429 with no prior row.
  const prior = await db.prepare(`SELECT COALESCE((SELECT failure_streak FROM openai_api_state WHERE account_id=?),0) AS failure_streak
    WHERE ${GUARD}`)
    .bind(guard.accountId, ...guardBinds(guard)).first<{ failure_streak: number }>();
  if (!prior) return null;
  const streak = Number(prior.failure_streak) + 1;
  const hintAt = retryAfter === null ? null : guard.nowMs + Math.max(0, Math.round(retryAfter));
  // The account gate covers the larger of this pass's backoff and any valid
  // hint, and never moves earlier than a hint already persisted; a hinted delay
  // outlives the bounded exponential that follows it.
  const nextAttemptAt = Math.max(guard.nowMs + openaiBackoffMs(kind, streak, retryAfter, random), hintAt ?? 0);
  const note = kind === 'quota' ? 'quota or billing limit' : 'rate limited';
  const statements: D1PreparedStatement[] = [
    db.prepare(`INSERT INTO openai_api_state (account_id,scope,next_attempt_at,server_retry_at,failure_streak,last_outcome,last_note,updated_at)
      SELECT ?,?,?,?,?,?,?,?
      WHERE ${GUARD}
      ON CONFLICT(account_id) DO UPDATE SET scope=excluded.scope,
        server_retry_at=MAX(COALESCE(openai_api_state.server_retry_at,0),COALESCE(excluded.server_retry_at,0)),
        next_attempt_at=MAX(excluded.next_attempt_at,COALESCE(openai_api_state.server_retry_at,0),COALESCE(excluded.server_retry_at,0)),
        failure_streak=excluded.failure_streak, last_outcome=excluded.last_outcome,
        last_note=excluded.last_note, updated_at=excluded.updated_at`)
      .bind(guard.accountId, guard.scope, nextAttemptAt, hintAt, streak, kind, note,
        new Date(guard.nowMs).toISOString(), ...guardBinds(guard)),
  ];
  // Only a server-directed hint crosses accounts. A known organization records
  // it so a sibling account cannot call into a quota the server just refused;
  // our own exponential stays account-local, and an unknown org never writes a
  // shared row (its accounts keep their own hints and only serialize in flight).
  if (isKnownOpenAIScope(guard.scope) && hintAt !== null) {
    statements.push(db.prepare(`INSERT INTO openai_api_scopes (scope,retry_at,updated_at)
      SELECT ?,?,?
      WHERE ${GUARD}
      ON CONFLICT(scope) DO UPDATE SET retry_at=MAX(openai_api_scopes.retry_at,excluded.retry_at), updated_at=excluded.updated_at`)
      .bind(guard.scope, hintAt, new Date(guard.nowMs).toISOString(), ...guardBinds(guard)));
  }
  const results = await db.batch(statements);
  if (results[0].meta.changes === 0) return null;
  return nextAttemptAt;
}

/** Bounded jittered exponential fallback; `Retry-After` is a floor, not a cap. */
export function openaiBackoffMs(kind: OpenAILimitKind, streak: number, retryAfter: number | null, random: () => number = Math.random): number {
  const base = kind === 'quota' ? OPENAI_QUOTA_BASE_MS : OPENAI_THROTTLE_BASE_MS;
  const cap = kind === 'quota' ? OPENAI_QUOTA_CAP_MS : OPENAI_THROTTLE_CAP_MS;
  const scheduled = Math.min(cap, base * 2 ** Math.max(0, Math.min(streak - 1, 16)));
  // Jitter ±20%, still clamped to the cap so the bound is a real ceiling.
  const jittered = Math.min(cap, Math.round(scheduled * (0.8 + 0.4 * random())));
  // A valid hint is honoured in full, even beyond a day: it is the server's
  // instruction, not our own backoff, so we do not shorten it.
  const honored = retryAfter === null ? 0 : Math.max(0, retryAfter);
  return Math.max(jittered, honored);
}

/** `Retry-After` as milliseconds: positive seconds or a future HTTP-date, else null. */
export function retryAfterMs(headers: Headers, nowMs: number): number | null {
  const raw = headers.get('Retry-After')?.trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
  }
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return null;
  const delta = at - nowMs;
  return delta > 0 ? delta : null;
}

/**
 * The abort signal for a whole OpenAI attempt: one deadline that covers every
 * request *and* every body read on it, sized to finish before the lease can be
 * taken over. Callers pass it to each `fetch`, so a stalled body cannot outlive
 * the lease.
 */
export function openaiAttemptSignal(budgetMs = OPENAI_ATTEMPT_BUDGET_MS): AbortSignal {
  return AbortSignal.timeout(budgetMs);
}
