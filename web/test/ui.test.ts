import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { html, escapeHtml, cls } from '../app/src/lib/html';
import { money, percent, relativeTime, resetCountdown, sourceLabel, providerName } from '../app/src/lib/format';
import { detailRows, renderProviderCard, remainingPercent, renderProviderList } from '../app/src/ui/components/provider-card';
import { renderGate } from '../app/src/ui/components/gate';
import { renderSummary } from '../app/src/ui/components/summary';
import { defaultSettingsState, renderSettings } from '../app/src/ui/components/settings';
import { EMPTY_FORM, defaultsForKind, parseForm, renderVaultForm } from '../app/src/ui/components/vault-form';
import { renderTopbar } from '../app/src/ui/components/topbar';
import { renderSecretDialog } from '../app/src/ui/components/secrets-dialog';
import type { DashboardSummary, Snapshot, VaultEntry } from '../app/src/lib/types';

const snapshot = (overrides: Partial<Snapshot> = {}): Snapshot => ({
  provider_id: 'openai',
  display_name: 'OpenAI',
  source: 'cloud',
  status: 'ok',
  primary_label: null,
  remaining_usd: 66.4,
  limit_usd: 100,
  remaining_percent: 66.4,
  reset_at: null,
  details_json: null,
  updated_at: '2025-11-29T12:00:00.000Z',
  ...overrides,
});

const str = (value: { toString(): string }): string => value.toString();

describe('html escaping', () => {
  it('escapes untrusted interpolations', () => {
    const out = str(html`<p>${'<script>alert(1)</script>'}</p>`);
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
  });

  it('escapes attribute-breaking quotes and ampersands', () => {
    expect(escapeHtml(`a"b'c&d<e>`)).toBe('a&quot;b&#39;c&amp;d&lt;e&gt;');
  });

  it('joins class names and drops falsy values', () => {
    expect(cls('a', false, null, 'b', undefined)).toBe('a b');
  });
});

describe('formatting', () => {
  it('formats money with two decimals and clamps negatives', () => {
    expect(money(12.4)).toBe('$12.40');
    expect(money(0)).toBe('$0.00');
    expect(money(-5)).toBe('$0.00');
    expect(money(null)).toBe('—');
  });

  it('formats percentages without exceeding 100', () => {
    expect(percent(66.44)).toBe('66.4%');
    expect(percent(18)).toBe('18%');
    expect(percent(50)).toBe('50%');
    expect(percent(100)).toBe('100%');
    expect(percent(150)).toBe('100%');
    expect(percent(0)).toBe('0%');
    expect(percent(null)).toBe('—');
  });

  it('renders reset countdowns for every horizon', () => {
    const now = Date.parse('2025-11-29T12:00:00.000Z');
    expect(resetCountdown('2025-12-02T16:00:00.000Z', now)).toBe('Resets in 3d 4h');
    expect(resetCountdown('2025-11-29T14:30:00.000Z', now)).toBe('Resets in 2h 30m');
    expect(resetCountdown('2025-11-29T12:20:00.000Z', now)).toBe('Resets in 20m');
    expect(resetCountdown('2025-11-29T11:00:00.000Z', now)).toBe('Resets now');
    expect(resetCountdown(null, now)).toBe('No reset scheduled');
  });

  it('renders relative timestamps', () => {
    const now = Date.parse('2025-11-29T12:00:00.000Z');
    expect(relativeTime('2025-11-29T11:58:00.000Z', now)).toBe('2m ago');
    expect(relativeTime('2025-11-29T09:00:00.000Z', now)).toBe('3h ago');
    expect(relativeTime('2025-11-26T12:00:00.000Z', now)).toBe('3d ago');
    expect(relativeTime(null, now)).toBe('Never');
  });

  it('falls back to a readable provider name', () => {
    expect(providerName('', 'my-cool_provider')).toBe('My Cool Provider');
    expect(providerName('  ', 'claude')).toBe('Claude');
    expect(providerName('Refuseless', 'x')).toBe('Refuseless');
  });

  it('labels sources and errors', () => {
    expect(sourceLabel('mac', 'ok')).toBe('Mac Live');
    expect(sourceLabel('cloud', 'ok')).toBe('Cloud');
    expect(sourceLabel('cloud', 'stale')).toBe('Stale');
    expect(sourceLabel('mac', 'error')).toBe('Error');
  });
});

describe('provider card', () => {
  it('derives percent when the server omits it', () => {
    expect(remainingPercent(snapshot({ remaining_percent: null }))).toBeCloseTo(66.4);
    expect(remainingPercent(snapshot({ remaining_usd: null, limit_usd: null, remaining_percent: null }))).toBeNull();
  });

  it('renders an accessible progress bar and money rows', () => {
    const out = str(renderProviderCard(snapshot(), 0, false));
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="66"');
    expect(out).toContain('aria-valuetext="66.4% remaining"');
    expect(out).toContain('$66.40');
    expect(out).toContain('66.4% left');
    expect(out).toContain('badge badge-cloud');
    expect(out).toContain('aria-labelledby="provider-name-0"');
  });

  it('marks low and critical bars', () => {
    expect(str(renderProviderCard(snapshot({ remaining_percent: 25 }), 0, false))).toContain('is-low');
    expect(str(renderProviderCard(snapshot({ remaining_percent: 4 }), 0, false))).toContain('is-critical');
  });

  it('surfaces error state with a warning notice', () => {
    const out = str(renderProviderCard(snapshot({ status: 'error', remaining_usd: null }), 0, false));
    expect(out).toContain('badge badge-error');
    expect(out).toContain('Last refresh failed');
  });

  it('toggles the details panel with aria-expanded and hidden', () => {
    const closed = str(renderProviderCard(snapshot(), 0, false));
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('aria-controls="provider-details-0"');
    expect(closed).toContain('hidden');
    const open = str(renderProviderCard(snapshot(), 0, true));
    expect(open).toContain('aria-expanded="true"');
    expect(open).not.toMatch(/id="provider-details-0"\s+hidden/);
  });

  it('renders primary labels when no money is present', () => {
    const out = str(
      renderProviderCard(snapshot({ remaining_usd: null, limit_usd: null, remaining_percent: null, primary_label: '87% used' }), 0, false),
    );
    expect(out).toContain('87% used');
    expect(out).not.toContain('role="progressbar"');
  });

  it('escapes provider names', () => {
    const out = str(renderProviderCard(snapshot({ display_name: '<img src=x onerror=alert(1)>' }), 0, false));
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img');
  });

  it('flattens details_json into readable rows', () => {
    expect(detailRows('{"spent":30.5,"keySpent":20,"ok":true,"none":null}')).toEqual([
      { key: 'Spent', value: '30.50' },
      { key: 'Key Spent', value: '20' },
      { key: 'Ok', value: 'Yes' },
      { key: 'None', value: '—' },
    ]);
    expect(detailRows(null)).toEqual([]);
    expect(detailRows('not json')).toEqual([{ key: 'Details', value: 'not json' }]);
  });

  it('shows an empty state when no providers are tracked', () => {
    const out = str(renderProviderList([], new Set()));
    expect(out).toContain('No providers yet');
  });
});

describe('summary and gate', () => {
  const summary: DashboardSummary = {
    total_remaining_usd: 1234.5,
    active_providers: 2,
    last_mac_sync_at: '2025-11-29T11:58:00.000Z',
    last_cloud_refresh_at: null,
  };

  it('renders totals, provider count and sync times', () => {
    const out = str(renderSummary(summary, false, Date.parse('2025-11-29T12:00:00.000Z')));
    expect(out).toContain('$1,234.50');
    expect(out).toContain('active providers');
    expect(out).toContain('Mac sync 2m ago');
    expect(out).toContain('Cloud Never');
    expect(out).toContain('data-action="refresh"');
  });

  it('disables refresh while busy', () => {
    const out = str(renderSummary(summary, true));
    expect(out).toContain('disabled aria-busy="true"');
    expect(out).toContain('Refreshing');
  });

  it('points the gate button at the GitHub OAuth route', () => {
    const out = str(renderGate(null));
    expect(out).toContain('href="/api/auth/github"');
    expect(out).toContain('Restricted to <strong>derrick-ships</strong>');
    expect(out).toContain('Sign in with GitHub');
  });

  it('shows a gate error inside an alert region', () => {
    const out = str(renderGate('Session expired.'));
    expect(out).toContain('role="alert"');
    expect(out).toContain('Session expired.');
  });

  it('labels theme and settings toggles', () => {
    const out = str(renderTopbar({ theme: 'dark', view: 'dashboard' }));
    expect(out).toContain('aria-label="Switch to light theme"');
    expect(out).toContain('aria-label="Open settings"');
  });
});

describe('vault form', () => {
  const state = (kind: 'openai_budget' | 'api_key' | 'custom_endpoint', values: Record<string, string>) => ({
    ...EMPTY_FORM,
    kind,
    values,
  });

  it('starts with sensible defaults for each kind', () => {
    expect(defaultsForKind('openai_budget')).toMatchObject({ providerId: 'openai', monthlyBudgetUSD: '100' });
    expect(defaultsForKind('api_key')).toMatchObject({ providerId: 'refuseless' });
    expect(defaultsForKind('custom_endpoint')).toMatchObject({ authHeader: 'Authorization', authPrefix: 'Bearer' });
  });

  it('builds a valid OpenAI budget payload', () => {
    const parsed = parseForm(
      state('openai_budget', { providerId: 'openai', label: 'OpenAI', monthlyBudgetUSD: '100', resetDayOfMonth: '31', adminApiKey: 'sk-admin-1' }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.body.kind).toBe('openai_budget');
      expect(parsed.body.config).toEqual({ monthlyBudgetUSD: 100, resetDayOfMonth: 31, adminApiKey: 'sk-admin-1' });
    }
  });

  it('requires the secret again on edit because it is never returned', () => {
    const editing = { ...state('api_key', { providerId: 'refuseless', label: 'Refuseless.com', secret: '' }), id: 'refuseless-1' };
    const parsed = parseForm(editing);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.field).toBe('secret');
    expect(parseForm({ ...editing, values: { ...editing.values, secret: 'sk-live' } }).ok).toBe(true);
  });

  it('rejects out-of-range reset days and empty budgets', () => {
    const bad = parseForm(state('openai_budget', { providerId: 'openai', label: 'OpenAI', monthlyBudgetUSD: '0', resetDayOfMonth: '32', adminApiKey: 'k' }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.field).toBe('monthlyBudgetUSD');
  });

  it('requires an https endpoint with a remaining path', () => {
    const insecure = parseForm(
      state('custom_endpoint', { providerId: 'c', label: 'C', url: 'http://example.com', remainingPath: 'a.b', secret: 's' }),
    );
    expect(insecure.ok).toBe(false);
    const ok = parseForm(
      state('custom_endpoint', { providerId: 'c', label: 'C', url: 'https://example.com/u', remainingPath: 'a.b', secret: 's', limitPath: 'a.t' }),
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.body.config).toMatchObject({ url: 'https://example.com/u', remainingPath: 'a.b', limitPath: 'a.t', secret: 's' });
  });

  it('renders labelled inputs and a segmented control', () => {
    const out = str(renderVaultForm(state('openai_budget', defaultsForKind('openai_budget'))));
    expect(out).toContain('role="group" aria-label="Entry type"');
    expect(out).toContain('for="field-monthlyBudgetUSD"');
    expect(out).toContain('aria-required="true"');
    expect(out).toContain('type="password"');
    expect(out).toContain('aria-pressed="true"');
  });
});

describe('settings view', () => {
  const entry: VaultEntry = {
    id: 'openai',
    provider_id: 'openai',
    label: 'OpenAI',
    kind: 'openai_budget',
    updated_at: '2025-11-29T12:00:00.000Z',
    configured: true,
    monthlyBudgetUSD: 100,
    resetDayOfMonth: 31,
  };

  it('lists vault entries with accessible action labels', () => {
    const out = str(
      renderSettings({ ...defaultSettingsState(), entries: [entry], login: 'derrick-ships' }),
    );
    expect(out).toContain('OpenAI');
    expect(out).toContain('resets day 31');
    expect(out).toContain('aria-label="Edit OpenAI"');
    expect(out).toContain('aria-label="Delete OpenAI"');
    expect(out).toContain('data-action="add-entry"');
  });

  it('warns when a vault entry cannot be decrypted and keeps delete/edit actions', () => {
    const broken: VaultEntry = { ...entry, configured: false, decrypt_error: true };
    const out = str(renderSettings({ ...defaultSettingsState(), entries: [broken] }));
    expect(out).toContain('Could not decrypt');
    expect(out).toContain('re-enter secret');
    expect(out).toContain('role="alert"');
    expect(out).toContain('data-action="edit-entry"');
    expect(out).toContain('data-action="delete-entry"');
    expect(out).toContain('aria-label="Delete OpenAI"');
    expect(str(renderSettings({ ...defaultSettingsState(), entries: [entry] }))).not.toContain('Could not decrypt');
  });

  it('renders device token rows with last-seen and revoke controls', () => {
    const out = str(
      renderSettings({
        ...defaultSettingsState(),
        tokens: [{ id: 't1', name: 'MacBook', last_seen_at: null, created_at: '2025-11-29T12:00:00.000Z' }],
      }),
    );
    expect(out).toContain('MacBook');
    expect(out).toContain('never used');
    expect(out).toContain('aria-label="Revoke token MacBook"');
    expect(out).toContain('data-form="token"');
  });

  it('shows the empty vault state and sign-out control', () => {
    const out = str(renderSettings(defaultSettingsState()));
    expect(out).toContain('Vault is empty');
    expect(out).toContain('data-action="logout"');
  });

  it('shows the token once with a copy control', () => {
    const out = str(renderSecretDialog('tok_abc123', false));
    expect(out).toContain('tok_abc123');
    expect(out).toContain('shown only once');
    expect(out).toContain('data-action="copy-token"');
    expect(str(renderSecretDialog('tok_abc123', true))).toContain('Copied');
  });
});

describe('PWA assets', () => {
  it('declares a standalone manifest with icons', () => {
    const manifest = JSON.parse(readFileSync('app/public/manifest.webmanifest', 'utf8'));
    expect(manifest.name).toBe('CodexBar');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons.some((icon: { purpose?: string }) => icon.purpose === 'maskable')).toBe(true);
  });

  it('caches the shell and uses network-first for the API', () => {
    const sw = readFileSync('app/public/sw.js', 'utf8');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain('caches.match');
    expect(sw).toContain('skipWaiting');
  });

  it('includes iOS standalone meta tags', () => {
    const index = readFileSync('app/index.html', 'utf8');
    expect(index).toContain('apple-mobile-web-app-capable');
    expect(index).toContain('apple-touch-icon');
    expect(index).toContain('rel="manifest"');
    expect(index).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });
});

describe('UI source hygiene', () => {
  const files = [
    'app/src/main.ts',
    'app/src/lib/html.ts',
    'app/src/lib/format.ts',
    'app/src/lib/icons.ts',
    'app/src/ui/styles.css',
    'app/src/ui/components/topbar.ts',
    'app/src/ui/components/gate.ts',
    'app/src/ui/components/summary.ts',
    'app/src/ui/components/provider-card.ts',
    'app/src/ui/components/settings.ts',
    'app/src/ui/components/vault-form.ts',
    'app/src/ui/components/secrets-dialog.ts',
  ];

  it.each(files)('%s ships no emoji', (file) => {
    const text = readFileSync(file, 'utf8');
    expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F0FF}\u{2600}-\u{27BF}\u{FE0F}]/u);
  });
});
