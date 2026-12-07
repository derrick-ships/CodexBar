import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../app/src/lib/types';
import { cardLimitKind, cardRetryAt, cardRetryLine, cardObservation, renderProviderCard } from '../app/src/ui/components/provider-card';

function limited(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id: 'openai:work', display_name: 'OpenAI API · Work',
    source: 'cloud', status: 'error', measurement_kind: 'budget_headroom', currency: 'USD',
    remaining_usd: 57.5, limit_usd: 100, remaining_percent: 57.5, primary_label: null,
    reset_at: '2026-06-05T11:00:00Z', updated_at: '2026-06-05T12:00:00Z',
    last_success_at: '2026-06-05T10:00:00Z',
    details_json: JSON.stringify({
      error: 'OpenAI rate limit — retrying automatically',
      rate_limited: 'throttled',
      retry_at: '2026-06-05T12:10:00Z',
    }),
    ...overrides,
  };
}

afterEach(() => vi.useRealTimers());

describe('rate-limited card status', () => {
  it('reads a scheduled retry as Limited, not a bare Error, and keeps the verified balance', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-06-05T12:00:00Z'));
    const card = renderProviderCard(limited(), 0, false).value;
    expect(card).toContain('data-status="error"');
    expect(card).toContain('data-limit="throttled"');
    expect(card).toContain('>Limited<');
    expect(card).not.toContain('>Error<');
    /* The verified last-known balance is retained, never blanked by a 429. */
    expect(card).toContain('$57.50');
    expect(card).toContain('data-card-retry>Retrying in 10m</span>');
  });

  it('names a quota limit differently from throttling and tells the user what to do', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-06-05T12:00:00Z'));
    const quota = limited({
      details_json: JSON.stringify({
        error: 'OpenAI quota or billing limit reached — add credits or raise the organization limit',
        rate_limited: 'quota',
        retry_at: '2026-06-05T12:30:00Z',
      }),
    });
    expect(cardLimitKind(quota)).toBe('quota');
    const card = renderProviderCard(quota, 0, true).value;
    expect(card).toContain('data-limit="quota"');
    expect(card).toContain('add credits or raise the organization limit');
    expect(card).toContain('Quota limit');
    expect(card).toContain('Retrying in 30m');
  });

  it('distinguishes a scheduled retry from an ordinary stale reading', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-06-05T12:00:00Z'));
    const ordinary = limited({ details_json: JSON.stringify({ error: 'provider failed (500)' }) });
    expect(cardLimitKind(ordinary)).toBeNull();
    expect(cardRetryAt(ordinary)).toBeNull();
    expect(cardRetryLine(ordinary)).toBeNull();
    const card = renderProviderCard(ordinary, 0, false).value;
    expect(card).toContain('>Error<');
    expect(card).not.toContain('data-card-retry');
    expect(card).toContain('Last known · 2h ago');
  });

  it('reads "Retry now" once the persisted retry time passes, and tolerates a bad hint', () => {
    expect(cardRetryLine(limited(), Date.parse('2026-06-05T12:10:00Z'))).toBe('Retry now');
    expect(cardRetryLine(limited({ details_json: JSON.stringify({ rate_limited: 'throttled', retry_at: 'not-a-date' }) }))).toBeNull();
    expect(cardRetryAt(limited({ details_json: '{"retry_at":42}' }))).toBeNull();
  });

  it('keeps the retained-reading observation while it waits to retry', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-06-05T12:00:00Z'));
    expect(cardObservation(limited())).toBe('Last known · 2h ago');
  });
});
