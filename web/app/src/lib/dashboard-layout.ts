import type { StorageLike } from './cache';
import { baseProviderId } from './providers';
import { brandId, modelKey } from './snapshot-usage';
import type { DashboardSummary, Snapshot } from './types';

export type CategoryId = 'plans' | 'ai-apis' | 'search-data' | 'media' | 'custom';

export const VALID_CATEGORIES: readonly CategoryId[] = ['plans', 'ai-apis', 'search-data', 'media', 'custom'];

export const BUILTIN_VIEW_IDS: ReadonlySet<string> = new Set([
  'available',
  'plans',
  'ai-apis',
  'search-data',
  'media',
  'custom',
  'all',
]);

export interface SavedView {
  id: string;
  name: string;
  categories: CategoryId[];
  tags: string[];
  brands: string[];
  autoHideExhausted: boolean;
}

export interface DashboardLayout {
  providers: string[];
  accounts: string[];
  hidden: string[];
  tags: Record<string, string[]>;
  hiddenBrands?: string[];
  hiddenCategories?: CategoryId[];
  hiddenModels?: string[];
  notes?: Record<string, string>;
  views?: SavedView[];
  activeViewId?: string;
  autoHideExhausted?: boolean;
  filterCategories?: CategoryId[];
  filterTag?: string | null;
}

export interface ProviderGroup {
  id: string;
  accounts: Snapshot[];
}

const KEY = 'usagebox.dashboard-layout.v1';
const empty = (): DashboardLayout => ({ providers: [], accounts: [], hidden: [], tags: {} });

export function isCategoryId(value: unknown): value is CategoryId {
  return typeof value === 'string' && (VALID_CATEGORIES as readonly string[]).includes(value);
}

export function parseTags(value: string): string[] {
  const tags = new Map<string, string>();
  for (const part of value.split(',')) {
    const tag = part.trim().slice(0, 32);
    if (tag && !tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
    if (tags.size === 8) break;
  }
  return [...tags.values()];
}

export function parseNote(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 280);
}

export function parseViewName(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 40);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id))] : [];
}

function normalizedList(value: unknown, normalize: (item: string) => string): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const norm = normalize(item);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function sanitizeCategories(value: unknown): CategoryId[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isCategoryId))];
}

function sanitizeNotes(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries: Array<[string, string]> = [];
  for (const [id, raw] of Object.entries(value)) {
    if (!id || id.length > 128 || typeof raw !== 'string') continue;
    const note = parseNote(raw);
    if (note) entries.push([id, note]);
  }
  return Object.fromEntries(entries);
}

function sanitizeViews(value: unknown): SavedView[] {
  if (!Array.isArray(value)) return [];
  const seenIds = new Set<string>();
  const views: SavedView[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim().slice(0, 64) : '';
    const name = typeof rec.name === 'string' ? parseViewName(rec.name) : '';
    if (!id || !name || BUILTIN_VIEW_IDS.has(id) || seenIds.has(id)) continue;
    seenIds.add(id);
    views.push({
      id,
      name,
      categories: sanitizeCategories(rec.categories),
      tags: parseTags(stringList(rec.tags).join(',')),
      brands: normalizedList(rec.brands, brandId),
      autoHideExhausted: typeof rec.autoHideExhausted === 'boolean' ? rec.autoHideExhausted : true,
    });
    if (views.length === 20) break;
  }
  return views;
}

export function readDashboardLayout(storage: StorageLike | null): DashboardLayout {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return empty();
    const rec = saved as Record<string, unknown>;
    const tags = Object.fromEntries(
      Object.entries(rec.tags && typeof rec.tags === 'object' && !Array.isArray(rec.tags) ? rec.tags : {}).flatMap(
        ([id, value]) => (Array.isArray(value) ? [[id, parseTags(stringList(value).join(','))]] : []),
      ),
    );
    const out: DashboardLayout = {
      providers: stringList(rec.providers),
      accounts: stringList(rec.accounts),
      hidden: stringList(rec.hidden),
      tags,
    };
    const hiddenBrands = normalizedList(rec.hiddenBrands, brandId);
    if (hiddenBrands.length) out.hiddenBrands = hiddenBrands;
    const hiddenCategories = sanitizeCategories(rec.hiddenCategories);
    if (hiddenCategories.length) out.hiddenCategories = hiddenCategories;
    const hiddenModels = normalizedList(rec.hiddenModels, modelKey);
    if (hiddenModels.length) out.hiddenModels = hiddenModels;
    const notes = sanitizeNotes(rec.notes);
    if (Object.keys(notes).length) out.notes = notes;
    const views = sanitizeViews(rec.views);
    if (views.length) out.views = views;
    if (typeof rec.activeViewId === 'string' && rec.activeViewId.trim()) {
      out.activeViewId = rec.activeViewId.trim().slice(0, 64);
    }
    if (typeof rec.autoHideExhausted === 'boolean') {
      out.autoHideExhausted = rec.autoHideExhausted;
    }
    const filterCategories = sanitizeCategories(rec.filterCategories);
    if (filterCategories.length) out.filterCategories = filterCategories;
    if (typeof rec.filterTag === 'string' && rec.filterTag.trim()) {
      out.filterTag = rec.filterTag.trim().slice(0, 32);
    }
    return out;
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

export function visibleSnapshots(snapshots: readonly Snapshot[], layout: DashboardLayout): Snapshot[] {
  return snapshots.filter(row => !layout.hidden.includes(row.provider_id));
}

/**
 * The dashboard totals must describe the accounts actually on screen, so a
 * hidden balance never inflates the verified USD figure or the reporting count.
 * Untouched when nothing is hidden, which keeps the server's own totals.
 */
export function visibleSummary(
  summary: DashboardSummary,
  snapshots: readonly Snapshot[],
  layout: DashboardLayout,
  visibleOverride?: readonly Snapshot[],
): DashboardSummary {
  const visible = visibleOverride ?? visibleSnapshots(snapshots, layout);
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
