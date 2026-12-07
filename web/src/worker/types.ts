export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  ALLOWED_GITHUB_LOGIN?: string;
  VAULT_MASTER_KEY: string;
}

export type VaultEntryKind = 'api_key' | 'openai_budget' | 'custom_endpoint';
export const measurementKinds = ['balance','budget_headroom','configured','credits','quota','unknown'] as const;
export type MeasurementKind = typeof measurementKinds[number];

export type Snapshot = {
  provider_id:string;
  display_name:string;
  source:'mac'|'cloud';
  status:'ok'|'error'|'stale';
  primary_label?:string|null;
  remaining_usd?:number|null;
  limit_usd?:number|null;
  remaining_percent?:number|null;
  reset_at?:string|null;
  details_json?:string|null;
  updated_at:string;
  last_attempt_at?:string|null;
  last_success_at?:string|null;
  measurement_kind?:MeasurementKind|null;
  currency?:string|null;
};

// Use one SQL statement for many rows without one bind parameter per column.
const columns = ['provider_id','display_name','source','status','primary_label','remaining_usd','limit_usd',
  'remaining_percent','reset_at','details_json','updated_at','last_success_at','last_attempt_at','measurement_kind','currency'];
const heldOnFailure = ['primary_label','remaining_usd','limit_usd','remaining_percent','reset_at','currency','measurement_kind'];
const keepLastReading = heldOnFailure.map(col =>
  `${col}=CASE WHEN excluded.status='error' AND snapshots.last_success_at IS NOT NULL THEN snapshots.${col} ELSE excluded.${col} END`);
export const MAC_FRESH_MS = 15 * 60_000;
const SNAPSHOT_WRITE = `
  INSERT INTO snapshots (${columns.join(',')})
  SELECT ${columns.map(col => `json_extract(value,'$.${col}')`).join(',')}
  FROM json_each(?)
  WHERE (json_extract(value,'$.source')<>'cloud' OR EXISTS (
    SELECT 1 FROM vault_entries WHERE provider_id=json_extract(value,'$.provider_id')
  )) AND (json_extract(value,'$.source')<>'mac' OR json_extract(value,'$.status')<>'error' OR EXISTS (
    SELECT 1 FROM snapshots prior WHERE prior.provider_id=json_extract(value,'$.provider_id') AND prior.source='mac'
  ))
  ON CONFLICT(provider_id) DO UPDATE SET
    display_name=excluded.display_name, source=excluded.source, status=excluded.status,
    details_json=excluded.details_json, updated_at=excluded.updated_at, last_attempt_at=excluded.last_attempt_at,
    last_success_at=coalesce(excluded.last_success_at,snapshots.last_success_at),
    ${keepLastReading.join(',')}
  WHERE excluded.updated_at>=snapshots.updated_at AND NOT (
    excluded.source='cloud' AND excluded.status='error' AND snapshots.source='mac'
    AND snapshots.status='ok' AND julianday(snapshots.updated_at)>=julianday(excluded.updated_at)-${MAC_FRESH_MS}/86400000.0
  )`;

export function prepareSnapshots(db:D1Database, snapshots:Snapshot[], guard?:{sql:string;binds:unknown[]}) {
  const rows = snapshots.map(s => {
    const details = s.details_json ? JSON.parse(s.details_json) : null;
    const kind = s.measurement_kind ?? details?.measurement_kind ?? 'unknown';
    const currency = s.currency ?? details?.currency ??
      ((kind === 'balance' || kind === 'budget_headroom') && s.remaining_usd != null ? 'USD' : null);
    return {...s, currency, measurement_kind:kind, last_attempt_at:s.last_attempt_at ?? s.updated_at,
      last_success_at:s.status === 'error' ? null : s.last_success_at ?? s.updated_at};
  });
  // An OpenAI writing attempt passes its lease/credential guard: the guard clause
  // is ANDed onto both the insert (so a deleted or rotated credential cannot have
  // its row recreated) and the update (so a stale response cannot overwrite a
  // newer reading). Its binds are appended after the JSON row bind.
  const sql = guard
    ? SNAPSHOT_WRITE.replace(') AND (json_extract(value', `) AND (${guard.sql}) AND (json_extract(value`)
        .replace('WHERE excluded.updated_at>=snapshots.updated_at', `WHERE (${guard.sql}) AND excluded.updated_at>=snapshots.updated_at`)
    : SNAPSHOT_WRITE;
  const binds: unknown[] = guard ? [JSON.stringify(rows), ...guard.binds, ...guard.binds] : [JSON.stringify(rows)];
  return db.prepare(sql).bind(...binds);
}

export function saveSnapshot(db:D1Database, snapshot:Snapshot, guard?:{sql:string;binds:unknown[]}) {
  return prepareSnapshots(db,[snapshot],guard).run();
}
