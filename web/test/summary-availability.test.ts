import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardSummary, Snapshot } from '../app/src/lib/types';
import { renderSummary } from '../app/src/ui/components/summary';
import { renderProviderList } from '../app/src/ui/components/provider-card';

const now = '2026-12-01T16:00:00Z';
const summary: DashboardSummary = {
  total_remaining_usd: 0, verified_usd_accounts: 0, active_providers: 2,
  last_mac_sync_at: now, last_cloud_refresh_at: null,
};

function quota(fields: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id: 'codex:work', display_name: 'ChatGPT · Work', source: 'mac',
    status: 'ok', measurement_kind: 'quota', primary_label: '25% left', remaining_percent: 25,
    remaining_usd: null, limit_usd: null, reset_at: '2026-12-02T16:00:00Z',
    details_json: '{"window":"Weekly limit"}', updated_at: now, last_success_at: now, ...fields,
  };
}

describe('dashboard availability', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(now)); });
  afterEach(() => { vi.useRealTimers(); });

  it('summarizes live plan readiness without pinning or ranking accounts by credits', () => {
    const healthy = quota({ provider_id: 'codex:personal', display_name: 'ChatGPT · Personal', remaining_percent: 28 });
    const html = renderSummary(summary, { snapshots: [quota({ remaining_percent: 0 }), healthy] }).value;
    expect(html).not.toContain('Best quota now');
    expect(html).not.toContain('reveal-account');
    expect(html).not.toContain('data-target=');
    expect(html).toContain('Quota overview');
    expect(html).toContain('1 of 2 accounts ready');
    expect(html).toContain('1 account out of quota');
    expect(html).toContain('aria-labelledby="summary-label summary-value"');
    expect(html).not.toContain('sr-only');
  });

  it('never pins or promotes Tavily or any highest-credit account to the summary headline', () => {
    const tavily = quota({
      provider_id: 'tavily', display_name: 'Tavily', source: 'cloud',
      remaining_percent: 100, primary_label: '1000 left', reset_at: null,
      details_json: JSON.stringify({ remaining_credits: 1000, limit_credits: 1000 }),
    });
    const chatgpt = quota({ provider_id: 'codex:personal', display_name: 'ChatGPT · Personal', remaining_percent: 28 });
    const html = renderSummary(summary, { snapshots: [tavily, chatgpt], viewName: 'Available' }).value;
    expect(html).not.toContain('Best quota now');
    expect(html).not.toContain('Tavily');
    expect(html).not.toContain('data-target=');
    expect(html).toContain('Available');
    expect(html).toContain('2 accounts');
  });

  it('reports exhausted counts in the summary without duplicating the view-bar toggle', () => {
    const healthy = quota({ provider_id: 'codex:personal', display_name: 'ChatGPT · Personal', remaining_percent: 28 });
    const html = renderSummary(summary, {
      snapshots: [healthy],
      viewName: 'Available',
      exhaustedHiddenCount: 1,
      exhaustedPoolsHiddenCount: 1,
      manualHiddenCount: 2,
    }).value;
    expect(html).toContain('1 exhausted hidden until reset');
    expect(html).toContain('1 exhausted model hidden');
    expect(html).toContain('2 hidden');
    expect(html).not.toContain('data-action="toggle-auto-hide"');
    expect(html).not.toContain('Show exhausted (2)');
  });

  it('names exhaustion plainly when every measured plan is spent', () => {
    const html = renderSummary(summary, { snapshots: [quota({ remaining_percent: 0 }), quota({ provider_id: 'codex:personal', remaining_percent: 0 })] }).value;
    expect(html).toContain('All plans exhausted');
    expect(html).not.toContain('reveal-account');
    expect(html).not.toContain('% left');
  });

  it('keeps verified USD visible after the quota reading on a mixed dashboard', () => {
    const html = renderSummary({ ...summary, total_remaining_usd: 12, verified_usd_accounts: 1 }, {
      snapshots: [quota({ remaining_percent: 0 }), quota({ measurement_kind: 'balance', remaining_usd: 12, currency: 'USD' })],
    }).value;
    expect(html.indexOf('All plans exhausted')).toBeLessThan(html.indexOf('$12.00 verified USD balance'));
    expect(html).not.toContain('reveal-account');
    expect(html).toContain('1 account out of quota');
  });

  it('never names a window for a balance that merely carries a percentage', () => {
    const html = renderSummary({ ...summary, total_remaining_usd: 12, verified_usd_accounts: 1 }, {
      snapshots: [quota({ measurement_kind: 'balance', currency: 'USD', remaining_usd: 12, remaining_percent: 12 })],
    }).value;
    expect(html).toContain('Verified USD balance');
    expect(html).toContain('$12.00');
    expect(html).not.toContain('Weekly limit');
    expect(html).not.toContain('% left');
  });

  it('excludes failures, stale, malformed, missing and already-reset readings from availability counts', () => {
    const cases: Partial<Snapshot>[] = [
      { status: 'error' }, { status: 'stale' }, { remaining_percent: null }, { remaining_percent: -1 },
      { remaining_percent: 102 }, { remaining_percent: Number.NaN }, { last_success_at: null }, { reset_at: now },
    ];
    const html = renderSummary(summary, { snapshots: cases.map(quota) }).value;
    expect(html).toContain('Quota unavailable');
    expect(html).not.toMatch(/Best quota now|% left|out of quota|has quota|All plans exhausted/);
    expect(html).not.toContain('reveal-account');
  });

  it('keeps unknown accounts out of the count when some quota is measured', () => {
    const html = renderSummary(summary, { snapshots: [quota(), quota({ status: 'error' })] }).value;
    expect(html).toContain('1 of 1 account ready');
    expect(html).toContain('1 account with unconfirmed quota');
  });

  it('keeps cached and offline balances historical and suppresses current availability claims', () => {
    for (const context of [{ offline: true }, { cached: true }]) {
      const html = renderSummary({ ...summary, total_remaining_usd: 45, verified_usd_accounts: 1 },
        { ...context, snapshots: [quota()] }).value;
      expect(html).toContain('Availability unconfirmed');
      expect(html).toContain('$45.00 last known USD balance');
      expect(html).not.toMatch(/Best quota now|reporting|verified USD/);
      expect(html).not.toContain('reveal-account');
    }
  });

  it('never counts untyped, estimated, or configured amounts as quota or verified cash', () => {
    for (const kind of [undefined, 'unknown', 'budget_headroom', 'configured', 'credits'] as const) {
      const html = renderSummary({ ...summary, total_remaining_usd: 280, verified_usd_accounts: undefined },
        { snapshots: [quota({ measurement_kind: kind, remaining_usd: 280 })] }).value;
      expect(html).toContain('Account readings');
      expect(html).not.toMatch(/Best quota now|USD|\$280/);
    }
  });

  it('selects an exact sibling on demand via activeAccounts without summary pinning', () => {
    const rows = [quota({ remaining_percent: 45 }), quota({ provider_id: 'codex:personal', remaining_percent: 28 })];
    const revealed = renderProviderList(rows, new Set(), false, undefined, new Map([['codex', 'codex:personal']])).value;
    expect(revealed).toContain('data-active-account="codex:personal"');
    expect(revealed).toContain('aria-label="ChatGPT accounts, 2 of 2"');
  });

  it('never counts a manually reported plan as live quota', () => {
    const manual = quota({
      provider_id: 'higgsfield-plan', display_name: 'Higgsfield Plan', measurement_kind: 'credits',
      remaining_percent: 90,
      details_json: '{"window":"Credits","manual":true,"source":"manual","reported_at":"2026-11-20T09:00:00Z"}',
    });
    const live = quota({ remaining_percent: 28 });
    const html = renderSummary(summary, { snapshots: [manual, live] }).value;
    expect(html).toContain('1 of 1 account ready');
    expect(html).not.toContain('Higgsfield');

    const disguised = quota({
      provider_id: 'higgsfield-plan', display_name: 'Higgsfield Plan', remaining_percent: 90,
      details_json: '{"window":"Credits","manual":true,"reported_at":"2026-11-20T09:00:00Z"}',
    });
    const guarded = renderSummary(summary, { snapshots: [disguised] }).value;
    expect(guarded).not.toContain('Higgsfield');
    expect(guarded).not.toContain('accounts ready');

    const solo = renderSummary(summary, { snapshots: [manual] }).value;
    expect(solo).not.toContain('Best quota now');
    expect(solo).toContain('Account readings');
  });

  it('escapes view names cleanly without emitting raw markup', () => {
    const html = renderSummary(summary, { snapshots: [quota()], viewName: '"><script>x</script>' }).value;
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;x&lt;/script&gt;');
  });
});
