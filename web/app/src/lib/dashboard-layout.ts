import type { StorageLike } from './cache';
import { baseProviderId } from './providers';
import type { DashboardSummary, Snapshot } from './types';

export interface DashboardLayout {
  providers: string[];
  accounts: string[];
  hidden: string[];
  tags: Record<string, string[]>;
}

export interface ProviderGroup {
  id: string;
  accounts: Snapshot[];
}

const KEY = 'usagebox.dashboard-layout.v1';
const empty = (): DashboardLayout => ({ providers: [], accounts: [], hidden: [], tags: {} });

export function parseTags(value: string): string[] {
  const tags = new Map<string, string>();
  for (const part of value.split(',')) {
    const tag = part.trim().slice(0, 32);
    if (tag && !tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
    if (tags.size === 8) break;
  }
  return [...tags.values()];
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id))] : [];
}

export function readDashboardLayout(storage: StorageLike | null): DashboardLayout {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return empty();
    const tags = Object.fromEntries(Object.entries(saved.tags ?? {}).flatMap(([id, value]) =>
      Array.isArray(value) ? [[id, parseTags(stringList(value).join(','))]] : []));
    return {
      providers: stringList(saved.providers),
      accounts: stringList(saved.accounts),
      hidden: stringList(saved.hidden),
      tags,
    };
  } catch {
    return empty();
  }
}

export function writeDashboardLayout(storage: StorageLike | null, layout: DashboardLayout): boolean {
  if (!storage) return false;
  try {
    storage.setItem(KEY, JSON.stringify(layout));
    return true;
  } catch {
    return false;
  }
}

function inOrder<T>(items: T[], order: string[], key: (item: T) => string): T[] {
  const ranks = new Map(order.map((id, index) => [id, index]));
  return items.sort((a, b) => (ranks.get(key(a)) ?? order.length) - (ranks.get(key(b)) ?? order.length));
}

export function providerGroups(snapshots: readonly Snapshot[], layout: DashboardLayout, includeHidden = false): ProviderGroup[] {
  const hidden = new Set(layout.hidden);
  const groups = new Map<string, ProviderGroup>();
  for (const row of snapshots) {
    if (!includeHidden && hidden.has(row.provider_id)) continue;
    const id = baseProviderId(row.provider_id);
    const group = groups.get(id);
    if (group) group.accounts.push(row);
    else groups.set(id, { id, accounts: [row] });
  }
  for (const group of groups.values()) inOrder(group.accounts, layout.accounts, row => row.provider_id);
  return inOrder([...groups.values()], layout.providers, group => group.id);
}

export function moveItem(ids: string[], id: string, direction: -1 | 1): string[] {
  const index = ids.indexOf(id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= ids.length) return ids;
  const order = [...ids];
  [order[index], order[next]] = [order[next], order[index]];
  return order;
}

export function visibleSnapshots(snapshots: Snapshot[], layout: DashboardLayout): Snapshot[] {
  return snapshots.filter(row => !layout.hidden.includes(row.provider_id));
}

/**
 * The dashboard totals must describe the accounts actually on screen, so a
 * hidden balance never inflates the verified USD figure or the reporting count.
 * Untouched when nothing is hidden, which keeps the server's own totals.
 */
export function visibleSummary(summary: DashboardSummary, snapshots: Snapshot[], layout: DashboardLayout): DashboardSummary {
  const visible = visibleSnapshots(snapshots, layout);
  if (visible.length === snapshots.length) return summary;
  const reporting = visible.filter(row => row.status === 'ok');
  /* Match the server: only a real, finite USD balance counts. Legacy rows can
     carry a nullish or malformed reading, which must not reach the total. */
  const verified = reporting.filter((row): row is Snapshot & { remaining_usd: number } =>
    row.measurement_kind === 'balance' && row.currency === 'USD' &&
    typeof row.remaining_usd === 'number' && Number.isFinite(row.remaining_usd));
  return {
    ...summary,
    active_providers: reporting.length,
    verified_usd_accounts: verified.length,
    total_remaining_usd: verified.reduce((total, row) => total + row.remaining_usd, 0),
  };
}
