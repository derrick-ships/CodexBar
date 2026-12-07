import { describe, expect, it } from 'vitest';
import type { StorageLike } from '../app/src/lib/cache';
import {
  parseNote,
  parseViewName,
  readDashboardLayout,
  writeDashboardLayout,
  type DashboardLayout,
} from '../app/src/lib/dashboard-layout';
import {
  BUILTIN_VIEWS,
  categoryForProvider,
  clearAllHidden,
  deleteCustomView,
  resolveDashboardView,
  saveCustomView,
  selectView,
  setAccountMeta,
  setAccountNote,
  toggleAutoHideExhausted,
  toggleCategoryFilter,
  toggleHideAccount,
  toggleHideBrand,
  toggleHideCategory,
  toggleHideModel,
  visiblePoolsForSnapshot,
} from '../app/src/lib/dashboard-views';
import type { ProviderKey } from '../app/src/lib/providers';
import { isSnapshotExhausted } from '../app/src/lib/snapshot-usage';
import type { DashboardSummary, Snapshot } from '../app/src/lib/types';
import { renderProviderCard, renderProviderList } from '../app/src/ui/components/provider-card';
import { renderSummary } from '../app/src/ui/components/summary';
import { renderViewBar } from '../app/src/ui/components/dashboard-views';

function memory(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

const emptyLayout: DashboardLayout = { providers: [], accounts: [], hidden: [], tags: {} };
const BASE_NOW = Date.parse('2026-12-07T18:00:00.000Z');
const FUTURE_RESET = '2026-12-08T18:00:00.000Z';
const PAST_RESET = '2026-12-07T17:00:00.000Z';

function snap(provider_id: string, fields: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id,
    display_name: provider_id,
    source: 'cloud',
    status: 'ok',
    measurement_kind: 'quota',
    currency: null,
    remaining_usd: null,
    limit_usd: null,
    remaining_percent: 50,
    primary_label: '50% left',
    reset_at: FUTURE_RESET,
    details_json: null,
    updated_at: '2026-12-07T17:55:00.000Z',
    last_success_at: '2026-12-07T17:55:00.000Z',
    ...fields,
  };
}

function antigravitySnap(id: string, geminiPct: number, claudePct: number, claudeReset: string | null = FUTURE_RESET): Snapshot {
  return snap(id, {
    source: 'mac',
    display_name: `Antigravity · ${id}`,
    remaining_percent: Math.min(geminiPct, claudePct),
    details_json: JSON.stringify({
      groups: [
        { id: 'gemini-5h', group: 'Gemini Models', window: '5h', remaining_percent: geminiPct, reset_at: FUTURE_RESET },
        { id: '3p-weekly', group: 'Claude and GPT models', window: 'weekly', remaining_percent: claudePct, reset_at: claudeReset },
        ...(claudePct <= 0
          ? [{ id: '3p-5h', group: 'Claude and GPT models', window: '5h', remaining_percent: null, disabled: true }]
          : [{ id: '3p-5h', group: 'Claude and GPT models', window: '5h', remaining_percent: claudePct, reset_at: claudeReset }]),
      ],
    }),
  });
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('dashboard organization invariants', () => {
  it('invariant 1: exhausted usage never appears in an active view and reappears automatically on reset', () => {
    const rand = mulberry32(20261207);
    const providers = ['codex', 'claude', 'antigravity', 'tavily', 'apify', 'elevenlabs', 'openai', 'serper'];

    for (let trial = 0; trial < 60; trial++) {
      const rows: Snapshot[] = providers.map((id, idx) => {
        const mode = Math.floor(rand() * 6);
        if (id === 'antigravity') {
          const g = mode % 2 === 0 ? 0 : Math.floor(1 + rand() * 100);
          const c = mode < 3 ? 0 : Math.floor(1 + rand() * 100);
          return antigravitySnap(`antigravity:${idx}`, g, c, FUTURE_RESET);
        }
        if (mode === 0) {
          return snap(`${id}:${idx}`, { remaining_percent: 0, reset_at: FUTURE_RESET });
        }
        if (mode === 1) {
          return snap(`${id}:${idx}`, { measurement_kind: 'balance', currency: 'USD', remaining_usd: 0, remaining_percent: 0, reset_at: null });
        }
        if (mode === 2) {
          return snap(`${id}:${idx}`, {
            measurement_kind: 'credits',
            remaining_percent: 0,
            reset_at: FUTURE_RESET,
            details_json: JSON.stringify({ remaining_credits: 0 }),
          });
        }
        if (mode === 3) {
          return snap(`${id}:${idx}`, { status: 'error', remaining_percent: 0 });
        }
        if (mode === 4) {
          return snap(`${id}:${idx}`, { status: 'stale', remaining_percent: 0 });
        }
        return snap(`${id}:${idx}`, { remaining_percent: Math.floor(1 + rand() * 100) });
      });

      const view = resolveDashboardView(rows, emptyLayout, BASE_NOW);
      for (const visible of view.visible) {
        expect(isSnapshotExhausted(visible, BASE_NOW)).toBe(false);
        const pools = visiblePoolsForSnapshot(visible, emptyLayout, BASE_NOW, true);
        expect(pools.hiddenExhausted.every((p) => !pools.visible.includes(p))).toBe(true);
      }

      const listHtml = renderProviderList(rows, new Set(), false, emptyLayout, new Map(), null, {}, BASE_NOW).value;
      for (const hiddenRow of view.exhaustedHidden) {
        expect(listHtml).not.toContain(`data-active-account="${hiddenRow.provider_id}"`);
      }

      // Error and stale accounts must never be falsely classified as exhausted.
      for (const nonOk of rows.filter((r) => r.status !== 'ok')) {
        expect(view.exhaustedHidden.some((r) => r.provider_id === nonOk.provider_id)).toBe(false);
      }
    }

    // Specific reset recovery proof: both single-window quota and Antigravity multi-pool
    // reappear automatically once reset_at has passed, without manual unhiding.
    const exhaustedQuota = snap('claude', { remaining_percent: 0, reset_at: FUTURE_RESET });
    const exhaustedAntigravity = antigravitySnap('antigravity', 0, 0, FUTURE_RESET);
    const partialAntigravity = antigravitySnap('antigravity:work', 95, 0, FUTURE_RESET);

    const beforeReset = resolveDashboardView([exhaustedQuota, exhaustedAntigravity, partialAntigravity], emptyLayout, BASE_NOW);
    expect(beforeReset.visible.map((r) => r.provider_id)).toEqual(['antigravity:work']);
    expect(beforeReset.exhaustedHidden.map((r) => r.provider_id)).toEqual(['claude', 'antigravity']);
    expect(beforeReset.exhaustedPoolsHiddenCount).toBe(1);

    const partialPoolsBefore = visiblePoolsForSnapshot(partialAntigravity, emptyLayout, BASE_NOW);
    expect(partialPoolsBefore.visible.map((p) => p.name)).toEqual(['Gemini Models']);
    expect(partialPoolsBefore.hiddenExhausted.map((p) => p.name)).toEqual(['Claude and GPT models']);

    // Advance clock past FUTURE_RESET (zero manual changes to layout): all accounts and pools return.
    const afterResetTime = Date.parse(FUTURE_RESET) + 1000;
    const afterReset = resolveDashboardView([exhaustedQuota, exhaustedAntigravity, partialAntigravity], emptyLayout, afterResetTime);
    expect(afterReset.exhaustedHidden).toHaveLength(0);
    expect(afterReset.exhaustedPoolsHiddenCount).toBe(0);
    expect(afterReset.visible.map((r) => r.provider_id)).toEqual(['claude', 'antigravity', 'antigravity:work']);
    expect(visiblePoolsForSnapshot(partialAntigravity, emptyLayout, afterResetTime).visible.map((p) => p.name))
      .toEqual(['Gemini Models', 'Claude and GPT models']);

    // Past reset_at on arrival also counts as restored; fresh reading > 0 restores reset-less balances too.
    expect(isSnapshotExhausted(snap('codex', { remaining_percent: 0, reset_at: PAST_RESET }), BASE_NOW)).toBe(false);
    const emptyUsd = snap('openai', { measurement_kind: 'balance', currency: 'USD', remaining_usd: 0, remaining_percent: 0, reset_at: null });
    expect(isSnapshotExhausted(emptyUsd, BASE_NOW)).toBe(true);
    expect(isSnapshotExhausted({ ...emptyUsd, remaining_usd: 25, remaining_percent: 25 }, BASE_NOW)).toBe(false);
  });

  it('invariant 2: hidden models, brands, categories, accounts, and saved views persist across sessions', () => {
    const storage = memory();
    const rows = [
      snap('codex', { display_name: 'ChatGPT' }),
      antigravitySnap('antigravity', 97, 80),
      snap('tavily', { display_name: 'Tavily' }),
      snap('apify', { display_name: 'Apify' }),
      snap('elevenlabs', { display_name: 'ElevenLabs' }),
    ];

    let layout = readDashboardLayout(storage);
    layout = toggleHideModel(layout, 'Claude and GPT models');
    layout = toggleHideBrand(layout, 'tavily');
    layout = toggleHideCategory(layout, 'media');
    layout = toggleHideAccount(layout, 'codex');
    layout = toggleCategoryFilter(layout, 'plans');
    layout = saveCustomView(layout, 'Work Gemini');
    expect(writeDashboardLayout(storage, layout)).toBe(true);

    // Simulated new browser session
    const reloaded = readDashboardLayout(storage);
    expect(reloaded.hiddenModels).toEqual(['claude and gpt models']);
    expect(reloaded.hiddenBrands).toEqual(['tavily']);
    expect(reloaded.hiddenCategories).toEqual(['media']);
    expect(reloaded.hidden).toEqual(['codex']);
    expect(reloaded.activeViewId).toBe('view:work-gemini');

    const view = resolveDashboardView(rows, reloaded, BASE_NOW);
    expect(view.visible.map((r) => r.provider_id)).toEqual(['antigravity']);
    expect(view.manualHidden.map((r) => r.provider_id)).toEqual(['codex', 'tavily', 'elevenlabs']);
    expect(view.manualHiddenCount).toBe(4); // 3 hidden rows + 1 hidden model pool on Antigravity

    const listHtml = renderProviderList(rows, new Set(['antigravity']), false, reloaded, new Map(), null, {}, BASE_NOW).value;
    expect(listHtml).toContain('Gemini Models');
    expect(listHtml).not.toContain('97% left</span></span></span><span class="quota-pool" style="--pool-accent:#D97757"');
    expect(listHtml).toContain('Claude and GPT models (hidden)');

    // Hiding the remaining model on Antigravity hides the whole card automatically.
    const bothHidden = toggleHideModel(reloaded, 'Gemini Models');
    writeDashboardLayout(storage, bothHidden);
    const reloadedBoth = readDashboardLayout(storage);
    expect(resolveDashboardView(rows, reloadedBoth, BASE_NOW).visible).toHaveLength(0);

    // Clearing restores hidden items while keeping saved custom views intact; deleting active custom view falls back cleanly.
    const cleared = clearAllHidden(reloadedBoth);
    expect(cleared.views?.map((v) => v.name)).toEqual(['Work Gemini']);
    const afterDelete = deleteCustomView(cleared, 'view:work-gemini');
    expect(afterDelete.views).toBeUndefined();
    expect(afterDelete.activeViewId).toBe('available');
  });

  it('invariant 3: custom tags and notes persist across sessions and escape hostile HTML', () => {
    const storage = memory();
    let layout = setAccountMeta(emptyLayout, 'codex', 'Coding, Primary, coding', 'Use for <script>alert(1)</script> builds');
    layout = setAccountNote(layout, 'tavily', '  Backup search  ');
    layout = saveCustomView(layout, '<img src=x onerror=alert(1)>');
    expect(writeDashboardLayout(storage, layout)).toBe(true);

    const reloaded = readDashboardLayout(storage);
    expect(reloaded.tags.codex).toEqual(['Coding', 'Primary']);
    expect(reloaded.notes).toEqual({
      codex: 'Use for <script>alert(1)</script> builds',
      tavily: 'Backup search',
    });
    expect(parseNote('a\n\t<b>b</b>')).toBe('a <b>b</b>');
    expect(parseViewName('a   b'.repeat(20))).toHaveLength(40);

    const card = renderProviderCard(
      snap('codex'),
      0,
      true,
      false,
      reloaded.tags.codex,
      false,
      null,
      { note: reloaded.notes?.codex ?? null },
    ).value;
    expect(card).toContain('class="account-note" data-account-note>Use for &lt;script&gt;alert(1)&lt;/script&gt; builds<');
    expect(card).not.toContain('<script>');
    expect(card).toContain('>Coding<');

    const viewBar = renderViewBar(resolveDashboardView([snap('codex')], reloaded, BASE_NOW), reloaded, true).value;
    expect(viewBar).not.toContain('<img ');
    expect(viewBar).toContain('&lt;img src=x onerror=alert(1)&gt;');

    // Clearing a note removes the key cleanly.
    const noteCleared = setAccountNote(reloaded, 'tavily', '   ');
    writeDashboardLayout(storage, noteCleared);
    expect(readDashboardLayout(storage).notes?.tavily).toBeUndefined();
  });

  it('invariant 4: no account (specifically Tavily with max credits) is ever pinned or sorted to top', () => {
    const makeRows = (tavilyPct: number, tavilyCredits: number, tavilyUsd: number | null = null): Snapshot[] => [
      snap('codex', { display_name: 'ChatGPT', remaining_percent: 18 }),
      snap('claude', { display_name: 'Claude', remaining_percent: 25 }),
      snap('antigravity', { display_name: 'Antigravity', remaining_percent: 42 }),
      snap('tavily', {
        display_name: 'Tavily',
        measurement_kind: tavilyUsd !== null ? 'balance' : 'quota',
        currency: tavilyUsd !== null ? 'USD' : null,
        remaining_usd: tavilyUsd,
        remaining_percent: tavilyPct,
        primary_label: `${tavilyCredits} left`,
        reset_at: null,
        details_json: JSON.stringify({ remaining_credits: tavilyCredits, limit_credits: 1000 }),
      }),
    ];

    const summaryStats: DashboardSummary = {
      total_remaining_usd: 999999,
      verified_usd_accounts: 1,
      active_providers: 4,
      last_mac_sync_at: '2026-12-07T17:55:00.000Z',
      last_cloud_refresh_at: '2026-12-07T17:55:00.000Z',
    };

    const baselineRows = makeRows(5, 50);
    const highCreditRows = makeRows(100, 1000);
    const megaUsdRows = makeRows(100, 100000, 999999);

    for (const candidateRows of [baselineRows, highCreditRows, megaUsdRows]) {
      const view = resolveDashboardView(candidateRows, emptyLayout, BASE_NOW);
      expect(view.groups.map((g) => g.id)).toEqual(['codex', 'claude', 'antigravity', 'tavily']);
      expect(view.groups[0]!.id).not.toBe('tavily');

      const summaryHtml = renderSummary(summaryStats, { snapshots: candidateRows, viewName: 'Available' }).value;
      expect(summaryHtml).not.toContain('Best quota now');
      expect(summaryHtml).not.toContain('reveal-account');
      expect(summaryHtml).not.toContain('data-target=');
      expect(summaryHtml).not.toContain('Tavily');
    }
  });

  it('invariant 5: built-in categories and 1-click views cleanly separate providers', () => {
    const allKeys: ProviderKey[] = [
      'openai', 'codex', 'claude', 'claudeplatform', 'refuseless', 'openrouter',
      'deepseek', 'commandcode', 'opencode', 'opendesign', 'cursor', 'grok',
      'gemini', 'antigravity', 'tavily', 'exa', 'apify', 'scrapecreators',
      'serper', 'brightdata', 'typesafe', 'higgsfield', 'higgsfieldplan',
      'raycast', 'elevenlabs', 'fishaudio', 'kieai', 'scaledown', 'custom',
    ];
    for (const key of allKeys) {
      expect(['plans', 'ai-apis', 'search-data', 'media', 'custom']).toContain(categoryForProvider(key));
    }

    const rows = [
      snap('codex', { remaining_percent: 50 }),
      snap('claude', { remaining_percent: 0 }),
      snap('openai', { measurement_kind: 'balance', currency: 'USD', remaining_usd: 15 }),
      snap('tavily', { remaining_percent: 100 }),
      snap('apify', { measurement_kind: 'balance', currency: 'USD', remaining_usd: 20 }),
      snap('elevenlabs', { remaining_percent: 80 }),
    ];

    const plans = resolveDashboardView(rows, selectView(emptyLayout, 'plans'), BASE_NOW);
    expect(plans.visible.map((r) => r.provider_id)).toEqual(['codex']);
    expect(plans.exhaustedHidden.map((r) => r.provider_id)).toEqual(['claude']);

    const search = resolveDashboardView(rows, selectView(emptyLayout, 'search-data'), BASE_NOW);
    expect(search.visible.map((r) => r.provider_id)).toEqual(['tavily', 'apify']);

    const apis = resolveDashboardView(rows, selectView(emptyLayout, 'ai-apis'), BASE_NOW);
    expect(apis.visible.map((r) => r.provider_id)).toEqual(['openai']);

    const media = resolveDashboardView(rows, selectView(emptyLayout, 'media'), BASE_NOW);
    expect(media.visible.map((r) => r.provider_id)).toEqual(['elevenlabs']);

    const all = resolveDashboardView(rows, selectView(emptyLayout, 'all'), BASE_NOW);
    expect(all.visible).toHaveLength(6);
    expect(all.exhaustedHidden).toHaveLength(0);

    // Toggle exhausted off/on updates view selection deterministically.
    const showAll = toggleAutoHideExhausted(emptyLayout);
    expect(showAll.activeViewId).toBe('all');
    expect(BUILTIN_VIEWS.some((v) => v.id === 'all')).toBe(true);
    const hideAgain = toggleAutoHideExhausted(showAll);
    expect(hideAgain.activeViewId).toBe('available');
  });

  it('rejects corrupt or colliding persisted view ids from storage', () => {
    const storage = memory();
    storage.setItem(
      'usagebox.dashboard-layout.v1',
      JSON.stringify({
        providers: [],
        accounts: [],
        hidden: [],
        tags: {},
        hiddenCategories: ['plans', 'bogus'],
        hiddenBrands: ['  Tavily ', 'tavily', 42],
        hiddenModels: ['  GEMINI   Models ', ''],
        notes: { codex: '  hi\n\tthere ', '': 'ignored' },
        views: [
          { id: 'available', name: 'Hijack', categories: ['plans'], tags: [], brands: [], autoHideExhausted: true },
          { id: 'view:focus', name: 'Focus', categories: ['search-data', 'nope'], tags: ['Work'], brands: ['Tavily'], autoHideExhausted: false },
        ],
      }),
    );
    const parsed = readDashboardLayout(storage);
    expect(parsed.hiddenCategories).toEqual(['plans']);
    expect(parsed.hiddenBrands).toEqual(['tavily']);
    expect(parsed.hiddenModels).toEqual(['gemini models']);
    expect(parsed.notes).toEqual({ codex: 'hi there' });
    expect(parsed.views).toEqual([
      { id: 'view:focus', name: 'Focus', categories: ['search-data'], tags: ['Work'], brands: ['tavily'], autoHideExhausted: false },
    ]);
  });

  it('keeps multi-category ad-hoc filter unmarked as a preset and exposes vanished hidden brands', () => {
    const multi = toggleCategoryFilter(toggleCategoryFilter(emptyLayout, 'plans'), 'search-data');
    const resolvedMulti = resolveDashboardView([snap('codex'), snap('tavily')], multi, BASE_NOW);
    expect(resolvedMulti.activeViewId).toBe('');
    expect(resolvedMulti.activeViewName).toBe('Filtered');
    const bar = renderViewBar(resolvedMulti, multi, false).value;
    expect(bar).not.toMatch(/data-view-id="available"\s+aria-pressed="true"/);
    expect(bar).not.toMatch(/data-view-id="all"\s+aria-pressed="true"/);

    // Even when Tavily is absent from the snapshot payload, a hidden brand stays restorable.
    const hiddenOnly = toggleHideBrand(emptyLayout, 'tavily');
    const resolvedHidden = resolveDashboardView([snap('codex')], hiddenOnly, BASE_NOW);
    expect(resolvedHidden.availableBrands).toContainEqual({
      id: 'tavily',
      name: 'Tavily',
      count: 0,
      hidden: true,
    });
  });
});
