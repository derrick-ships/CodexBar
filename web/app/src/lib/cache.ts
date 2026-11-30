import type { DashboardResponse, Theme } from './types';

export const DASH_CACHE_KEY = 'usagebox:dash:v1';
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
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const data = parsed as { snapshots?: unknown; summary?: unknown };
  if (!Array.isArray(data.snapshots)) return null;
  if (!data.summary || typeof data.summary !== 'object' || Array.isArray(data.summary)) return null;
  return parsed as DashboardResponse;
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
