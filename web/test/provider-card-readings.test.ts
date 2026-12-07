import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../app/src/lib/types';
import { limitLabel, renderCardActions, renderProviderCard, renderProviderList } from '../app/src/ui/components/provider-card';

function account(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id: 'openai:work', display_name: 'OpenAI · Editorial',
    source: 'cloud', status: 'ok', measurement_kind: 'balance', currency: 'USD',
    remaining_usd: 108, limit_usd: 250, remaining_percent: 43.2, primary_label: null,
    reset_at: '2026-06-05T11:00:00Z', updated_at: '2026-06-05T12:00:00Z',
    last_success_at: '2026-06-05T10:00:00Z', details_json: null, ...overrides,
  };
}

afterEach(() => vi.useRealTimers());

describe('retained account readings', () => {
  it.each(['error', 'stale'] as const)('puts the age at the retained amount for a %s card', status => {
    vi.useFakeTimers().setSystemTime(new Date('2026-06-05T12:00:00Z'));
    const card = renderProviderCard(account({ status }), 0, false).value;
    expect(card).toMatch(/data-card-observation>Last known · 2h ago<\/span>\s*<span class="hero metric">\$108\.00/);
    expect(card).toContain('data-retained');
    expect(card).toContain('aria-valuetext="Previously reported, 43.2% remaining"');
    /* The reset is measured from the reading that produced it, never from now:
       the reading was 2h before a reset 1h earlier, so the reset already passed
       relative to the observation and only the clock label survives. */
    expect(card).toContain('data-card-reset');
    expect(card).not.toContain('Resets now');
  });

  it('keeps an initial failure distinct from a zero balance and a legacy reading of unknown age', () => {
    const never = renderProviderCard(account({ status: 'error', last_success_at: null }), 0, true).value;
    expect(never).toContain('No reading');
    expect(never).not.toContain('$108');
    expect(never).not.toContain('role="progressbar"');
    const exhausted = renderProviderCard(account({ status: 'stale', remaining_usd: 0, remaining_percent: 0 }), 0, false).value;
    expect(exhausted).toContain('$0.00');
    expect(exhausted).toContain('Last known');
    const legacy = renderProviderCard(account({ status: 'error', last_success_at: undefined }), 0, false).value;
    expect(legacy).toContain('Unverified · age unknown');
    expect(legacy).not.toContain('Last known');
  });

  it('treats a cached successful snapshot as historical offline and current after reconnection', () => {
    const snapshots = [account()];
    const offline = renderProviderList(snapshots, new Set(), true).value;
    expect(offline).toContain('Last known');
    expect(offline).toContain('data-offline');
    const live = renderProviderList(snapshots, new Set()).value;
    expect(live).not.toContain('Last known');
    expect(live).not.toContain('data-retained');
    expect(live).toContain('aria-valuetext="43.2% remaining"');
  });

  it('keeps a secondary legacy percentage out of the label for an old balance', () => {
    const card = renderProviderCard(account({ status: 'error', measurement_kind: undefined }), 0, false).value;
    expect(card).toContain('class="limit-label">Remaining<');
    expect(card).not.toContain('43.2% left');
    expect(card).toContain('aria-valuetext="Previously reported, 43.2% remaining"');
  });

  it('keeps small positive quotas distinguishable from zero for visual and accessible readings', () => {
    const plan = account({ measurement_kind: 'quota', remaining_percent: 0.01, remaining_usd: null, limit_usd: null });
    const small = renderProviderCard(plan, 0, false).value;
    expect(small).toContain('>Less than 0.1% left<');
    expect(small).toContain('aria-valuenow="0.01"');
    expect(small).toContain('aria-valuetext="Less than 0.1% remaining"');
    const empty = renderProviderCard({ ...plan, remaining_percent: 0 }, 0, false).value;
    expect(empty).toContain('>0% left<');
    expect(empty).toContain('aria-valuenow="0"');
  });
});

describe('account and quota names', () => {
  it('uses the visible cloud and native account names for each action and gauge', () => {
    for (const separator of [' · ', ' — ']) {
      const visible = renderProviderCard(account({ display_name: `OpenAI${separator}Editorial` }), 0, true).value;
      expect(visible).toContain('aria-label="Remove OpenAI Editorial"');
      expect(visible).toContain('aria-label="Update credentials for OpenAI Editorial"');
      expect(visible).toContain('aria-label="OpenAI Editorial balance"');
    }
    for (const slug of ['work', 'personal']) {
      const standalone = renderCardActions(`openai:${slug}`).value;
      expect(standalone.toLowerCase()).toContain(`aria-label="remove openai ${slug}"`);
    }
  });

  it('names a reported native quota window without repeating a percentage', () => {
    const plan = account({ measurement_kind: 'quota', remaining_usd: null, limit_usd: null, primary_label: '7 days' });
    expect(limitLabel(plan)).toBe('7 days');
    expect(limitLabel({ ...plan, primary_label: '43% left' })).toBe('Remaining');
  });
});
