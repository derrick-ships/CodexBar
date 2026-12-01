import type { DashboardResponse, Theme } from './types';

export const DASH_CACHE_KEY = 'usagebox:dash:v2';
export const THEME_KEY = 'usagebox.theme';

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
