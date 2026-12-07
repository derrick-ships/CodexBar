import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../app/src/lib/types';
import { readDashboardLayout } from '../app/src/lib/dashboard-layout';
import { quotaPools, readiness, renderProviderCard, renderProviderList } from '../app/src/ui/components/provider-card';

function antigravity(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id: 'antigravity',
    display_name: 'Antigravity · derricksernadirector',
    source: 'mac',
    status: 'ok',
    measurement_kind: 'quota',
    currency: null,
    remaining_usd: null,
    limit_usd: null,
    remaining_percent: 97,
    primary_label: '97% left',
    reset_at: '2026-12-07T22:22:06.000Z',
    updated_at: '2026-12-07T17:25:00.000Z',
    last_success_at: '2026-12-07T17:25:00.000Z',
    details_json: JSON.stringify({
      source: 'agy',
      account_email: 'derricksernadirector@gmail.com',
      window: 'Gemini Models · 5-hour',
      groups: [
        {
          id: 'gemini-weekly',
          group: 'Gemini Models',
          window: 'weekly',
          remaining_percent: 99,
          reset_at: '2026-12-14T17:22:06.000Z',
        },
        {
          id: 'gemini-5h',
          group: 'Gemini Models',
          window: '5h',
          remaining_percent: 97,
          reset_at: '2026-12-07T22:22:06.000Z',
        },
        {
          id: '3p-weekly',
          group: 'Claude and GPT models',
          window: 'weekly',
          remaining_percent: 0,
          reset_at: '2026-12-10T12:50:55.000Z',
        },
        {
          id: '3p-5h',
          group: 'Claude and GPT models',
          window: '5h',
          remaining_percent: null,
          disabled: true,
        },
      ],
    }),
    ...overrides,
  };
}

afterEach(() => vi.useRealTimers());

describe('multi-group quota pools', () => {
  it('renders separate Gemini Models and Claude and GPT models meters with 5-hour before Weekly and distinct accents', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-07T17:25:00.000Z'));
    const card = renderProviderCard(antigravity(), 0, false).value;

    expect(card).toContain('class="quota-pools"');
    expect(card).toContain('--pool-accent:#4285F4');
    expect(card).toContain('--pool-accent:#D97757');
    expect(card).toContain('Gemini Models');
    expect(card).toContain('Claude and GPT models');
    expect(card.indexOf('Gemini Models')).toBeLessThan(card.indexOf('Claude and GPT models'));

    // Within Gemini Models, 5-hour comes before Weekly even if input had weekly first.
    const geminiStart = card.indexOf('Gemini Models');
    const claudeStart = card.indexOf('Claude and GPT models');
    const geminiSection = card.slice(geminiStart, claudeStart);
    expect(geminiSection.indexOf('5-hour')).toBeLessThan(geminiSection.indexOf('Weekly'));
    expect(geminiSection).toContain('97% left');
    expect(geminiSection).toContain('99% left');
    expect(geminiSection).toContain('Resets in 4h');
    expect(geminiSection).toContain('Resets in 6d');
    expect(geminiSection).toContain('aria-label="Antigravity derricksernadirector Gemini Models 5-hour"');
    expect(geminiSection).toContain('aria-valuetext="97% remaining, resets in 4h"');
  });

  it('renders disabled 5h window as Disabled while keeping Gemini usable on the account', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-07T17:25:00.000Z'));
    const snap = antigravity({ remaining_percent: 0 });
    expect(readiness(snap, 0)).toBe('usable');

    const card = renderProviderCard(snap, 0, false).value;
    expect(card).toContain('data-readiness="usable"');
    expect(card).toContain('data-disabled');
    expect(card).toContain('>Disabled<');
    expect(card).toContain('aria-valuenow="0"');
    expect(card).toContain('style="width:0%"');
    expect(card).toContain('aria-valuetext="Disabled while weekly limit is exhausted"');
    expect(card).toContain('97% left');
  });

  it('marks readiness exhausted only when every active pool is exhausted', () => {
    const spent = antigravity({
      remaining_percent: 0,
      details_json: JSON.stringify({
        groups: [
          { id: 'gemini-5h', group: 'Gemini Models', window: '5h', remaining_percent: 0 },
          { id: '3p-weekly', group: 'Claude and GPT models', window: 'weekly', remaining_percent: 0 },
          { id: '3p-5h', group: 'Claude and GPT models', window: '5h', remaining_percent: null, disabled: true },
        ],
      }),
    });
    expect(readiness(spent, 0)).toBe('exhausted');
    expect(renderProviderCard(spent, 0, false).value).toContain('data-readiness="exhausted"');
  });

  it('drops epoch-0 1970-01-01T00:00:00Z resets and never shows Resets now for unused buckets', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-07T17:25:00.000Z'));
    const unused = antigravity({
      remaining_percent: 100,
      reset_at: null,
      details_json: JSON.stringify({
        groups: [
          { id: 'gemini-5h', group: 'Gemini Models', window: '5h', remaining_percent: 100, reset_at: '1970-01-01T00:00:00Z' },
          { id: '3p-5h', group: 'Claude and GPT models', window: '5h', remaining_percent: 100, reset_at: '1970-01-01T00:00:00Z' },
        ],
      }),
    });
    const pools = quotaPools(unused);
    expect(pools[0]?.windows[0]?.reset_at).toBeNull();
    expect(pools[1]?.windows[0]?.reset_at).toBeNull();
    const card = renderProviderCard(unused, 0, false).value;
    expect(card).not.toContain('Resets now');
    expect(card).not.toContain('No reset');
  });

  it('shows verified account_email, lets browser-local email override it, and escapes untrusted values', () => {
    const fromSnapshot = renderProviderCard(antigravity(), 0, false).value;
    expect(fromSnapshot).toContain('class="account-email" data-account-email>derricksernadirector@gmail.com<');

    const overridden = renderProviderCard(antigravity(), 0, false, false, [], false, 'override@example.com').value;
    expect(overridden).toContain('data-account-email>override@example.com<');
    expect(overridden).not.toContain('derricksernadirector@gmail.com');

    const hostile = antigravity({
      details_json: JSON.stringify({
        account_email: 'bad"@example.com',
        groups: [
          { id: 'g-1', group: '<b>Gemini</b>', window: '<script>x</script>', remaining_percent: 50 },
          { id: 'c-1', group: 'Claude & GPT', window: 'weekly', remaining_percent: 40 },
        ],
      }),
    });
    const escaped = renderProviderCard(hostile, 0, false).value;
    expect(escaped).not.toContain('<script>');
    expect(escaped).not.toContain('<b>Gemini</b>');
    expect(escaped).toContain('&lt;b&gt;Gemini&lt;/b&gt;');
    expect(escaped).toContain('&lt;script&gt;x&lt;/script&gt;');
  });

  it('groups multiple Antigravity accounts into a carousel and hides raw Groups JSON in details', () => {
    const first = antigravity();
    const second = antigravity({
      provider_id: 'antigravity:derrickserna-ca',
      display_name: 'Antigravity · derrickserna.ca',
      details_json: JSON.stringify({
        source: 'agy',
        account_email: 'derrickserna.ca@gmail.com',
        groups: [
          { id: 'gemini-5h', group: 'Gemini Models', window: '5h', remaining_percent: 100 },
          { id: '3p-5h', group: 'Claude and GPT models', window: '5h', remaining_percent: 100 },
        ],
      }),
    });
    const list = renderProviderList([first, second], new Set([first.provider_id]), false, readDashboardLayout(null)).value;
    expect(list).toContain('aria-label="Antigravity accounts, 1 of 2"');
    expect(list).toContain('aria-label="Next Antigravity account"');
    expect(list).toContain('derricksernadirector@gmail.com');

    const expanded = renderProviderCard(first, 0, true).value;
    const detailsStart = expanded.indexOf('<div class="details"');
    const detailsSlice = expanded.slice(detailsStart);
    expect(detailsSlice).not.toContain('<dt>Groups</dt>');
    expect(detailsSlice).not.toContain('<dt>Account email</dt>');
    expect(detailsSlice).toContain('<dt>Source</dt>');
  });

  it('preserves historical Last known observation and disparity reset on retained/offline multi-pool cards', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-07T19:25:00.000Z'));
    const retained = antigravity({ status: 'stale' });
    const card = renderProviderCard(retained, 0, false).value;
    expect(card).toContain('data-retained');
    expect(card).toContain('data-card-observation>Last known · 2h ago<');
    expect(card).toContain('Resets 4h after reading');
    expect(card).toContain('aria-valuetext="Previously reported, 97% remaining, resets 4h after reading"');

    const offline = renderProviderCard(antigravity(), 0, false, true).value;
    expect(offline).toContain('data-offline');
    expect(offline).toContain('Last known · 2h ago');
  });

  it('keeps multi-pool layout containers constrained so narrow mobile cards never overflow', () => {
    const css = readFileSync('app/src/ui/styles.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const blockFor = (selector: string): string => {
      for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = match[1].split(',').map((s) => s.trim());
        if (selectors.includes(selector)) return `{${match[2]}}`;
      }
      throw new Error(`no rule found for ${selector}`);
    };
    for (const selector of ['.quota-pools', '.quota-pool', '.quota-window', '.quota-window-row']) {
      const rule = blockFor(selector);
      expect(rule, selector).toContain('min-width: 0');
      expect(rule, selector).toContain('max-width: 100%');
      expect(rule, selector).toContain('box-sizing: border-box');
    }
  });
});
