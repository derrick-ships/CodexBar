import { ACCOUNT_EMAILS_KEY } from './account-emails';
import type { DashboardResponse, Theme } from './types';

export const DASH_CACHE_KEY = 'usagebox:dash:v2';
export const THEME_KEY = 'usagebox.theme';
/** The signed-in app user the browser's account-scoped data belongs to. */
export const IDENTITY_KEY = 'usagebox.identity.v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Safe localStorage access: iOS private mode can throw on every call. */
export function browserStorage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The dashboard rendered on frame 0. Returns null for anything that is not a
 * well-formed dashboard payload so a corrupt cache can never break boot.
 */
export function readDashboardCache(storage: StorageLike | null): DashboardResponse | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(DASH_CACHE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return validDashboard(parsed) ? parsed : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function validDashboard(value: unknown): value is DashboardResponse {
  if (!record(value) || !Array.isArray(value.snapshots) || !record(value.summary)) return false;
  if (value.user !== undefined && (typeof value.user !== 'string' || !value.user || value.user.length > 128)) return false;
  const summary = value.summary;
  if (!number(summary.total_remaining_usd) || !Number.isInteger(summary.active_providers)) return false;
  if (summary.verified_usd_accounts !== undefined && !Number.isInteger(summary.verified_usd_accounts)) return false;
  if (![summary.last_mac_sync_at, summary.last_cloud_refresh_at].every(v => v === null || date(v))) return false;
  return value.snapshots.every(row =>
    record(row) && typeof row.provider_id === 'string' && row.provider_id.length > 0 &&
    typeof row.display_name === 'string' && (row.source === 'mac' || row.source === 'cloud') &&
    (row.status === 'ok' || row.status === 'stale' || row.status === 'error') &&
    date(row.updated_at) && [row.primary_label, row.details_json].every(v => v === null || typeof v === 'string') &&
    [row.remaining_usd, row.limit_usd, row.remaining_percent].every(v => v === null || number(v)) &&
    (row.reset_at === null || date(row.reset_at)) &&
    [row.last_success_at, row.last_attempt_at].every(v => v == null || date(v)) &&
    (row.currency == null || typeof row.currency === 'string')
  );
}

export function writeDashboardCache(storage: StorageLike | null, data: DashboardResponse): void {
  try {
    storage?.setItem(DASH_CACHE_KEY, JSON.stringify(data));
  } catch {
    /* quota or private mode: caching is best effort */
  }
}

export function clearDashboardCache(storage: StorageLike | null): void {
  try {
    storage?.removeItem(DASH_CACHE_KEY);
    storage?.removeItem('usagebox:dash:v1');
  } catch {
    /* ignore */
  }
}

export function readTheme(storage: StorageLike | null): Theme | null {
  try {
    const stored = storage?.getItem(THEME_KEY);
    return stored === 'dark' || stored === 'light' ? stored : null;
  } catch {
    return null;
  }
}

export function writeTheme(storage: StorageLike | null, theme: Theme): void {
  try {
    storage?.setItem(THEME_KEY, theme);
  } catch {
    /* ignore */
  }
}

/**
 * The signed-in app user whose browser-local data is in play. It comes from
 * the dashboard payload's own `user`, never from GitHub identity elsewhere,
 * so account-scoped data is only ever shown to the same app user that saved
 * it. An absent or malformed value reads as "unknown", which shows nothing.
 */
export function readIdentity(storage: StorageLike | null): string | null {
  try {
    const stored = storage?.getItem(IDENTITY_KEY);
    return typeof stored === 'string' && stored.length > 0 && stored.length <= 128 ? stored : null;
  } catch {
    return null;
  }
}

export function writeIdentity(storage: StorageLike | null, identity: string | null): void {
  try {
    if (identity) storage?.setItem(IDENTITY_KEY, identity);
    else storage?.removeItem(IDENTITY_KEY);
  } catch {
    /* ignore */
  }
}

/** Maximum age for cached readings to keep live styling while background revalidation finishes. */
export const CACHE_REVALIDATE_FRESH_MS = 15 * 60_000;

/**
 * True when cached dashboard readings were synced recently enough that an
 * in-flight background refresh should show "Updating..." rather than
 * flashing every reading as unconfirmed or "Last known".
 */
export function isFreshCachedDashboard(
  data: DashboardResponse | null,
  now = Date.now(),
  maxAgeMs = CACHE_REVALIDATE_FRESH_MS,
): boolean {
  if (!data) return false;
  let latestMs = Number.NEGATIVE_INFINITY;
  const consider = (iso: string | null | undefined): void => {
    if (!iso) return;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
  };
  consider(data.summary.last_mac_sync_at);
  consider(data.summary.last_cloud_refresh_at);
  for (const row of data.snapshots) consider(row.updated_at);
  return latestMs !== Number.NEGATIVE_INFINITY && latestMs <= now + 60_000 && now - latestMs <= maxAgeMs;
}

/** Sign-out clears every browser-local record tied to the signed-in user. */
export function clearAccountScopedData(storage: StorageLike | null): void {
  try {
    storage?.removeItem(IDENTITY_KEY);
    storage?.removeItem(ACCOUNT_EMAILS_KEY);
  } catch {
    /* ignore */
  }
}
