export interface Env { DB: D1Database; ASSETS: Fetcher; GITHUB_CLIENT_ID: string; GITHUB_CLIENT_SECRET: string; ALLOWED_GITHUB_LOGIN?: string; VAULT_MASTER_KEY: string }
// Persisted credential kind. OAuth entries are stored as `api_key` with an
// `{oauth:true,...}` config because 0001_init.sql CHECKs the kind column —
// widening that enum would need a D1 migration for no storage benefit.
export type VaultEntryKind = 'api_key' | 'openai_budget' | 'custom_endpoint';
export type Snapshot = {provider_id:string; display_name:string; source:'mac'|'cloud'; status:'ok'|'error'|'stale'; primary_label?:string|null; remaining_usd?:number|null; limit_usd?:number|null; remaining_percent?:number|null; reset_at?:string|null; details_json?:string|null; updated_at:string};
// A `cloud` snapshot is only ever written while its vault entry still exists: the
// INSERT ... SELECT yields no row when the entry was deleted mid-refresh, and the
// upsert UPDATE is skipped for the same reason, so a deleted provider cannot
// resurrect a zombie cloud snapshot. `mac` snapshots are unaffected.
const SNAPSHOT_WRITE = `INSERT INTO snapshots (provider_id,display_name,source,status,primary_label,remaining_usd,limit_usd,remaining_percent,reset_at,details_json,updated_at) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ? <> 'cloud' OR EXISTS (SELECT 1 FROM vault_entries WHERE provider_id = ?) ON CONFLICT(provider_id) DO UPDATE SET display_name=excluded.display_name,source=excluded.source,status=excluded.status,primary_label=excluded.primary_label,remaining_usd=excluded.remaining_usd,limit_usd=excluded.limit_usd,remaining_percent=excluded.remaining_percent,reset_at=excluded.reset_at,details_json=excluded.details_json,updated_at=excluded.updated_at WHERE excluded.updated_at >= snapshots.updated_at AND (? <> 'cloud' OR EXISTS (SELECT 1 FROM vault_entries WHERE provider_id = ?)) AND NOT (excluded.source = 'cloud' AND excluded.status = 'error' AND snapshots.source = 'mac' AND snapshots.status = 'ok' AND snapshots.updated_at >= ?)`;
// A cloud refresh that fails must not clobber a healthy Mac-synced snapshot from the
// last 24h: the Mac reaches the provider from a residential IP that the Worker cannot,
// so its reading is the better one until it goes stale.
export const MAC_FRESH_MS = 86_400_000;
export async function saveSnapshot(db:D1Database, s:Snapshot) { const macFloor = new Date(Date.parse(s.updated_at) - MAC_FRESH_MS).toISOString(); await db.prepare(SNAPSHOT_WRITE).bind(s.provider_id,s.display_name,s.source,s.status,s.primary_label ?? null,s.remaining_usd ?? null,s.limit_usd ?? null,s.remaining_percent ?? null,s.reset_at ?? null,s.details_json ?? null,s.updated_at,s.source,s.provider_id,s.source,s.provider_id,macFloor).run(); }
