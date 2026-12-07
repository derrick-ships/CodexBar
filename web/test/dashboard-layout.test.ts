import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../app/src/lib/types';
import {
  moveItem,
  parseTags,
  providerGroups,
  readDashboardLayout,
  visibleSnapshots,
  visibleSummary,
  writeDashboardLayout,
  type DashboardLayout,
} from '../app/src/lib/dashboard-layout';
import {
  activeAccountIndex,
  groupsForTag,
  renderProviderList,
  renderTagFilter,
  tagKey,
  usedTags,
} from '../app/src/ui/components/provider-card';
import { renderDashboardLayout } from '../app/src/ui/components/dashboard-layout';
import type { StorageLike } from '../app/src/lib/cache';

const NAMES: Record<string, string> = {
  apify: 'Apify', 'apify:work': 'Apify · Work', 'apify:old': 'Apify · Old',
  apify2: 'Apify', serper: 'Serper API',
};

function snapshot(id: string, fields: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id: id, display_name: NAMES[id] ?? id, source: 'cloud', status: 'ok',
    measurement_kind: 'balance', currency: 'USD', remaining_usd: 10, limit_usd: 50,
    remaining_percent: 20, primary_label: null, reset_at: null, details_json: null,
    updated_at: '2026-12-01T12:00:00Z', last_success_at: '2026-12-01T12:00:00Z', ...fields,
  };
}

function memory(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

const emptyLayout: DashboardLayout = { providers: [], accounts: [], hidden: [], tags: {} };

describe('dashboard layout preferences', () => {
  it('round-trips through browser storage and rejects a corrupt payload', () => {
    const storage = memory();
    const layout: DashboardLayout = {
      providers: ['apify'],
      accounts: ['apify:work', 'apify'],
      hidden: ['apify:old'],
      tags: { 'apify:work': ['Research', 'Client A'] },
    };
    expect(writeDashboardLayout(storage, layout)).toBe(true);
    expect(readDashboardLayout(storage)).toEqual(layout);

    storage.setItem('usagebox.dashboard-layout.v1', '{not json');
    expect(readDashboardLayout(storage)).toEqual(emptyLayout);
    storage.setItem('usagebox.dashboard-layout.v1', JSON.stringify({ providers: 'apify', hidden: [3, 'x'] }));
    expect(readDashboardLayout(storage)).toEqual({ ...emptyLayout, hidden: ['x'] });
  });

  it('reports a failed write when storage is missing or throws', () => {
    expect(writeDashboardLayout(null, emptyLayout)).toBe(false);
    const throwing = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    expect(writeDashboardLayout(throwing, emptyLayout)).toBe(false);
    expect(readDashboardLayout(throwing)).toEqual(emptyLayout);
  });

  it('normalises, dedupes and caps free-text tags', () => {
    expect(parseTags('  Work, work , Client A,,  ')).toEqual(['Work', 'Client A']);
    expect(parseTags(', , ,')).toEqual([]);
    const many = Array.from({ length: 12 }, (_, index) => `tag${index}`).join(',');
    expect(parseTags(many)).toHaveLength(8);
    expect(parseTags('x'.repeat(80))[0]).toHaveLength(32);
  });

  it('sorts providers and their accounts by the saved order, unknown ids last', () => {
    const rows = [snapshot('apify:old'), snapshot('apify:work'), snapshot('apify'), snapshot('serper')];
    const layout: DashboardLayout = {
      ...emptyLayout,
      providers: ['apify'],
      accounts: ['apify', 'apify:work', 'apify:old'],
    };
    const groups = providerGroups(rows, layout);
    expect(groups.map((group) => group.id)).toEqual(['apify', 'serper']);
    expect(groups[0]!.accounts.map((row) => row.provider_id)).toEqual(['apify', 'apify:work', 'apify:old']);

    /* A conflicting provider order still puts every provider exactly once. */
    const moved: DashboardLayout = { ...layout, providers: ['serper', 'apify'], accounts: ['apify:work'] };
    expect(providerGroups(rows, moved).map((group) => group.id)).toEqual(['serper', 'apify']);
    expect(providerGroups(rows, moved)[1]!.accounts[0]!.provider_id).toBe('apify:work');
  });

  it('drops hidden accounts from the visible list but keeps them for the layout editor', () => {
    const rows = [snapshot('apify'), snapshot('apify:work')];
    const layout: DashboardLayout = { ...emptyLayout, hidden: ['apify:work'] };
    expect(visibleSnapshots(rows, layout).map((row) => row.provider_id)).toEqual(['apify']);
    expect(providerGroups(rows, layout, true)).toHaveLength(1);
    expect(providerGroups(rows, layout, true)[0]!.accounts).toHaveLength(2);
    expect(providerGroups(rows, layout)[0]!.accounts).toHaveLength(1);
  });

  it('moves a list entry one slot and refuses to run off either end', () => {
    expect(moveItem(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
    const ids = ['a', 'b'];
    expect(moveItem(ids, 'a', -1)).toBe(ids);
    expect(moveItem(ids, 'b', 1)).toBe(ids);
    expect(moveItem(ids, 'missing', 1)).toBe(ids);
  });

  it('recomputes the summary from the accounts left on screen', () => {
    const rows = [
      snapshot('apify', { remaining_usd: 10 }),
      snapshot('apify:work', { remaining_usd: 40 }),
      snapshot('serper', { measurement_kind: 'quota', currency: null, remaining_usd: null, remaining_percent: 30 }),
      snapshot('claude', { status: 'error' }),
    ];
    const summary = { total_remaining_usd: 50, verified_usd_accounts: 2, active_providers: 3, last_mac_sync_at: null, last_cloud_refresh_at: null };
    /* Nothing hidden: the server totals stand unchanged. */
    expect(visibleSummary(summary, rows, emptyLayout)).toBe(summary);
    const hidden = visibleSummary(summary, rows, { ...emptyLayout, hidden: ['apify:work', 'claude'] });
    expect(hidden.active_providers).toBe(2);
    expect(hidden.verified_usd_accounts).toBe(1);
    expect(hidden.total_remaining_usd).toBe(10);
  });

  it('ignores malformed and stale balances once a hidden layout forces a recount', () => {
    const rows = [
      snapshot('apify', { remaining_usd: 10 }),
      /* Legacy rows can arrive without a usable reading. */
      snapshot('apify:work', { remaining_usd: undefined as unknown as number }),
      snapshot('serper', { status: 'stale', remaining_usd: 99 }),
      snapshot('apify:old', { remaining_usd: Number.NaN }),
    ];
    const summary = { total_remaining_usd: 109, verified_usd_accounts: 4, active_providers: 4, last_mac_sync_at: null, last_cloud_refresh_at: null };
    const hidden = visibleSummary(summary, rows, { ...emptyLayout, hidden: ['serper'] });
    /* Only the finite, ok USD balance counts; the stale 99 never returns. */
    expect(hidden.verified_usd_accounts).toBe(1);
    expect(hidden.total_remaining_usd).toBe(10);
    expect(hidden.active_providers).toBe(3);
  });
});

describe('account carousel rendering', () => {
  it('renders one card per provider with the first account by default', () => {
    const rows = [snapshot('apify:work'), snapshot('apify'), snapshot('serper')];
    const html = renderProviderList(rows, new Set(), false, emptyLayout).value;
    const cards = html.match(/class="dashboard-provider"/g) ?? [];
    expect(cards).toHaveLength(2);
    expect(html).toContain('data-group-id="apify"');
    expect(html).toContain('data-active-account="apify"');
    expect(html).toContain('data-grouped');
    expect(html).toContain('aria-label="Apify accounts, 2 of 2"');
    /* Position is a tick rail, not extra toolbar; the count lives in the
       form's accessible name so a screen reader still hears "2 of 2". */
    expect(html).toContain('class="account-ticks" aria-hidden="true" data-position="1"');
    expect((html.match(/class="account-tick"/g) ?? [])).toHaveLength(2);
    expect(html).toContain('class="account-step" name="step" value="1" aria-label="Next Apify account">Next');
    /* Both directions are labeled native buttons: a full keyboard path. */
    expect(html).toContain('class="account-step" name="step" value="-1" aria-label="Previous Apify account">Previous');
    expect(html.match(/data-form="account-carousel"/g)).toHaveLength(1);
    expect(html.match(/<button[^>]*class="account-step"/g)).toHaveLength(2);
    /* A single-account provider has no carousel controls at all. */
    expect(html).not.toContain('aria-label="Next Serper API account"');
  });

  it('opens a manually ordered group on its first arranged account, not its base', () => {
    const rows = [snapshot('apify'), snapshot('apify:work')];
    /* A user moved Work above the base account; that order is the default. */
    const layout: DashboardLayout = { ...emptyLayout, accounts: ['apify:work', 'apify'] };
    const groups = providerGroups(rows, layout);
    expect(groups[0]!.accounts.map(row => row.provider_id)).toEqual(['apify:work', 'apify']);
    expect(activeAccountIndex(groups[0]!, new Map(), layout.accounts)).toBe(0);
    const html = renderProviderList(rows, new Set(), false, layout).value;
    expect(html).toContain('data-active-account="apify:work"');
    /* An untouched group (no saved order) keeps its arrival order, which the
       fixture puts on the base account. */
    expect(activeAccountIndex(providerGroups(rows, emptyLayout)[0]!, new Map(), [])).toBe(0);
  });

  it('keeps the selection attached to its account id across a re-poll', () => {
    const first = [snapshot('apify:work'), snapshot('apify')];
    const active = new Map([['apify', 'apify:work']]);
    const before = renderProviderList(first, new Set(), false, emptyLayout, active).value;
    /* The next poll arrives in the opposite order with fresh timestamps. */
    const polled = [snapshot('apify', { updated_at: '2026-12-01T13:00:00Z' }), snapshot('apify:work', { updated_at: '2026-12-01T13:00:00Z' })];
    const after = renderProviderList(polled, new Set(), false, emptyLayout, active).value;
    expect(before).toContain('data-active-account="apify:work"');
    expect(after).toContain('data-active-account="apify:work"');
  });

  it('keeps the chosen account active across renders and polls', () => {
    const rows = [snapshot('apify:work'), snapshot('apify'), snapshot('serper')];
    const groups = providerGroups(rows, emptyLayout);
    expect(groups[0]!.accounts.map((row) => row.provider_id)).toEqual(['apify:work', 'apify']);
    const active = new Map([['apify', 'apify']]);
    expect(activeAccountIndex(groups[0]!, active)).toBe(1);
    const html = renderProviderList(rows, new Set(), false, emptyLayout, active).value;
    expect(html).toContain('data-active-account="apify"');
    expect(html).toContain('2 of 2');
    /* A chosen account that disappears from the poll falls back to the base account. */
    const gone = new Map([['apify', 'apify:removed']]);
    expect(activeAccountIndex(groups[0]!, gone)).toBe(1);
    const reordered = providerGroups([snapshot('apify'), snapshot('apify:work')], emptyLayout);
    expect(activeAccountIndex(reordered[0]!, gone)).toBe(0);
  });

  it('shows saved tags on the active account card', () => {
    const rows = [snapshot('apify:work'), snapshot('apify')];
    const layout: DashboardLayout = { ...emptyLayout, tags: { 'apify:work': ['Research'] } };
    const html = renderProviderList(rows, new Set(), false, layout, new Map([['apify', 'apify:work']])).value;
    expect(html).toContain('class="dashboard-tags"');
    expect(html).toContain('>Research<');
  });

  it('escapes tag and account text rather than emitting markup', () => {
    const rows = [snapshot('apify', { display_name: 'Apify · <b>x</b>' })];
    const layout: DashboardLayout = { ...emptyLayout, tags: { apify: ['<script>alert(1)</script>'] } };
    const html = renderProviderList(rows, new Set(), false, layout).value;
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('dashboard layout editor', () => {
  it('lists hidden accounts, tags them, and offers hide/show and reorder controls', () => {
    const rows = [snapshot('apify'), snapshot('apify:work'), snapshot('serper')];
    const layout: DashboardLayout = { ...emptyLayout, hidden: ['apify:work'] };
    const html = renderDashboardLayout(rows, layout).value;
    expect(html).toContain('id="dashboard-layout"');
    expect(html).toContain('data-form="layout" data-group-id="apify"');
    expect(html).toContain('data-form="layout-tags" data-account-id="apify:work"');
    expect(html).toContain('aria-label="Show Apify Work"');
    expect(html).toContain('aria-label="Hide Apify"');
    expect(html).toContain('aria-label="Hide all Apify accounts"');
    expect(html).toContain('Hidden');
    /* First provider cannot move up; the last cannot move down. */
    expect(html).toContain('aria-label="Move Apify up" disabled');
    expect(html).toContain('aria-label="Move Serper API down" disabled');
  });

  it('states that hidden accounts keep syncing and explains an empty editor', () => {
    expect(renderDashboardLayout([], emptyLayout).value).toContain('Accounts appear here after their first reading.');
    expect(renderDashboardLayout([snapshot('apify')], emptyLayout).value)
      .toContain('Hidden accounts stay connected and keep syncing.');
  });
});

describe('tag filter', () => {
  it('offers one chip per saved tag and marks only the active one', () => {
    const layout: DashboardLayout = {
      ...emptyLayout,
      tags: { apify: ['Research', 'Client A'], 'apify:work': ['Client A'], serper: ['Personal'] },
    };
    expect(usedTags(layout)).toEqual(['Client A', 'Personal', 'Research']);
    const html = renderTagFilter(layout, 'Client A').value;
    expect(html).toContain('role="group" aria-label="Filter accounts by tag"');
    expect(html).toMatch(/data-tag="Client A"\s+aria-pressed="true"/);
    expect(html).toMatch(/data-tag="Personal"\s+aria-pressed="false"/);
    expect(html).toContain('class="tag-chip tag-chip-all" data-action="filter-tag" data-tag=""');
    /* No saved tags means no empty rail above the cards. */
    expect(renderTagFilter(emptyLayout, null).value).toBe('');
  });

  it('narrows a group to the tagged slide, even when it was behind the carousel', () => {
    const rows = [snapshot('apify:work'), snapshot('apify'), snapshot('serper')];
    const layout: DashboardLayout = { ...emptyLayout, tags: { 'apify:work': ['Client A'] } };
    const groups = groupsForTag(providerGroups(rows, layout), 'Client A', layout);
    /* Work is the second slide, and is the only one the tag admits. */
    expect(groups.map(group => group.id)).toEqual(['apify']);
    expect(groups[0]!.accounts.map(row => row.provider_id)).toEqual(['apify:work']);
    const html = renderProviderList(rows, new Set(), false, layout, new Map(), 'Client A').value;
    expect(html).toContain('data-group-id="apify"');
    expect(html).not.toContain('data-group-id="serper"');
    /* The visible card is the matching slide, not the untouched base sibling. */
    expect(html).toContain('data-active-account="apify:work"');
    /* One slide left in the group, so no carousel strip is drawn. */
    expect(html).not.toContain('class="account-carousel"');
  });

  it('keeps manual order and one card per provider while narrowed', () => {
    const rows = [snapshot('serper'), snapshot('apify:work'), snapshot('apify')];
    const layout: DashboardLayout = {
      ...emptyLayout,
      providers: ['serper', 'apify'],
      accounts: ['apify:work', 'apify'],
      tags: { serper: ['Work'], 'apify:work': ['Work'] },
    };
    const html = renderProviderList(rows, new Set(), false, layout, new Map(), 'Work').value;
    /* Group ids appear on the wrapper and on each carousel form; the wrapper
       order is what must survive, with exactly one card per provider. */
    const wrappers = [...html.matchAll(/class="dashboard-provider" data-group-id="([^"]+)"/g)].map(match => match[1]);
    expect(wrappers).toEqual(['serper', 'apify']);
    expect(html.match(/class="dashboard-provider"/g)).toHaveLength(2);
  });

  it('says so when nothing shown carries the tag, and offers the way back', () => {
    const layout: DashboardLayout = { ...emptyLayout, tags: { serper: ['Client A'] } };
    const html = renderProviderList([snapshot('apify')], new Set(), false, layout, new Map(), 'Client A').value;
    expect(html).toContain('No shown account is tagged Client A.');
    expect(html).toContain('data-tag=""');
    expect(html).not.toContain('data-group-id=');
  });

  it('folds case and spacing so one tag never splits into two chips or two matches', () => {
    /* The same intent saved as "Client A" and " client a " is one chip. */
    const layout: DashboardLayout = {
      ...emptyLayout,
      tags: { apify: ['Client A'], serper: [' client a '], 'apify:work': ['CLIENT A'] },
    };
    expect(usedTags(layout)).toEqual(['Client A']);
    expect(tagKey('  Client A ')).toBe('client a');

    /* Selecting either casing highlights the one chip and matches all three accounts. */
    expect(renderTagFilter(layout, 'client a').value).toMatch(/data-tag="Client A"\s+aria-pressed="true"/);
    const rows = [snapshot('apify'), snapshot('apify:work'), snapshot('serper')];
    const groups = groupsForTag(providerGroups(rows, layout), 'CLIENT A', layout);
    expect(groups.map(group => group.id)).toEqual(['apify', 'serper']);
  });

  it('shows only matching siblings under an active tag and restores every slide for All', () => {
    /* apify and apify:work differ in tag: the filtered card must show work,
       not the untouched base sibling it would otherwise default to. */
    const rows = [snapshot('apify'), snapshot('apify:work'), snapshot('apify:old')];
    const layout: DashboardLayout = { ...emptyLayout, tags: { 'apify:work': ['Client A'], serper: ['Other'] } };
    const filtered = groupsForTag(providerGroups([...rows, snapshot('serper')], layout), 'Client A', layout);
    /* One group, and its slide list is the tagged sibling alone. */
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.accounts.map(row => row.provider_id)).toEqual(['apify:work']);

    const html = renderProviderList([...rows, snapshot('serper')], new Set(), false, layout, new Map(), 'Client A').value;
    expect(html).toContain('data-active-account="apify:work"');
    /* The tagged account is the only slide, so no carousel control appears. */
    expect(html).not.toContain('class="account-carousel"');
    expect(html).not.toMatch(/data-tag="Client A"[^>]*>.*?(Other)/);

    /* All restores every sibling in the saved order. */
    const all = renderProviderList([...rows, snapshot('serper')], new Set(), false, layout).value;
    expect(all).toContain('data-active-account="apify"');
    expect((all.match(/class="account-tick"/g) ?? [])).toHaveLength(3);
    expect(all).toContain('data-group-id="serper"');
  });
});

describe('dashboard word cost', () => {
  const rows = [
    snapshot('serper', { remaining_usd: 41.2, remaining_percent: 41.2 }),
    snapshot('apify', { measurement_kind: 'quota', currency: null, remaining_usd: null, remaining_percent: 44 }),
    snapshot('codex', { display_name: 'ChatGPT · Work', measurement_kind: 'quota', currency: null, remaining_usd: null, remaining_percent: 28, reset_at: '2026-12-05T12:00:00Z', details_json: '{"window":"Weekly limit"}' }),
  ];
  const words = (markup: string): number =>
    markup.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').split(/\s+/).filter(Boolean).length;

  it('keeps visible words per card at or under the compact target', () => {
    const html = renderProviderList(rows, new Set(), false, emptyLayout).value;
    const card = html.slice(html.indexOf('data-group-id="codex"'));
    const face = card.slice(0, card.indexOf('class="details"'));
    /* A plan card carries: name, tag, tier, window, reading, reset, age and one
       step control — no pivot phrases, no duplicated counts. */
    expect(words(face)).toBeLessThanOrEqual(16);
  });
});
