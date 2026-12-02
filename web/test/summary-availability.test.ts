import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardSummary, Snapshot } from '../app/src/lib/types';
import { renderSummary } from '../app/src/ui/components/summary';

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

  it('identifies a named account with current quota and shows the binding window and reset', () => {
    const html = renderSummary(summary, { snapshots: [quota({remaining_percent: 0}), quota({
      provider_id: 'codex:personal', display_name: 'ChatGPT · Personal', remaining_percent: 28,
    })] }).value;
    expect(html).toContain('1 account has quota');
    expect(html).toContain('1 account out of quota');
    expect(html).toContain('2 reporting');
    expect(html).toContain('Personal');
    expect(html).toContain('Weekly limit · 28% left · Resets');
    expect(html).not.toContain('balance');
  });

  it('keeps verified USD visible after the quota reading on a mixed dashboard', () => {
    const html = renderSummary({ ...summary, total_remaining_usd: 12, verified_usd_accounts: 1 }, {
      snapshots: [quota({remaining_percent: 0}), quota({measurement_kind: 'balance', remaining_usd: 12, currency: 'USD'})],
    }).value;
    expect(html).toContain('1 account out of quota');
    expect(html.indexOf('0% left')).toBeLessThan(html.indexOf('$12.00 verified USD balance'));
    expect(html).not.toContain('has quota');
  });

  it('excludes failures, stale, malformed, missing and already-reset readings from availability counts', () => {
    const cases: Partial<Snapshot>[] = [
      {status: 'error'}, {status: 'stale'}, {remaining_percent: null}, {remaining_percent: -1},
      {remaining_percent: 102}, {remaining_percent: Number.NaN}, {last_success_at: null}, {reset_at: now},
    ];
    const html = renderSummary(summary, {snapshots: cases.map(quota)}).value;
    expect(html).toContain('Quota unconfirmed');
    expect(html).not.toMatch(/has quota|out of quota|% left/);
  });

  it('keeps unknown accounts out of the count when some quota is measured', () => {
    const html = renderSummary(summary, {snapshots: [quota(), quota({status: 'error'})]}).value;
    expect(html).toContain('1 account has quota');
    expect(html).toContain('1 account with unconfirmed quota');
  });

  it('keeps cached and offline balances historical and suppresses current availability claims', () => {
    for (const context of [{offline: true}, {cached: true}]) {
      const html = renderSummary({...summary, total_remaining_usd: 45, verified_usd_accounts: 1},
        {...context, snapshots: [quota()]}).value;
      expect(html).toContain('Availability unconfirmed');
      expect(html).toContain('$45.00 last known USD balance');
      expect(html).not.toMatch(/has quota|reporting|verified USD/);
    }
  });

  it('never counts untyped, estimated, or configured amounts as quota or verified cash', () => {
    for (const kind of [undefined, 'unknown', 'budget_headroom', 'configured', 'credits'] as const) {
      const html = renderSummary({...summary, total_remaining_usd: 280, verified_usd_accounts: undefined},
        {snapshots: [quota({measurement_kind: kind, remaining_usd: 280})]}).value;
      expect(html).toContain('Account readings');
      expect(html).not.toMatch(/has quota|USD|\$280/);
    }
  });
});
