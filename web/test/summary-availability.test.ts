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

  it('names the measured account as the headline and states its binding window', () => {
    const healthy = quota({ provider_id: 'codex:personal', display_name: 'ChatGPT · Personal', remaining_percent: 28 });
    const html = renderSummary(summary, { snapshots: [quota({ remaining_percent: 0 }), healthy] }).value;
    /* The account that has room is the answer, not a percentage across plans. */
    expect(html).toContain('Best quota now');
    expect(html).toContain('class="summary-value" id="summary-value" data-target="codex:personal">ChatGPT Personal<');
    expect(html).toContain('Weekly limit · 28% left · Resets in 1d');
    expect(html).toContain('1 account out of quota');
    /* One native control, named for the exact account it reaches. */
    expect(html).toContain('class="summary-action" data-action="reveal-account"');
    expect(html).toContain('data-provider="codex:personal"');
    expect(html).toContain('aria-label="Show ChatGPT Personal"');
    /* One accessible name built from the visible text — no hidden restatement,
       so a screen reader hears "Best quota now ChatGPT Personal" exactly once. */
    expect(html).toContain('aria-labelledby="summary-label summary-value"');
    expect(html).toContain('<h2 class="summary-label" id="summary-label">Best quota now</h2>');
    expect(html).not.toContain('sr-only');
  });

  it('points at the account with the most room, and refines ties by the sooner reset', () => {
    const roomy = quota({ provider_id: 'codex:personal', remaining_percent: 61, reset_at: '2026-12-04T16:00:00Z' });
    const sooner = quota({ provider_id: 'claude', remaining_percent: 61, display_name: 'Claude · Personal', reset_at: '2026-12-02T16:00:00Z' });
    const html = renderSummary(summary, { snapshots: [roomy, sooner] }).value;
    expect(html).toContain('data-target="claude"');
    expect(html).toContain('aria-label="Show Claude Personal"');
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
    expect(html.indexOf('Best quota now')).toBeLessThan(html.indexOf('$12.00 verified USD balance'));
    /* With every plan spent, no account is promoted as the usable one; the
       exhausted count stays stated and the balance stays visible. */
    expect(html).toContain('All plans exhausted');
    expect(html).not.toContain('reveal-account');
    expect(html).toContain('1 account out of quota');
  });

  it('never names a window for a balance that merely carries a percentage', () => {
    const html = renderSummary({ ...summary, total_remaining_usd: 12, verified_usd_accounts: 1 }, {
      snapshots: [quota({ measurement_kind: 'balance', currency: 'USD', remaining_usd: 12, remaining_percent: 12 })],
    }).value;
    /* The balance still answers with its own name, carrying the money figure;
       no plan window is named alongside a number that is not a quota. */
    expect(html).toContain('Verified USD balance');
    expect(html).toContain('$12.00');
    expect(html).not.toContain('Weekly limit');
    expect(html).not.toContain('% left');
  });

  it('excludes failures, stale, malformed, missing and already-reset readings from availability counts', () => {
    const cases: Partial<Snapshot>[] = [
      {status: 'error'}, {status: 'stale'}, {remaining_percent: null}, {remaining_percent: -1},
      {remaining_percent: 102}, {remaining_percent: Number.NaN}, {last_success_at: null}, {reset_at: now},
    ];
    const html = renderSummary(summary, {snapshots: cases.map(quota)}).value;
    expect(html).toContain('Quota unavailable');
    expect(html).not.toMatch(/Best quota now|% left|out of quota|has quota|All plans exhausted/);
    expect(html).not.toContain('reveal-account');
  });

  it('keeps unknown accounts out of the count when some quota is measured', () => {
    const html = renderSummary(summary, {snapshots: [quota(), quota({status: 'error'})]}).value;
    expect(html).toContain('data-target="codex:work"');
    expect(html).toContain('1 account with unconfirmed quota');
  });

  it('keeps cached and offline balances historical and suppresses current availability claims', () => {
    for (const context of [{offline: true}, {cached: true}]) {
      const html = renderSummary({...summary, total_remaining_usd: 45, verified_usd_accounts: 1},
        {...context, snapshots: [quota()]}).value;
      expect(html).toContain('Availability unconfirmed');
      expect(html).toContain('$45.00 last known USD balance');
      expect(html).not.toMatch(/Best quota now|reporting|verified USD/);
      expect(html).not.toContain('reveal-account');
    }
  });

  it('never counts untyped, estimated, or configured amounts as quota or verified cash', () => {
    for (const kind of [undefined, 'unknown', 'budget_headroom', 'configured', 'credits'] as const) {
      const html = renderSummary({...summary, total_remaining_usd: 280, verified_usd_accounts: undefined},
        {snapshots: [quota({measurement_kind: kind, remaining_usd: 280})]}).value;
      expect(html).toContain('Account readings');
      expect(html).not.toMatch(/Best quota now|USD|\$280/);
    }
  });

  it('reveals the exact account even when it sits behind a carousel sibling', () => {
    /* The default card shows work (0%); the summary points at personal (28%). */
    const rows = [quota({ remaining_percent: 0 }), quota({ provider_id: 'codex:personal', remaining_percent: 28 })];
    const base = renderSummary(summary, { snapshots: rows }).value;
    expect(base).toContain('data-provider="codex:personal"');
    /* Selecting personal by id puts that exact slide on the card. */
    const revealed = renderProviderList(rows, new Set(), false, undefined, new Map([['codex', 'codex:personal']])).value;
    expect(revealed).toContain('data-active-account="codex:personal"');
    expect(revealed).toContain('aria-label="ChatGPT accounts, 2 of 2"');
  });

  it('never ranks a manually reported plan as current quota', () => {
    /* The worker emits a manual report as `credits`, so it never enters the
       quota set at all; the measured plan beside it is the headline. */
    const manual = quota({
      provider_id: 'higgsfield-plan', display_name: 'Higgsfield Plan', measurement_kind: 'credits',
      remaining_percent: 90,
      details_json: '{"window":"Credits","manual":true,"source":"manual","reported_at":"2026-11-20T09:00:00Z"}',
    });
    const live = quota({ remaining_percent: 28 });
    const html = renderSummary(summary, { snapshots: [manual, live] }).value;
    expect(html).toContain('data-target="codex:work"');
    expect(html).not.toContain('data-target="higgsfield-plan"');

    /* Even a legacy row that typed a percent while flagged manual is refused by
       provenance, so a corrupt kind can never promote a typed figure either. */
    const disguised = quota({
      provider_id: 'higgsfield-plan', display_name: 'Higgsfield Plan', remaining_percent: 90,
      details_json: '{"window":"Credits","manual":true,"reported_at":"2026-11-20T09:00:00Z"}',
    });
    const guarded = renderSummary(summary, { snapshots: [disguised] }).value;
    expect(guarded).not.toContain('data-target="higgsfield-plan"');
    expect(guarded).not.toContain('Best quota now');

    /* A manual plan alone answers with the account reading, never a live claim. */
    const solo = renderSummary(summary, { snapshots: [manual] }).value;
    expect(solo).not.toContain('Best quota now');
    expect(solo).not.toContain('reveal-account');
    expect(solo).toContain('Account readings');
  });

  it('escapes an account id in the summary target and keeps it parseable', () => {
    const id = 'codex:"><script>x</script>';
    const hostile = quota({ provider_id: id, remaining_percent: 40 });
    const html = renderSummary(summary, { snapshots: [hostile] }).value;
    /* The raw markup never breaks out of the attribute or injects a tag. */
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('data-target="codex:"><script>');
    expect(html).toContain('data-target="codex:&quot;&gt;&lt;script&gt;');
  });
});
