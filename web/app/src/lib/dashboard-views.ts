import {
  BUILTIN_VIEW_IDS,
  parseNote,
  parseTags,
  parseViewName,
  providerGroups,
  type CategoryId,
  type DashboardLayout,
  type ProviderGroup,
  type SavedView,
} from './dashboard-layout';
import { brandFor, providerKey, type ProviderKey } from './providers';
import {
  brandId,
  isPoolExhausted,
  isSnapshotExhausted,
  modelKey,
  poolResetAt,
  quotaPools,
  snapshotModels,
  type QuotaPool,
} from './snapshot-usage';
import type { Snapshot } from './types';

export interface CategoryMeta {
  id: CategoryId;
  label: string;
}

export const CATEGORIES: readonly CategoryMeta[] = [
  { id: 'plans', label: 'AI Plans' },
  { id: 'ai-apis', label: 'AI APIs' },
  { id: 'search-data', label: 'Search & Data' },
  { id: 'media', label: 'Media & Voice' },
  { id: 'custom', label: 'Custom' },
];

const CATEGORY_LABELS: Record<CategoryId, string> = {
  plans: 'AI Plans',
  'ai-apis': 'AI APIs',
  'search-data': 'Search & Data',
  media: 'Media & Voice',
  custom: 'Custom',
};

const PROVIDER_CATEGORIES: Record<ProviderKey, CategoryId> = {
  codex: 'plans',
  claude: 'plans',
  grok: 'plans',
  antigravity: 'plans',
  gemini: 'plans',
  cursor: 'plans',
  raycast: 'plans',
  openai: 'ai-apis',
  claudeplatform: 'ai-apis',
  openrouter: 'ai-apis',
  deepseek: 'ai-apis',
  refuseless: 'ai-apis',
  typesafe: 'ai-apis',
  scaledown: 'ai-apis',
  commandcode: 'ai-apis',
  opencode: 'ai-apis',
  opendesign: 'plans',
  tavily: 'search-data',
  exa: 'search-data',
  serper: 'search-data',
  apify: 'search-data',
  scrapecreators: 'search-data',
  brightdata: 'search-data',
  elevenlabs: 'media',
  fishaudio: 'media',
  kieai: 'media',
  higgsfield: 'media',
  higgsfieldplan: 'media',
  custom: 'custom',
};

export interface BuiltinView extends SavedView {
  builtin: true;
}

export const BUILTIN_VIEWS: readonly BuiltinView[] = [
  { id: 'available', name: 'Available', categories: [], tags: [], brands: [], autoHideExhausted: true, builtin: true },
  { id: 'plans', name: 'AI Plans', categories: ['plans'], tags: [], brands: [], autoHideExhausted: true, builtin: true },
  { id: 'ai-apis', name: 'AI APIs', categories: ['ai-apis'], tags: [], brands: [], autoHideExhausted: true, builtin: true },
  { id: 'search-data', name: 'Search & Data', categories: ['search-data'], tags: [], brands: [], autoHideExhausted: true, builtin: true },
  { id: 'media', name: 'Media & Voice', categories: ['media'], tags: [], brands: [], autoHideExhausted: true, builtin: true },
  { id: 'custom', name: 'Custom', categories: ['custom'], tags: [], brands: [], autoHideExhausted: true, builtin: true },
  { id: 'all', name: 'All', categories: [], tags: [], brands: [], autoHideExhausted: false, builtin: true },
];

export function categoryForProvider(providerId: string): CategoryId {
  return PROVIDER_CATEGORIES[providerKey(providerId)];
}

export function categoryLabel(category: CategoryId): string {
  return CATEGORY_LABELS[category];
}

/** Case and spacing folded tag identity, e.g. " Client A " -> "client a". */
export function tagKey(tag: string): string {
  return tag.trim().toLowerCase();
}

/** Tags actually in use across all accounts, de-duplicated case-insensitively and sorted. */
export function usedTags(layout: DashboardLayout): string[] {
  const seen = new Map<string, string>();
  for (const tags of Object.values(layout.tags)) {
    for (const tag of tags) {
      const key = tagKey(tag);
      if (key && !seen.has(key)) seen.set(key, tag.trim());
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function isAutoHideEnabled(layout: DashboardLayout): boolean {
  return layout.autoHideExhausted !== false;
}

export interface HiddenPoolSummary {
  key: string;
  name: string;
  reason: 'manual' | 'exhausted';
  resetAt: string | null;
}

export interface SnapshotPoolsResult {
  visible: QuotaPool[];
  hidden: HiddenPoolSummary[];
  hiddenManual: QuotaPool[];
  hiddenExhausted: QuotaPool[];
}

/**
 * Filter a snapshot's multi-group quota pools by manual hiddenModels and
 * automatic exhaustion hiding. Once a pool's reset_at elapses or quota returns,
 * `isPoolExhausted` drops to false so the pool automatically reappears.
 */
export function visiblePoolsForSnapshot(
  snapshot: Snapshot,
  layout: DashboardLayout,
  now = Date.now(),
  autoHide = isAutoHideEnabled(layout),
): SnapshotPoolsResult {
  const pools = quotaPools(snapshot);
  if (pools.length === 0) {
    return { visible: [], hidden: [], hiddenManual: [], hiddenExhausted: [] };
  }
  const hiddenModels = new Set((layout.hiddenModels ?? []).map(modelKey));
  const hideExhaustedPools = autoHide && snapshot.status === 'ok' && snapshot.last_success_at !== null;
  const visible: QuotaPool[] = [];
  const hidden: HiddenPoolSummary[] = [];
  const hiddenManual: QuotaPool[] = [];
  const hiddenExhausted: QuotaPool[] = [];

  for (const pool of pools) {
    const key = modelKey(pool.name);
    if (key && hiddenModels.has(key)) {
      hiddenManual.push(pool);
      hidden.push({ key, name: pool.name, reason: 'manual', resetAt: poolResetAt(pool, now) });
      continue;
    }
    if (hideExhaustedPools && isPoolExhausted(pool, now)) {
      hiddenExhausted.push(pool);
      hidden.push({ key, name: pool.name, reason: 'exhausted', resetAt: poolResetAt(pool, now) });
      continue;
    }
    visible.push(pool);
  }
  return { visible, hidden, hiddenManual, hiddenExhausted };
}

export interface AvailableCategoryItem {
  id: CategoryId;
  label: string;
  count: number;
  hidden: boolean;
  filtered: boolean;
}

export interface AvailableBrandItem {
  id: string;
  name: string;
  count: number;
  hidden: boolean;
}

export interface AvailableModelItem {
  key: string;
  label: string;
  hidden: boolean;
}

export interface ResolvedDashboardView {
  activeViewId: string;
  activeViewName: string;
  autoHideExhausted: boolean;
  filterCategories: CategoryId[];
  filterTag: string | null;
  visible: Snapshot[];
  groups: ProviderGroup[];
  manualHidden: Snapshot[];
  exhaustedHidden: Snapshot[];
  exhaustedPoolsHiddenCount: number;
  manualHiddenCount: number;
  availableCategories: AvailableCategoryItem[];
  availableBrands: AvailableBrandItem[];
  availableModels: AvailableModelItem[];
  allViewChips: Array<{ id: string; name: string; builtin: boolean; count?: number }>;
}

function findActiveView(layout: DashboardLayout): SavedView | BuiltinView | null {
  if (!layout.activeViewId) return BUILTIN_VIEWS[0];
  const builtin = BUILTIN_VIEWS.find((v) => v.id === layout.activeViewId);
  if (builtin) return builtin;
  return (layout.views ?? []).find((v) => v.id === layout.activeViewId) ?? BUILTIN_VIEWS[0];
}

function activeTagFromLayout(layout: DashboardLayout, override?: string | null): string | null {
  const candidate = override !== undefined ? override : (layout.filterTag ?? null);
  if (!candidate) return null;
  const key = tagKey(candidate);
  const used = usedTags(layout);
  if (used.length > 0) {
    return used.find((item) => tagKey(item) === key) ?? candidate;
  }
  return candidate;
}

/**
 * Single authoritative dashboard view pipeline used across initial render,
 * view switching, tag/category filtering, inline organize updates, and background
 * polling. Strictly preserves manual group/account order (or server arrival
 * order) and NEVER ranks or pins any account by credits or percentage.
 */
export function resolveDashboardView(
  snapshots: readonly Snapshot[],
  layout: DashboardLayout,
  now = Date.now(),
  filterTagOverride?: string | null,
): ResolvedDashboardView {
  const autoHide = isAutoHideEnabled(layout);
  const activeView = findActiveView(layout);
  const filterCategories = layout.filterCategories ?? activeView?.categories ?? [];
  const activeBrandsScope = new Set((activeView && !('builtin' in activeView) ? activeView.brands : []).map(brandId));
  const filterTag = activeTagFromLayout(layout, filterTagOverride);
  const activeTagKey = filterTag ? tagKey(filterTag) : null;

  const hiddenAccounts = new Set(layout.hidden);
  const hiddenBrands = new Set((layout.hiddenBrands ?? []).map(brandId));
  const hiddenCategories = new Set(layout.hiddenCategories ?? []);
  const hiddenModels = new Set((layout.hiddenModels ?? []).map(modelKey));

  const categoryCounts = new Map<CategoryId, number>();
  const brandCounts = new Map<string, { name: string; count: number }>();
  const modelLabels = new Map<string, string>();

  const visible: Snapshot[] = [];
  const manualHidden: Snapshot[] = [];
  const exhaustedHidden: Snapshot[] = [];
  let exhaustedPoolsHiddenCount = 0;

  for (const row of snapshots) {
    const cat = categoryForProvider(row.provider_id);
    const brand = brandId(row.provider_id);
    const models = snapshotModels(row);

    categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
    const brandEntry = brandCounts.get(brand);
    if (brandEntry) brandEntry.count += 1;
    else brandCounts.set(brand, { name: brandFor(row.provider_id).name, count: 1 });
    for (const m of models) {
      if (!modelLabels.has(m.key)) modelLabels.set(m.key, m.label);
    }

    const isManuallyHidden =
      hiddenAccounts.has(row.provider_id) ||
      hiddenBrands.has(brand) ||
      hiddenCategories.has(cat) ||
      (models.length > 0 && models.every((m) => hiddenModels.has(m.key)));

    if (isManuallyHidden) {
      manualHidden.push(row);
      continue;
    }

    if (filterCategories.length > 0 && !filterCategories.includes(cat)) {
      continue;
    }
    if (activeBrandsScope.size > 0 && !activeBrandsScope.has(brand)) {
      continue;
    }
    if (activeTagKey !== null) {
      const rowTags = layout.tags[row.provider_id] ?? [];
      if (!rowTags.some((t) => tagKey(t) === activeTagKey)) {
        continue;
      }
    }

    if (autoHide && isSnapshotExhausted(row, now, hiddenModels)) {
      exhaustedHidden.push(row);
      continue;
    }

    const pools = visiblePoolsForSnapshot(row, layout, now, autoHide);
    exhaustedPoolsHiddenCount += pools.hiddenExhausted.length;
    visible.push(row);
  }

  const groups = providerGroups(visible, layout);

  const availableCategories: AvailableCategoryItem[] = CATEGORIES
    .filter((c) => (categoryCounts.get(c.id) ?? 0) > 0 || hiddenCategories.has(c.id) || filterCategories.includes(c.id))
    .map((c) => ({
      id: c.id,
      label: c.label,
      count: categoryCounts.get(c.id) ?? 0,
      hidden: hiddenCategories.has(c.id),
      filtered: filterCategories.includes(c.id),
    }));

  for (const id of hiddenBrands) {
    if (!brandCounts.has(id)) brandCounts.set(id, { name: brandFor(id).name, count: 0 });
  }
  const availableBrands: AvailableBrandItem[] = [...brandCounts.entries()]
    .map(([id, info]) => ({
      id,
      name: info.name,
      count: info.count,
      hidden: hiddenBrands.has(id),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Include hiddenModels that might not appear in current snapshots so users can always unhide them.
  for (const key of hiddenModels) {
    if (!modelLabels.has(key)) modelLabels.set(key, key);
  }
  const availableModels: AvailableModelItem[] = [...modelLabels.entries()]
    .map(([key, label]) => ({
      key,
      label,
      hidden: hiddenModels.has(key),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const customViews = layout.views ?? [];
  let activeViewId: string;
  if (
    layout.activeViewId &&
    (BUILTIN_VIEW_IDS.has(layout.activeViewId) || customViews.some((v) => v.id === layout.activeViewId))
  ) {
    activeViewId = layout.activeViewId;
  } else if (filterCategories.length === 1 && autoHide && !filterTag) {
    activeViewId = filterCategories[0];
  } else if (filterCategories.length > 0) {
    activeViewId = '';
  } else {
    activeViewId = autoHide ? 'available' : 'all';
  }

  let activeViewName = activeView?.name ?? 'Available';
  if (!layout.activeViewId && filterCategories.length === 1) {
    activeViewName = categoryLabel(filterCategories[0]);
  } else if (!layout.activeViewId && filterCategories.length > 1) {
    activeViewName = 'Filtered';
  } else if (!layout.activeViewId && !autoHide) {
    activeViewName = 'All';
  }

  const allViewChips: ResolvedDashboardView['allViewChips'] = [];
  for (const builtin of BUILTIN_VIEWS) {
    if (builtin.id === 'available' || builtin.id === 'all') {
      allViewChips.push({ id: builtin.id, name: builtin.name, builtin: true });
      continue;
    }
    const cat = builtin.categories[0];
    const count = cat ? (categoryCounts.get(cat) ?? 0) : 0;
    if (count > 0 || activeViewId === builtin.id) {
      allViewChips.push({ id: builtin.id, name: builtin.name, builtin: true, count });
    }
  }
  for (const custom of customViews) {
    allViewChips.push({ id: custom.id, name: custom.name, builtin: false });
  }

  const manualHiddenCount =
    manualHidden.length +
    visible.reduce((sum, row) => sum + visiblePoolsForSnapshot(row, layout, now, autoHide).hiddenManual.length, 0);

  return {
    activeViewId,
    activeViewName,
    autoHideExhausted: autoHide,
    filterCategories,
    filterTag,
    visible,
    groups,
    manualHidden,
    exhaustedHidden,
    exhaustedPoolsHiddenCount,
    manualHiddenCount,
    availableCategories,
    availableBrands,
    availableModels,
    allViewChips,
  };
}

function compactLayout(layout: DashboardLayout): DashboardLayout {
  const out: DashboardLayout = {
    providers: layout.providers,
    accounts: layout.accounts,
    hidden: layout.hidden,
    tags: layout.tags,
  };
  if (layout.hiddenBrands?.length) out.hiddenBrands = layout.hiddenBrands;
  if (layout.hiddenCategories?.length) out.hiddenCategories = layout.hiddenCategories;
  if (layout.hiddenModels?.length) out.hiddenModels = layout.hiddenModels;
  if (layout.notes && Object.keys(layout.notes).length) out.notes = layout.notes;
  if (layout.views?.length) out.views = layout.views;
  if (layout.activeViewId) out.activeViewId = layout.activeViewId;
  if (typeof layout.autoHideExhausted === 'boolean') out.autoHideExhausted = layout.autoHideExhausted;
  if (layout.filterCategories?.length) out.filterCategories = layout.filterCategories;
  if (layout.filterTag) out.filterTag = layout.filterTag;
  return out;
}

export function selectView(layout: DashboardLayout, viewId: string): DashboardLayout {
  const target: SavedView | BuiltinView | undefined =
    BUILTIN_VIEWS.find((v) => v.id === viewId) ?? (layout.views ?? []).find((v) => v.id === viewId);
  if (!target) return layout;
  return compactLayout({
    ...layout,
    activeViewId: target.id,
    autoHideExhausted: target.autoHideExhausted,
    filterCategories: target.categories.length ? [...target.categories] : undefined,
    filterTag: target.tags[0] ?? undefined,
  });
}

function viewIdForName(name: string, existing: readonly SavedView[]): string {
  const baseSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'custom';
  const match = existing.find((v) => v.name.toLowerCase() === name.toLowerCase());
  if (match) return match.id;
  let candidate = `view:${baseSlug}`;
  let suffix = 2;
  const taken = new Set(existing.map((v) => v.id));
  while (BUILTIN_VIEW_IDS.has(candidate) || taken.has(candidate)) {
    candidate = `view:${baseSlug}-${suffix++}`;
  }
  return candidate;
}

export type ViewNameValidation =
  | { ok: true; name: string }
  | { ok: false; message: string };

export function validateCustomViewName(layout: DashboardLayout, rawName: string): ViewNameValidation {
  const name = parseViewName(rawName);
  if (!name) return { ok: false, message: 'Enter a name for the view.' };
  const lower = name.toLowerCase();
  if (BUILTIN_VIEWS.some((v) => v.name.toLowerCase() === lower)) {
    return { ok: false, message: `A view named "${name}" already exists.` };
  }
  const existing = layout.views ?? [];
  if (existing.some((v) => v.name.toLowerCase() === lower)) {
    return { ok: false, message: `A view named "${name}" already exists.` };
  }
  if (existing.length >= 20) {
    return { ok: false, message: 'You can save up to 20 custom views.' };
  }
  return { ok: true, name };
}

export function saveCustomView(layout: DashboardLayout, rawName: string): DashboardLayout {
  const check = validateCustomViewName(layout, rawName);
  if (!check.ok) return layout;
  const existing = layout.views ?? [];
  const id = viewIdForName(check.name, existing);
  const nextView: SavedView = {
    id,
    name: check.name,
    categories: [...(layout.filterCategories ?? [])],
    tags: layout.filterTag ? [layout.filterTag] : [],
    brands: [],
    autoHideExhausted: isAutoHideEnabled(layout),
  };
  return compactLayout({
    ...layout,
    views: [...existing, nextView],
    activeViewId: id,
  });
}

export function deleteCustomView(layout: DashboardLayout, viewId: string): DashboardLayout {
  const existing = layout.views ?? [];
  if (!existing.some((v) => v.id === viewId)) return layout;
  const nextViews = existing.filter((v) => v.id !== viewId);
  const deletedWasActive = layout.activeViewId === viewId;
  return compactLayout({
    ...layout,
    views: nextViews,
    activeViewId: deletedWasActive ? 'available' : layout.activeViewId,
    autoHideExhausted: deletedWasActive ? true : layout.autoHideExhausted,
    filterCategories: deletedWasActive ? undefined : layout.filterCategories,
    filterTag: deletedWasActive ? undefined : layout.filterTag,
  });
}

export function toggleAutoHideExhausted(layout: DashboardLayout): DashboardLayout {
  const nextAutoHide = !isAutoHideEnabled(layout);
  let nextActive = layout.activeViewId;
  if (!nextAutoHide && (!nextActive || nextActive === 'available')) nextActive = 'all';
  else if (nextAutoHide && nextActive === 'all') nextActive = 'available';
  return compactLayout({
    ...layout,
    autoHideExhausted: nextAutoHide,
    activeViewId: nextActive,
  });
}

export function toggleCategoryFilter(layout: DashboardLayout, category: CategoryId): DashboardLayout {
  const current = new Set(layout.filterCategories ?? []);
  if (current.has(category)) current.delete(category);
  else current.add(category);
  const nextCategories = [...current];
  return compactLayout({
    ...layout,
    activeViewId: undefined,
    filterCategories: nextCategories.length ? nextCategories : undefined,
  });
}

export function toggleHideCategory(layout: DashboardLayout, category: CategoryId): DashboardLayout {
  const hidden = new Set(layout.hiddenCategories ?? []);
  if (hidden.has(category)) hidden.delete(category);
  else hidden.add(category);
  return compactLayout({
    ...layout,
    hiddenCategories: [...hidden],
  });
}

export function toggleHideBrand(layout: DashboardLayout, rawBrand: string): DashboardLayout {
  const id = brandId(rawBrand);
  if (!id) return layout;
  const hidden = new Set((layout.hiddenBrands ?? []).map(brandId));
  if (hidden.has(id)) hidden.delete(id);
  else hidden.add(id);
  return compactLayout({
    ...layout,
    hiddenBrands: [...hidden],
  });
}

export function toggleHideModel(layout: DashboardLayout, rawModel: string): DashboardLayout {
  const key = modelKey(rawModel);
  if (!key) return layout;
  const hidden = new Set((layout.hiddenModels ?? []).map(modelKey));
  if (hidden.has(key)) hidden.delete(key);
  else hidden.add(key);
  return compactLayout({
    ...layout,
    hiddenModels: [...hidden],
  });
}

export function toggleHideAccount(layout: DashboardLayout, providerId: string): DashboardLayout {
  if (!providerId) return layout;
  const hidden = new Set(layout.hidden);
  if (hidden.has(providerId)) hidden.delete(providerId);
  else hidden.add(providerId);
  return compactLayout({
    ...layout,
    hidden: [...hidden],
  });
}

export function clearAllHidden(layout: DashboardLayout): DashboardLayout {
  return compactLayout({
    ...layout,
    hidden: [],
    hiddenBrands: [],
    hiddenCategories: [],
    hiddenModels: [],
  });
}

export function setAccountMeta(
  layout: DashboardLayout,
  providerId: string,
  rawTags: string,
  rawNote: string,
): DashboardLayout {
  if (!providerId) return layout;
  const nextTags = { ...layout.tags };
  const parsedTags = parseTags(rawTags);
  if (parsedTags.length) nextTags[providerId] = parsedTags;
  else delete nextTags[providerId];

  const nextNotes = { ...(layout.notes ?? {}) };
  const parsedNote = parseNote(rawNote);
  if (parsedNote) nextNotes[providerId] = parsedNote;
  else delete nextNotes[providerId];

  return compactLayout({
    ...layout,
    tags: nextTags,
    notes: nextNotes,
  });
}

export function setAccountNote(layout: DashboardLayout, providerId: string, rawNote: string): DashboardLayout {
  if (!providerId) return layout;
  const nextNotes = { ...(layout.notes ?? {}) };
  const parsed = parseNote(rawNote);
  if (parsed) nextNotes[providerId] = parsed;
  else delete nextNotes[providerId];
  return compactLayout({
    ...layout,
    notes: nextNotes,
  });
}

export function setLayoutTagFilter(layout: DashboardLayout, tag: string | null): DashboardLayout {
  return compactLayout({
    ...layout,
    filterTag: tag ? tag.trim().slice(0, 32) : undefined,
  });
}
