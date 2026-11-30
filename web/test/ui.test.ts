import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { html, escapeHtml, cls } from '../app/src/lib/html';
import { money, percent, relativeTime, resetCountdown, resetPill, providerName } from '../app/src/lib/format';
import { brandFor, providerKey, providerMark } from '../app/src/lib/providers';
import { detailRows, renderProviderCard, remainingPercent, renderProviderList } from '../app/src/ui/components/provider-card';
import { renderGate } from '../app/src/ui/components/gate';
import { renderSummary } from '../app/src/ui/components/summary';
import { defaultSettingsState, renderSettings } from '../app/src/ui/components/settings';
import {
  TEMPLATES,
  parseTemplateForm,
  renderTemplateForm,
  renderTemplateGrid,
  templateById,
  templateFormFor,
} from '../app/src/ui/components/templates';
import { renderTopbar } from '../app/src/ui/components/topbar';
import { renderSecretDialog } from '../app/src/ui/components/secrets-dialog';
import {
  DASH_CACHE_KEY,
  clearDashboardCache,
  readDashboardCache,
  readTheme,
  writeDashboardCache,
  writeTheme,
  type StorageLike,
} from '../app/src/lib/cache';
import { logo } from '../app/src/lib/icons';
import type { DashboardResponse, DashboardSummary, Snapshot, VaultEntry } from '../app/src/lib/types';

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

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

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
    expect(percent(150)).toBe('100%');
    expect(percent(null)).toBe('—');
  });

  it('renders reset countdowns for every horizon', () => {
    const now = Date.parse('2025-11-29T12:00:00.000Z');
    expect(resetCountdown('2025-12-02T16:00:00.000Z', now)).toBe('Resets in 3d 4h');
    expect(resetCountdown(null, now)).toBe('No reset scheduled');
  });

  it('renders compact reset pills', () => {
    const now = Date.parse('2025-11-29T12:00:00.000Z');
    expect(resetPill('2025-12-04T12:00:00.000Z', now)).toBe('5d');
    expect(resetPill('2025-11-30T00:00:00.000Z', now)).toBe('12h');
    expect(resetPill('2025-11-29T12:20:00.000Z', now)).toBe('20m');
    expect(resetPill(null, now)).toBeNull();
  });

  it('renders relative timestamps', () => {
    const now = Date.parse('2025-11-29T12:00:00.000Z');
    expect(relativeTime('2025-11-29T11:58:00.000Z', now)).toBe('2m ago');
    expect(relativeTime(null, now)).toBe('Never');
  });

  it('falls back to a readable provider name', () => {
    expect(providerName('', 'my-cool_provider')).toBe('My Cool Provider');
    expect(providerName('Refuseless', 'x')).toBe('Refuseless');
  });
});

describe('provider branding', () => {
  it('maps provider ids (and aliases) to brand keys', () => {
    expect(providerKey('openai')).toBe('openai');
    expect(providerKey('ChatGPT')).toBe('openai');
    expect(providerKey('anthropic')).toBe('claude');
    expect(providerKey('grok')).toBe('xai');
    expect(providerKey('custom_endpoint')).toBe('custom');
    expect(providerKey('who-knows')).toBe('custom');
  });

  it('assigns each provider its own signature accent', () => {
    expect(brandFor('openai').accent).toBe('#10A37F');
    expect(brandFor('claude').accent).toBe('#D97757');
    expect(brandFor('refuseless').accent).toBe('#65A30D');
    expect(brandFor('openrouter').accent).toBe('#6366F1');
    expect(brandFor('deepseek').accent).toBe('#4D6BFE');
    expect(brandFor('cursor').accent).toBe('#0EA5E9');
    expect(brandFor('xai').accent).toBe('#F59E0B');
    expect(brandFor('gemini').accent).toBe('#4285F4');
    expect(brandFor('custom').accent).toBe('#255429');
    const accents = ['openai', 'claude', 'refuseless', 'openrouter', 'deepseek', 'cursor', 'xai', 'gemini', 'custom'].map(
      (id) => brandFor(id).accent,
    );
    expect(new Set(accents).size).toBe(accents.length);
  });

  it('renders an inline svg mark for every brand', () => {
    for (const key of ['openai', 'codex', 'claude', 'refuseless', 'openrouter', 'deepseek', 'cursor', 'xai', 'gemini', 'custom'] as const) {
      const out = str(providerMark(key, 20));
      expect(out).toContain('<svg');
      expect(out).toContain('currentColor');
      expect(out).toContain('aria-hidden="true"');
    }
  });

  it('keeps an unknown provider label but uses the custom accent', () => {
    const brand = brandFor('my-thing');
    expect(brand.accent).toBe('#255429');
    expect(brand.name).toBe('My Thing');
  });
});

describe('UsageBox logo', () => {
  it('draws the exact 3x3 palette grid', () => {
    const out = str(logo(32));
    expect(out).toContain('fill="#255429"');
    expect(out).toContain('fill="#A8F240"');
    expect(out).toContain('fill="#C8D3BC"');
    expect((out.match(/<rect/g) ?? []).length).toBe(10); // container + 9 cells
  });
});

describe('provider card', () => {
  it('derives percent when the server omits it', () => {
    expect(remainingPercent(snapshot({ remaining_percent: null }))).toBeCloseTo(66.4);
    expect(remainingPercent(snapshot({ remaining_usd: null, limit_usd: null, remaining_percent: null }))).toBeNull();
  });

  it('shows a giant hero metric, accent bar and reset pill', () => {
    const inFiveDays = new Date(Date.now() + 5.5 * 86_400_000).toISOString();
    const out = str(renderProviderCard(snapshot({ reset_at: inFiveDays }), 0, false));
    expect(out).toContain('$66.40');
    expect(out).toContain('class="hero"');
    expect(out).toContain('style="--accent:#10A37F"');
    expect(out).toContain('provider-glow');
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="66"');
    expect(out).toContain('aria-valuetext="66.4% remaining"');
    expect(out).toContain('class="reset-pill"');
    expect(out).toContain('5d');
  });

  it('renders the provider logo badge tinted with the accent', () => {
    const out = str(renderProviderCard(snapshot({ provider_id: 'claude' }), 0, false));
    expect(out).toContain('class="provider-badge"');
    expect(out).toContain('style="--accent:#D97757"');
    expect(out).toContain('<svg class="mark"');
  });

  it('shows a status dot for live and error states', () => {
    expect(str(renderProviderCard(snapshot(), 0, false))).toContain('data-status="ok"');
    const err = str(renderProviderCard(snapshot({ status: 'error' }), 0, false));
    expect(err).toContain('class="status-dot" data-status="error"');
  });

  it('hides the reset pill when there is no reset time', () => {
    expect(str(renderProviderCard(snapshot({ reset_at: null }), 0, false))).not.toContain('reset-pill');
  });

  it('shows percentage as the hero when money is absent', () => {
    const out = str(renderProviderCard(snapshot({ remaining_usd: null, limit_usd: null, remaining_percent: 85 }), 0, false));
    expect(out).toContain('>85%<');
  });

  it('toggles the numeric breakdown with aria-expanded and hidden', () => {
    const withDetails = snapshot({ details_json: '{"spent":33.6}' });
    const closed = str(renderProviderCard(withDetails, 0, false));
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('aria-controls="provider-details-0"');
    expect(closed).toContain('hidden');
    const open = str(renderProviderCard(withDetails, 0, true));
    expect(open).toContain('aria-expanded="true"');
    expect(open).not.toMatch(/id="provider-details-0"\s+hidden/);
    expect(open).toContain('Spent');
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
  });

  it('shows a single-line empty state with the add affordance', () => {
    const out = str(renderProviderList([], new Set()));
    expect(out).toContain('Tap Add');
    expect(out).not.toContain('vault');
  });
});

describe('summary and gate', () => {
  const summary: DashboardSummary = {
    total_remaining_usd: 1234.5,
    active_providers: 2,
    last_mac_sync_at: null,
    last_cloud_refresh_at: null,
  };

  it('renders the total with no helper copy', () => {
    const out = str(renderSummary(summary));
    expect(out).toContain('$1,234.50');
    expect(out).toContain('Remaining');
    expect(out).not.toContain('provider');
  });

  it('renders the UsageBox gate with one Continue button', () => {
    const out = str(renderGate(null));
    expect(out).toContain('href="/api/auth/github"');
    expect(out).toContain('Continue with GitHub');
    expect(out).toContain('UsageBox');
    expect(out).toContain('<svg class="logo"');
    expect(out).not.toContain('Restricted');
    expect(out).not.toContain('tagline');
  });

  it('shows a gate error inside an alert region', () => {
    const out = str(renderGate('Session expired.'));
    expect(out).toContain('role="alert"');
    expect(out).toContain('Session expired.');
  });

  it('labels the four topbar actions', () => {
    const out = str(renderTopbar({ theme: 'dark', view: 'dashboard' }));
    expect(out).toContain('UsageBox');
    expect(out).toContain('aria-label="Add provider"');
    expect(out).toContain('aria-label="Refresh"');
    expect(out).toContain('aria-label="Switch to light theme"');
    expect(out).toContain('aria-label="Open menu"');
  });

  it('marks refresh busy while spinning', () => {
    expect(str(renderTopbar({ theme: 'light', view: 'dashboard', refreshing: true }))).toContain('disabled aria-busy="true"');
  });
});

describe('provider templates', () => {
  it('ships the five pre-made templates with the right kinds', () => {
    const ids = TEMPLATES.map((template) => template.id);
    expect(ids).toEqual(['openai', 'refuseless', 'openrouter', 'deepseek', 'custom']);
    expect(templateById('openai')).toMatchObject({ kind: 'openai_budget', providerId: 'openai' });
    expect(templateById('refuseless')).toMatchObject({ kind: 'api_key', providerId: 'refuseless' });
    expect(templateById('openrouter')).toMatchObject({ kind: 'api_key', providerId: 'openrouter' });
    expect(templateById('deepseek')).toMatchObject({ kind: 'api_key', providerId: 'deepseek' });
    expect(templateById('custom')).toMatchObject({ kind: 'custom_endpoint' });
  });

  it('renders the template grid with real logos and accent tints', () => {
    const out = str(renderTemplateGrid());
    expect(out).toContain('OpenAI Credits');
    expect(out).toContain('Refuseless');
    expect(out).toContain('OpenRouter');
    expect(out).toContain('DeepSeek');
    expect(out).toContain('Custom');
    expect(out).toContain('data-action="pick-template"');
    expect(out).toContain('style="--accent:#10A37F"');
    expect(out).toContain('style="--accent:#6366F1"');
    expect(out).toContain('<svg class="mark"');
  });

  it('pre-fills the OpenAI template with $100 and day 1', () => {
    const form = templateFormFor('openai');
    expect(form.budget).toBe('100');
    expect(form.resetDay).toBe('1');
    const out = str(renderTemplateForm(form));
    expect(out).toContain('Admin Key');
    expect(out).toContain('value="100"');
    expect(out).toContain('value="1"');
    expect(out).toContain('aria-required="true"');
  });

  it('reduces api key templates to a single input', () => {
    for (const id of ['refuseless', 'openrouter', 'deepseek'] as const) {
      const out = str(renderTemplateForm(templateFormFor(id)));
      expect((out.match(/<input/g) ?? []).length).toBe(1);
      expect(out).toContain('API Key');
    }
  });

  it('keeps custom endpoint fields under Advanced', () => {
    const out = str(renderTemplateForm(templateFormFor('custom')));
    expect(out).toContain('<details class="advanced">');
    expect(out).toContain('Remaining path');
  });

  it('builds valid payloads per template', () => {
    const openai = parseTemplateForm({ ...templateFormFor('openai'), secret: 'sk-admin', budget: '250', resetDay: '15' });
    expect(openai.ok).toBe(true);
    if (openai.ok) {
      expect(openai.body).toMatchObject({ provider_id: 'openai', kind: 'openai_budget' });
      expect(openai.body.config).toEqual({ monthlyBudgetUSD: 250, resetDayOfMonth: 15, adminApiKey: 'sk-admin' });
    }
    const deepseek = parseTemplateForm({ ...templateFormFor('deepseek'), secret: 'sk-ds' });
    expect(deepseek.ok).toBe(true);
    if (deepseek.ok) expect(deepseek.body.config).toEqual({ secret: 'sk-ds' });
  });

  it('rejects missing keys and bad budgets', () => {
    const noKey = parseTemplateForm(templateFormFor('refuseless'));
    expect(noKey.ok).toBe(false);
    if (!noKey.ok) expect(noKey.field).toBe('secret');
    const badBudget = parseTemplateForm({ ...templateFormFor('openai'), secret: 'k', budget: '0', resetDay: '1' });
    expect(badBudget.ok).toBe(false);
    if (!badBudget.ok) expect(badBudget.field).toBe('budget');
  });

  it('requires https and a remaining path for custom endpoints', () => {
    const insecure = parseTemplateForm({ ...templateFormFor('custom'), secret: 's', url: 'http://example.com', path: 'a.b' });
    expect(insecure.ok).toBe(false);
    const ok = parseTemplateForm({ ...templateFormFor('custom'), secret: 's', url: 'https://example.com/u', path: 'a.b' });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.body.config).toMatchObject({ url: 'https://example.com/u', remainingPath: 'a.b', secret: 's' });
  });
});

describe('settings drawer', () => {
  const entry: VaultEntry = {
    id: 'openai',
    provider_id: 'openai',
    label: 'OpenAI Credits',
    kind: 'openai_budget',
    updated_at: '2025-11-29T12:00:00.000Z',
    configured: true,
    monthlyBudgetUSD: 100,
    resetDayOfMonth: 1,
  };

  it('shows only the three clean sections', () => {
    const out = str(renderSettings({ ...defaultSettingsState(), entries: [entry], login: 'derrick-ships' }));
    expect(out).toContain('Connected Providers');
    expect(out).toContain('Connect Mac');
    expect(out).toContain('Sign out');
    expect(out).not.toContain('vault');
    expect(out).not.toContain('AES-GCM');
    expect(out).not.toContain('device token');
    expect(out).not.toContain('endpoint');
  });

  it('lists providers with edit and remove controls', () => {
    const out = str(renderSettings({ ...defaultSettingsState(), entries: [entry] }));
    expect(out).toContain('OpenAI Credits');
    expect(out).toContain('$100');
    expect(out).toContain('aria-label="Edit OpenAI Credits"');
    expect(out).toContain('data-action="delete-entry"');
    expect(out).toContain('aria-label="Remove OpenAI Credits"');
  });

  it('shows the Re-enter key alert on decrypt errors', () => {
    const broken: VaultEntry = { ...entry, configured: false, decrypt_error: true };
    const out = str(renderSettings({ ...defaultSettingsState(), entries: [broken] }));
    expect(out).toContain('Re-enter key');
    expect(out).toContain('role="alert"');
    expect(out).not.toBe(str(renderSettings({ ...defaultSettingsState(), entries: [entry] })));
  });

  it('renders the Connect Mac section with a one-tap New Code button', () => {
    const out = str(
      renderSettings({
        ...defaultSettingsState(),
        tokens: [{ id: 't1', name: 'MacBook', last_seen_at: null, created_at: '2025-11-29T12:00:00.000Z' }],
      }),
    );
    expect(out).toContain('data-action="new-code"');
    expect(out).toContain('New Code');
    expect(out).toContain('MacBook');
    expect(out).toContain('aria-label="Revoke MacBook"');
  });

  it('shows the sync code once with a copy control', () => {
    const out = str(renderSecretDialog('tok_abc123', false));
    expect(out).toContain('tok_abc123');
    expect(out).toContain('data-action="copy-token"');
    expect(str(renderSecretDialog('tok_abc123', true))).toContain('Copied');
  });
});

describe('instant boot cache', () => {
  const dashboard: DashboardResponse = {
    snapshots: [snapshot()],
    summary: { total_remaining_usd: 66.4, active_providers: 1, last_mac_sync_at: null, last_cloud_refresh_at: null },
  };

  it('round-trips the dashboard through the v1 cache key', () => {
    const storage = new MemoryStorage();
    writeDashboardCache(storage, dashboard);
    expect(storage.getItem(DASH_CACHE_KEY)).toContain('"snapshots"');
    expect(readDashboardCache(storage)).toEqual(dashboard);
  });

  it('ignores corrupt or malformed cache payloads', () => {
    const storage = new MemoryStorage();
    expect(readDashboardCache(storage)).toBeNull();
    storage.setItem(DASH_CACHE_KEY, 'not json');
    expect(readDashboardCache(storage)).toBeNull();
    storage.setItem(DASH_CACHE_KEY, '{"snapshots":"nope","summary":null}');
    expect(readDashboardCache(storage)).toBeNull();
    storage.setItem(DASH_CACHE_KEY, '{"snapshots":[],"summary":{}}');
    expect(readDashboardCache(storage)).toEqual({ snapshots: [], summary: {} });
  });

  it('clears the cache on sign-out and survives storage failures', () => {
    const storage = new MemoryStorage();
    writeDashboardCache(storage, dashboard);
    clearDashboardCache(storage);
    expect(readDashboardCache(storage)).toBeNull();
    const broken: StorageLike = {
      getItem() {
        throw new Error('denied');
      },
      setItem() {
        throw new Error('denied');
      },
      removeItem() {
        throw new Error('denied');
      },
    };
    expect(readDashboardCache(broken)).toBeNull();
    expect(() => writeDashboardCache(broken, dashboard)).not.toThrow();
  });

  it('persists the theme under the UsageBox key', () => {
    const storage = new MemoryStorage();
    expect(readTheme(storage)).toBeNull();
    writeTheme(storage, 'light');
    expect(readTheme(storage)).toBe('light');
    storage.setItem('usagebox.theme', 'nonsense');
    expect(readTheme(storage)).toBeNull();
  });
});

describe('PWA assets', () => {
  it('declares the UsageBox standalone manifest', () => {
    const manifest = JSON.parse(readFileSync('app/public/manifest.webmanifest', 'utf8'));
    expect(manifest.name).toBe('UsageBox');
    expect(manifest.short_name).toBe('UsageBox');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.some((icon: { purpose?: string }) => icon.purpose === 'maskable')).toBe(true);
  });

  it('uses the UsageBox 3x3 palette in the svg icon', () => {
    const icon = readFileSync('app/public/icons/icon.svg', 'utf8');
    expect(icon).toContain('#255429');
    expect(icon).toContain('#A8F240');
    expect(icon).toContain('#C8D3BC');
    expect((icon.match(/<rect/g) ?? []).length).toBe(10);
  });

  it('mirrors the palette in the PNG generator', () => {
    const script = readFileSync('app/scripts/generate-icons.mjs', 'utf8');
    expect(script).toContain('[37, 84, 41]');
    expect(script).toContain('[168, 242, 64]');
    expect(script).toContain('[200, 211, 188]');
  });

  it('caches immutable assets, revalidates the shell and never caches the API', () => {
    const sw = readFileSync('app/public/sw.js', 'utf8');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("cache: 'no-store'");
    expect(sw).toContain("pathname.startsWith('/assets/')");
    expect(sw).toContain("pathname.startsWith('/icons/')");
    expect(sw).toContain('skipWaiting');
  });

  it('titles the document UsageBox and drops the old brand', () => {
    const index = readFileSync('app/index.html', 'utf8');
    expect(index).toContain('<title>UsageBox</title>');
    expect(index).not.toContain('CodexBar');
    expect(index).toContain('apple-mobile-web-app-title');
    expect(index).toContain('rel="manifest"');
  });
});

describe('single-request boot', () => {
  const main = readFileSync('app/src/main.ts', 'utf8');

  it('paints from cache before the network and never calls /auth/me', () => {
    expect(main).toContain('readDashboardCache');
    expect(main).toContain('writeDashboardCache');
    expect(main).not.toContain('api.me');
    expect(main).not.toContain('/auth/me');
  });

  it('clears the cache and shows the gate on a 401', () => {
    expect(main).toContain('showGate');
    expect(main).toContain('clearDashboardCache');
    expect(main).toContain('error.status === 401');
  });

  it('saves templates with refresh=1 and returns to the dashboard', () => {
    expect(main).toContain('api.vault.save(id, parsed.body, true)');
    expect(main).toContain("state.view = 'dashboard'");
  });
});

describe('UI source hygiene', () => {
  const files = [
    'app/src/main.ts',
    'app/src/lib/html.ts',
    'app/src/lib/format.ts',
    'app/src/lib/icons.ts',
    'app/src/lib/providers.ts',
    'app/src/lib/cache.ts',
    'app/src/ui/styles.css',
    'app/src/ui/components/topbar.ts',
    'app/src/ui/components/gate.ts',
    'app/src/ui/components/summary.ts',
    'app/src/ui/components/provider-card.ts',
    'app/src/ui/components/settings.ts',
    'app/src/ui/components/templates.ts',
    'app/src/ui/components/secrets-dialog.ts',
    'app/index.html',
    'app/public/sw.js',
  ];

  it.each(files)('%s ships no emoji', (file) => {
    const text = readFileSync(file, 'utf8');
    expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F0FF}\u{2600}-\u{27BF}\u{FE0F}]/u);
  });

  it.each(files.filter((file) => file.endsWith('.ts')))('%s drops the CodexBar brand', (file) => {
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('CodexBar');
    expect(text).not.toContain('codexbar');
  });

  it('keeps tap targets at 48px in the stylesheet', () => {
    const css = readFileSync('app/src/ui/styles.css', 'utf8');
    expect(css).toContain('--tap: 48px');
    expect(css).toContain('--radius-card: 24px');
    expect(css).toContain('#a8f240');
    expect(css).toContain('#255429');
  });
});
