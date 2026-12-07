import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isFreshCachedDashboard } from '../app/src/lib/cache';
import type { DashboardLayout } from '../app/src/lib/dashboard-layout';
import {
  categoryForProvider,
  resolveDashboardView,
  saveCustomView,
  selectView,
  validateCustomViewName,
} from '../app/src/lib/dashboard-views';
import { quotaPools, snapshotModels } from '../app/src/lib/snapshot-usage';
import { initialAppState, reduceState } from '../app/src/lib/state';
import type { DashboardResponse, DashboardSummary, Snapshot, VaultEntry } from '../app/src/lib/types';
import { handleClick, type ClickHandlers } from '../app/src/ui/actions';
import { renderDashboardLayout } from '../app/src/ui/components/dashboard-layout';
import { renderOrganizePanel, renderUndoToast, renderViewBar } from '../app/src/ui/components/dashboard-views';
import { cardDetailRows, renderProviderCard } from '../app/src/ui/components/provider-card';
import { renderSettings, defaultSettingsState } from '../app/src/ui/components/settings';
import { renderSummary } from '../app/src/ui/components/summary';
import {
  oauthFor,
  renderOAuth,
  renderTemplateForm,
  templateById,
  templateFormFor,
} from '../app/src/ui/components/templates';
import { renderTopbar } from '../app/src/ui/components/topbar';

const NOW = '2026-12-07T18:00:00.000Z';
const emptyLayout: DashboardLayout = { providers: [], accounts: [], hidden: [], tags: {} };

function snap(provider_id: string, overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id,
    display_name: provider_id,
    source: 'mac',
    status: 'ok',
    measurement_kind: 'quota',
    currency: null,
    remaining_usd: null,
    limit_usd: null,
    remaining_percent: 50,
    primary_label: '50% left',
    reset_at: '2026-12-08T18:00:00.000Z',
    details_json: null,
    updated_at: NOW,
    last_success_at: NOW,
    ...overrides,
  };
}

describe('QA regression fixes (BUG-01..BUG-20)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
  });
  afterEach(() => vi.useRealTimers());

  it('BUG-02 & BUG-14: renders Open Design 5h and Weekly bars without raw JSON and humanizes detail rows', () => {
    const openDesign = snap('opendesign', {
      display_name: 'Open Design · personal',
      primary_label: 'Weekly',
      remaining_percent: 3.79,
      reset_at: '2026-12-10T20:48:24.000Z',
      details_json: JSON.stringify({
        tier: 'pro',
        unit: 'credits',
        five_hour: { used: 13086, limit: 50000, percent: 73.828, reset_at: '2026-12-07T20:48:24.000Z' },
        weekly: { used: 144311, limit: 150000, percent: 3.7926, reset_at: '2026-12-10T20:48:24.000Z' },
      }),
    });

    const pools = quotaPools(openDesign);
    expect(pools).toHaveLength(1);
    expect(pools[0]!.name).toBe('');
    expect(pools[0]!.windows.map((w) => w.label)).toEqual(['5-hour', 'Weekly']);
    expect(snapshotModels(openDesign)).toEqual([]);

    const expanded = renderProviderCard(openDesign, 0, true).value;
    expect(expanded).toContain('5-hour');
    expect(expanded).toContain('73.8% left');
    expect(expanded).toContain('Weekly');
    expect(expanded).toContain('3.8% left');
    expect(expanded).toContain('13,086 / 50,000 credits');
    expect(expanded).toContain('144,311 / 150,000 credits');
    expect(expanded).not.toContain('{"used"');

    const apifyRows = cardDetailRows(
      snap('apify', { measurement_kind: 'budget_headroom', currency: 'USD', limit_usd: 5, remaining_usd: 5, details_json: JSON.stringify({ measurement_kind: 'budget_headroom', used_usd: 0, limit_usd: 5 }) }),
    );
    expect(apifyRows).toEqual([{ key: 'Used', value: '$0.00' }]);

    const anthropicRows = cardDetailRows(
      snap('claudeplatform', { measurement_kind: 'balance', currency: 'USD', remaining_usd: 69.91, details_json: JSON.stringify({ balance: 69.91, spent: 81 }) }),
    );
    expect(anthropicRows).toEqual([
      { key: 'Balance', value: '$69.91' },
      { key: 'Spent', value: '$81.00' },
    ]);

    const codexRows = cardDetailRows(
      snap('codex', { details_json: JSON.stringify({ primary_used: 68, secondary_used: null, rate_limited: 'throttled', retry_at: '2026-12-07T19:45:19.517Z', renewal_at: '2026-12-07T19:45:19.517Z' }) }),
    );
    expect(codexRows.map((r) => r.key)).toEqual(['5-hour used', 'Renews on']);
    expect(codexRows[0]!.value).toBe('68%');
    expect(codexRows[1]!.value).not.toContain('2026-12-07T');
  });

  it('BUG-03: pre-fills account identity and Mac-sync notice for Mac-only credentials', () => {
    const formState = {
      ...templateFormFor('scrapecreators'),
      accountName: '1',
      macSyncNotice: 'ScrapeCreators · 1 currently syncs from your Mac. Saving adds a cloud credential for this account.',
    };
    const next = reduceState(initialAppState('dark', false), {
      type: 'EDIT_TEMPLATE',
      template: templateById('scrapecreators')!,
      form: formState,
      entry: null,
      targetProviderId: 'scrapecreators:1',
    });
    expect(next.screen.kind).toBe('template-form');
    if (next.screen.kind !== 'template-form') throw new Error('expected template-form');
    expect(next.screen.targetProviderId).toBe('scrapecreators:1');
    const html = renderTemplateForm(next.screen.form).value;
    expect(html).toContain('value="1"');
    expect(html).toContain('class="form-notice" role="note"');
    expect(html).toContain('currently syncs from your Mac');
  });

  it('BUG-04: returns to Settings when cancelling Add or Edit opened from Settings', () => {
    const settingsState = reduceState(initialAppState('dark', false), { type: 'OPEN_SETTINGS' });
    const entry: VaultEntry = { id: 'openai', provider_id: 'openai', label: 'OpenAI', kind: 'openai_budget', updated_at: NOW, configured: true };
    const editing = reduceState(settingsState, {
      type: 'EDIT_TEMPLATE',
      template: templateById('openai')!,
      form: templateFormFor('openai', true),
      entry,
    });
    expect(reduceState(editing, { type: 'CLOSE_FLOW' }).screen).toEqual({ kind: 'settings' });

    const picker = reduceState(settingsState, { type: 'OPEN_TEMPLATES' });
    const picked = reduceState(picker, { type: 'PICK_TEMPLATE', id: 'deepseek', workerUrl: 'https://x.test' });
    expect(reduceState(picked, { type: 'CLOSE_FLOW' }).screen).toEqual({ kind: 'settings' });
  });

  it('BUG-05: places Custom Remaining path outside <details class="advanced">', () => {
    const html = renderTemplateForm(templateFormFor('custom')).value;
    const advIndex = html.indexOf('<details class="advanced">');
    const pathIndex = html.indexOf('id="field-path"');
    const limitIndex = html.indexOf('id="field-limitPath"');
    expect(advIndex).toBeGreaterThan(-1);
    expect(pathIndex).toBeGreaterThan(-1);
    expect(pathIndex).toBeLessThan(advIndex);
    expect(limitIndex).toBeGreaterThan(advIndex);
  });

  it('BUG-06: keeps fresh cached data live with Updating... indicator instead of flashing unconfirmed', () => {
    const freshDash: DashboardResponse = {
      snapshots: [snap('codex', { updated_at: '2026-12-07T17:58:00.000Z' })],
      summary: { total_remaining_usd: 0, active_providers: 1, last_mac_sync_at: '2026-12-07T17:58:00.000Z', last_cloud_refresh_at: null },
    };
    const staleDash: DashboardResponse = {
      snapshots: [snap('codex', { updated_at: '2026-12-07T17:00:00.000Z' })],
      summary: { total_remaining_usd: 0, active_providers: 1, last_mac_sync_at: '2026-12-07T17:00:00.000Z', last_cloud_refresh_at: null },
    };
    expect(isFreshCachedDashboard(freshDash, Date.parse(NOW))).toBe(true);
    expect(isFreshCachedDashboard(staleDash, Date.parse(NOW))).toBe(false);

    const updatingSummary = renderSummary(freshDash.summary, { snapshots: freshDash.snapshots, viewName: 'Available', updating: true }).value;
    expect(updatingSummary).toContain('data-sync="updating"');
    expect(updatingSummary).toContain('Updating...');
    expect(updatingSummary).not.toContain('Availability unconfirmed');
  });

  it('BUG-08: renders formatted ScrapeCreators credits once without duplicating primary_label', () => {
    const legacySc = snap('scrapecreators:1', {
      display_name: 'ScrapeCreators · 1',
      measurement_kind: 'quota',
      primary_label: '6612 credits',
      remaining_percent: null,
      reset_at: null,
      details_json: JSON.stringify({ remaining_credits: 6612 }),
    });
    const html = renderProviderCard(legacySc, 0, false).value;
    expect(html).toContain('>Credits<');
    expect(html).toContain('>6,612 credits<');
    expect(html.match(/6,?612 credits/g)).toHaveLength(1);
  });

  it('BUG-09: renders clickable Retry now button outside .provider-hit when retry_at has elapsed', () => {
    const retryDue = snap('openai', {
      status: 'error',
      measurement_kind: 'budget_headroom',
      currency: 'USD',
      remaining_usd: 50,
      limit_usd: 100,
      details_json: JSON.stringify({ error: 'OpenAI rate limit', rate_limited: 'throttled', retry_at: '2026-12-07T17:59:00.000Z' }),
    });
    const html = renderProviderCard(retryDue, 0, false).value;
    const hitClose = html.indexOf('</button>');
    const errorActionsStart = html.indexOf('class="card-actions error-actions"');
    expect(html.slice(0, hitClose)).toContain('Retry ready');
    expect(html.slice(0, hitClose)).not.toContain('Retry now');
    expect(html.slice(errorActionsStart)).toContain('data-action="refresh"');
    expect(html.slice(errorActionsStart)).toMatch(/data-action="refresh"[^>]*>\s*Retry now\s*<\/button>/);
  });

  it('BUG-10: view bar renders one consistent Hide exhausted toggle with accurate aria-pressed', () => {
    const rows = [snap('codex', { remaining_percent: 50 }), snap('claude', { remaining_percent: 0 })];
    const availHtml = renderViewBar(resolveDashboardView(rows, emptyLayout, Date.parse(NOW)), emptyLayout, false).value;
    expect(availHtml).toMatch(/data-action="toggle-auto-hide"\s+aria-pressed="true"\s*>Hide exhausted \(1\)</);
    const allView = selectView(emptyLayout, 'all');
    const allHtml = renderViewBar(resolveDashboardView(rows, allView, Date.parse(NOW)), allView, false).value;
    expect(allHtml).toMatch(/data-action="toggle-auto-hide"\s+aria-pressed="false"\s*>Hide exhausted</);
  });

  it('BUG-11 & BUG-12: rejects blank, built-in, and duplicate saved views and renders inline error', () => {
    expect(validateCustomViewName(emptyLayout, '   ')).toEqual({ ok: false, message: 'Enter a name for the view.' });
    expect(validateCustomViewName(emptyLayout, 'available').ok).toBe(false);
    const withView = saveCustomView(emptyLayout, 'DupView');
    expect(saveCustomView(withView, 'dupview')).toBe(withView);
    expect(validateCustomViewName(withView, 'dupview').ok).toBe(false);
    const panel = renderOrganizePanel(
      resolveDashboardView([snap('codex')], withView, Date.parse(NOW)),
      withView,
      'A view named "dupview" already exists.',
    ).value;
    expect(panel).toContain('id="save-view-error" role="alert"');
    expect(panel).toContain('A view named &quot;dupview&quot; already exists.');
  });

  it('BUG-13: puts Open Design in AI Plans and uses category-neutral summary copy', () => {
    expect(categoryForProvider('opendesign')).toBe('plans');
    const summaryStats: DashboardSummary = { total_remaining_usd: 0, active_providers: 1, last_mac_sync_at: NOW, last_cloud_refresh_at: null };
    const apiSummary = renderSummary(summaryStats, { snapshots: [snap('tavily', { remaining_percent: 100 })], viewName: 'Search & Data' }).value;
    expect(apiSummary).toContain('1 account ready');
    expect(apiSummary).not.toContain('plan ready');
  });

  it('BUG-15: renders Settings dashboard layout with search filter and collapsed provider groups', () => {
    const html = renderDashboardLayout([snap('apify'), snap('apify:work', { display_name: 'Apify · Work' }), snap('tavily')], emptyLayout).value;
    expect(html).toContain('id="layout-filter"');
    expect(html).toContain('data-layout-details="apify"');
    expect(html).not.toContain('data-layout-details="apify" open');
    const filtered = renderDashboardLayout([snap('apify'), snap('tavily')], emptyLayout, {}, { query: 'tavily' }).value;
    expect(filtered).toContain('data-layout-details="tavily" open');
    expect(filtered).toContain('data-layout-group="apify"');
  });

  it('BUG-16 & BUG-17: cleans topbar aria attributes and provides a single H1 on Dashboard and Settings', () => {
    const top = renderTopbar({ theme: 'dark', view: 'settings' }).value;
    const themeBtn = top.match(/<button[^>]*data-action="toggle-theme"[^>]*>/)?.[0] ?? '';
    expect(themeBtn).not.toContain('aria-pressed');
    expect(top).toContain('aria-expanded="true"');

    const summaryStats: DashboardSummary = { total_remaining_usd: 0, active_providers: 1, last_mac_sync_at: NOW, last_cloud_refresh_at: null };
    const dashSummary = renderSummary(summaryStats, { snapshots: [snap('codex')], viewName: 'Available' }).value;
    expect(dashSummary).toContain('<h1 class="summary-label"');
    const settingsHtml = renderSettings(defaultSettingsState()).value;
    expect(settingsHtml).toContain('<h1 class="settings-title">Settings</h1>');
  });

  it('BUG-18: adjusts light-theme provider badge contrast without losing Anthropic dark plate', () => {
    const css = readFileSync('app/src/ui/styles.css', 'utf8');
    expect(css).toContain('[data-theme="light"] .provider-badge');
    expect(css).toContain('color-mix(in srgb, var(--accent) 58%, #0B100C)');
    expect(css).toContain('.provider-badge[data-brand="claudeplatform"]');
  });

  it('BUG-19: renders labeled required OAuth paste input and natural validation copy', () => {
    const oauthHtml = renderOAuth(oauthFor('codex')).value;
    expect(oauthHtml).toContain('<label for="field-oauth-input">Paste callback URL</label>');
    expect(oauthHtml).toContain('required');
    expect(oauthHtml).toContain('aria-required="true"');
    expect(oauthHtml).toContain('http://localhost:1455/auth/callback');
    const main = readFileSync('app/src/main.ts', 'utf8');
    expect(main).toContain("'Paste the callback URL.'");
    expect(main).not.toContain('Enter the ${pasteLabel');
  });

  it('BUG-01 & BUG-20: routes undo-hide toast action and shows clear removal consequences in main.ts', () => {
    const toast = renderUndoToast({ message: 'ScrapeCreators · 1 removed and hidden.' }).value;
    expect(toast).toContain('data-action="undo-hide"');
    expect(toast).toContain('role="status"');
    const events: string[] = [];
    const handlers: ClickHandlers = {
      toggleTheme: () => {}, toggleView: () => {}, refresh: () => {}, reload: () => {},
      toggleDetails: () => {}, selectView: () => {}, deleteView: () => {}, toggleAutoHide: () => {},
      toggleOrganize: () => {}, toggleCategoryFilter: () => {}, toggleHideCategory: () => {},
      toggleHideBrand: () => {}, toggleHideModel: () => {}, toggleHideAccount: () => {},
      clearHidden: () => {}, undoHide: () => events.push('undo-hide'), filterTag: () => {},
      addEntry: () => {}, pickTemplate: () => {}, oauthStart: () => {}, copyOauthLink: () => {},
      openMacSync: () => {}, closeSheet: () => {}, generateMacCode: () => {}, copyMacCode: () => {},
      copyEndpoint: () => {}, editEntry: () => {}, deleteEntry: () => {}, updateCredentials: () => {},
      removeProvider: () => {}, newCode: () => {}, revokeToken: () => {}, copyToken: () => {},
      closeSecret: () => {}, logout: () => {},
    };
    const fakeBtn = { dataset: { action: 'undo-hide' }, closest: () => fakeBtn };
    expect(handleClick(fakeBtn, handlers)).toBe(true);
    expect(events).toEqual(['undo-hide']);
    const main = readFileSync('app/src/main.ts', 'utf8');
    expect(main).toContain('so future Mac syncs do not bring it back');
    expect(main).toContain('immediately stop syncing to UsageBox');
  });
});
