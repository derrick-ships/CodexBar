import { baseProviderId } from './providers';
import type { Snapshot } from './types';

export interface QuotaWindow {
  id: string | null;
  label: string;
  remaining_percent: number | null;
  reset_at: string | null;
  disabled: boolean;
}

export interface QuotaPool {
  name: string;
  accent: string | null;
  windows: QuotaWindow[];
}

export function parsedDetails(snapshot: Snapshot): Record<string, unknown> | null {
  if (!snapshot.details_json) return null;
  try {
    const parsed: unknown = JSON.parse(snapshot.details_json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function detailString(details: Record<string, unknown> | null, key: string): string | null {
  const value = details?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function prettifyKey(key: string): string {
  const spaced = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function clampPercent(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

export function remainingPercent(snapshot: Snapshot): number | null {
  const explicit = clampPercent(snapshot.remaining_percent);
  if (explicit !== null) return explicit;
  if (snapshot.remaining_usd !== null && snapshot.limit_usd !== null && snapshot.limit_usd > 0) {
    return clampPercent((100 * snapshot.remaining_usd) / snapshot.limit_usd);
  }
  return null;
}

/**
 * Provenance for a manually reported plan: no request was made, so nothing on
 * the card may present the figure as a fresh measurement. `reported_at` is the
 * user's own edit time when the worker kept it; legacy rows may carry none.
 */
export function manualProvenance(snapshot: Snapshot): { reportedAt: string | null } | null {
  const details = parsedDetails(snapshot);
  if (details?.manual !== true && details?.source !== 'manual') return null;
  const reportedAt = detailString(details, 'reported_at');
  return { reportedAt: reportedAt && Number.isFinite(Date.parse(reportedAt)) ? reportedAt : null };
}

const POOL_WINDOW_META: Record<string, { order: number; label: string }> = {
  '5h': { order: 0, label: '5-hour' },
  session: { order: 0, label: '5-hour' },
  weekly: { order: 1, label: 'Weekly' },
  monthly: { order: 2, label: 'Monthly' },
};

/** Parse structured window entries like Open Design's `five_hour` / `weekly`. */
function parseStructuredWindow(id: string, label: string, raw: unknown): QuotaWindow | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const disabled = rec.disabled === true;
  const rawPct =
    typeof rec.remaining_percent === 'number' && Number.isFinite(rec.remaining_percent)
      ? rec.remaining_percent
      : typeof rec.percent === 'number' && Number.isFinite(rec.percent)
        ? rec.percent
        : typeof rec.used_percent === 'number' && Number.isFinite(rec.used_percent)
          ? 100 - rec.used_percent
          : null;
  const remaining = disabled ? null : clampPercent(rawPct);
  if (!disabled && remaining === null) return null;
  const resetCandidate =
    typeof rec.reset_at === 'string'
      ? rec.reset_at
      : typeof rec.resets_at === 'string'
        ? rec.resets_at
        : '';
  const rawReset = resetCandidate.trim();
  const resetMs = rawReset ? Date.parse(rawReset) : NaN;
  const reset_at = Number.isFinite(resetMs) && resetMs > 0 ? rawReset : null;
  return { id, label, remaining_percent: remaining, reset_at, disabled };
}

/**
 * Grouped quota pools (for example Antigravity's Gemini vs Claude/GPT limits
 * or Open Design's 5-hour + Weekly windows) parsed from `details_json`. Only
 * activates when multiple pools or windows are reported so single-window
 * plans keep the compact single bar.
 */
export function quotaPools(snapshot: Snapshot): QuotaPool[] {
  if (snapshot.measurement_kind !== 'quota' && (snapshot.remaining_usd !== null || snapshot.limit_usd !== null)) {
    return [];
  }
  const details = parsedDetails(snapshot);
  const rawGroups = details?.groups;
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) {
    const structured: QuotaWindow[] = [];
    for (const [key, id, label] of [
      ['five_hour', '5h', '5-hour'],
      ['weekly', 'weekly', 'Weekly'],
      ['monthly', 'monthly', 'Monthly'],
    ] as const) {
      const win = parseStructuredWindow(id, label, details?.[key]);
      if (win) structured.push(win);
    }
    return structured.length >= 2 ? [{ name: '', accent: null, windows: structured }] : [];
  }

  const grouped = new Map<string, Array<QuotaWindow & { order: number }>>();
  for (const item of rawGroups) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const groupName = typeof rec.group === 'string' ? rec.group.trim() : '';
    if (!groupName) continue;
    const disabled = rec.disabled === true;
    const remaining = disabled
      ? null
      : clampPercent(typeof rec.remaining_percent === 'number' && Number.isFinite(rec.remaining_percent) ? rec.remaining_percent : null);
    if (!disabled && remaining === null) continue;
    const rawReset = typeof rec.reset_at === 'string' ? rec.reset_at.trim() : '';
    const resetMs = rawReset ? Date.parse(rawReset) : NaN;
    const reset_at = Number.isFinite(resetMs) && resetMs > 0 ? rawReset : null;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : null;
    const rawWindow = typeof rec.window === 'string' ? rec.window.trim() : '';
    const meta = POOL_WINDOW_META[rawWindow.toLowerCase()];
    const list = grouped.get(groupName) ?? [];
    list.push({
      id,
      label: meta?.label ?? prettifyKey(rawWindow || 'Quota'),
      remaining_percent: remaining,
      reset_at,
      disabled,
      order: meta?.order ?? 3,
    });
    if (!grouped.has(groupName)) grouped.set(groupName, list);
  }

  const pools: QuotaPool[] = [];
  let totalWindows = 0;
  for (const [name, list] of grouped) {
    const windows = [...list]
      .sort((a, b) => a.order - b.order)
      .map(({ order: _order, ...win }) => win);
    totalWindows += windows.length;
    const accent =
      windows.some((win) => win.id?.startsWith('gemini-')) || /gemini|google/i.test(name)
        ? '#4285F4'
        : windows.some((win) => win.id?.startsWith('3p-')) || /claude|anthropic/i.test(name)
          ? '#D97757'
          : null;
    pools.push({ name, accent, windows });
  }
  return pools.length >= 2 || totalWindows >= 2 ? pools : [];
}

/** Normalized key for comparing model / quota pool names across accounts. */
export function modelKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Normalized brand id (`openai:work` -> `openai`). */
export function brandId(providerId: string): string {
  return baseProviderId(providerId).trim().toLowerCase();
}

/**
 * Distinct model or quota-pool labels carried by a snapshot (multi-pool groups
 * such as Antigravity's `Gemini Models` / `Claude and GPT models`, plus
 * optional `details_json.model` or `details_json.models`).
 */
export function snapshotModels(snapshot: Snapshot): Array<{ key: string; label: string }> {
  const seen = new Map<string, string>();
  const add = (raw: string): void => {
    const label = raw.trim().replace(/\s+/g, ' ');
    const key = modelKey(label);
    if (key && !seen.has(key)) seen.set(key, label);
  };
  for (const pool of quotaPools(snapshot)) add(pool.name);
  const details = parsedDetails(snapshot);
  const single = detailString(details, 'model');
  if (single) add(single);
  if (Array.isArray(details?.models)) {
    for (const item of details.models) {
      if (typeof item === 'string' && item.trim()) add(item);
    }
  }
  return [...seen.entries()].map(([key, label]) => ({ key, label }));
}

/** Earliest future reset timestamp among a pool's exhausted or disabled windows. */
export function poolResetAt(pool: QuotaPool, now = Date.now()): string | null {
  let earliestMs = Number.POSITIVE_INFINITY;
  let earliestIso: string | null = null;
  for (const win of pool.windows) {
    const exhaustedWindow = win.disabled || (win.remaining_percent !== null && win.remaining_percent <= 0);
    if (!exhaustedWindow || !win.reset_at) continue;
    const ms = Date.parse(win.reset_at);
    if (Number.isFinite(ms) && ms > now && ms < earliestMs) {
      earliestMs = ms;
      earliestIso = win.reset_at;
    }
  }
  return earliestIso;
}

/**
 * True when a quota pool is currently out of usable quota and its blocking
 * reset timestamp has not yet elapsed. Once `reset_at <= now`, this returns
 * false so the pool automatically reappears until fresh usage confirms otherwise.
 */
export function isPoolExhausted(pool: QuotaPool, now = Date.now()): boolean {
  const measured = pool.windows.filter(
    (win) => !win.disabled && win.remaining_percent !== null && Number.isFinite(win.remaining_percent),
  );
  if (measured.length > 0) {
    return measured.some((win) => {
      if (win.remaining_percent! > 0) return false;
      const resetMs = win.reset_at ? Date.parse(win.reset_at) : NaN;
      return !Number.isFinite(resetMs) || resetMs > now;
    });
  }
  return pool.windows.some((win) => {
    if (!win.disabled) return false;
    const resetMs = win.reset_at ? Date.parse(win.reset_at) : NaN;
    return !Number.isFinite(resetMs) || resetMs > now;
  });
}

/**
 * True when an entire account has verified, un-reset zero usage across its
 * visible pools or scalar reading. Error, stale, and unconfirmed snapshots are
 * never misclassified as exhausted.
 */
export function isSnapshotExhausted(
  snapshot: Snapshot,
  now = Date.now(),
  hiddenModels?: ReadonlySet<string>,
): boolean {
  if (snapshot.status !== 'ok' || snapshot.last_success_at === null) return false;
  const pools = quotaPools(snapshot);
  if (pools.length > 0) {
    const candidatePools = hiddenModels
      ? pools.filter((pool) => !hiddenModels.has(modelKey(pool.name)))
      : pools;
    if (candidatePools.length === 0) return false;
    return candidatePools.every((pool) => isPoolExhausted(pool, now));
  }
  const resetMs = snapshot.reset_at ? Date.parse(snapshot.reset_at) : NaN;
  if (Number.isFinite(resetMs) && resetMs <= now) return false;
  if (snapshot.remaining_usd !== null && Number.isFinite(snapshot.remaining_usd)) {
    return snapshot.remaining_usd <= 0;
  }
  const details = parsedDetails(snapshot);
  if (
    snapshot.measurement_kind === 'credits' &&
    typeof details?.remaining_credits === 'number' &&
    Number.isFinite(details.remaining_credits)
  ) {
    return details.remaining_credits <= 0;
  }
  if (snapshot.remaining_percent !== null && Number.isFinite(snapshot.remaining_percent)) {
    return snapshot.remaining_percent <= 0;
  }
  return false;
}
