import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { html, escapeHtml, cls } from '../app/src/lib/html';
import {
  money,
  percent,
  relativeTime,
  resetCountdown,
  resetLine,
  resetPill,
  providerName,
  updatedAgo,
} from '../app/src/lib/format';
import { brandFor, providerKey, providerMark } from '../app/src/lib/providers';
import {
  detailRows,
  limitLabel,
  renderProviderCard,
  remainingPercent,
  renderProviderList,
  tierLabel,
} from '../app/src/ui/components/provider-card';
import { renderGate } from '../app/src/ui/components/gate';
import { renderSummary } from '../app/src/ui/components/summary';
import { defaultSettingsState, renderSettings } from '../app/src/ui/components/settings';
import {
  API_TEMPLATES,
  PLAN_TEMPLATES,
  TEMPLATES,
  connectMacFor,
  grokTokenFor,
  oauthFor,
  parseTemplateForm,
  pasteLabel,
  renderConnectMac,
  renderEmptyDashboard,
  renderGrokToken,
  renderOAuth,
  renderTemplateForm,
  renderTemplateGrid,
  renderTemplatesScreen,
  signInLabel,
  templateById,
  templateFormFor,
  templateRoute,
  type TemplateId,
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
import {
  emptySettings,
  formScreen,
  grokTokenScreen,
  initialAppState,
  oauthScreen,
  reduceState,
  type AppState,
} from '../app/src/lib/state';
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
    expect(providerKey('claudeplatform')).toBe('claudeplatform');
    expect(providerKey('grok')).toBe('grok');
    expect(providerKey('xai')).toBe('grok');
    expect(providerKey('commandcode')).toBe('commandcode');
    expect(providerKey('opencode')).toBe('opencode');
    expect(providerKey('opendesign')).toBe('opendesign');
    expect(providerKey('custom_endpoint')).toBe('custom');
    expect(providerKey('who-knows')).toBe('custom');
  });

  it('assigns each provider its own signature accent', () => {
    expect(brandFor('openai').accent).toBe('#10A37F');
    expect(brandFor('claude').accent).toBe('#D97757');
    expect(brandFor('claudeplatform').accent).toBe('#D97757');
    expect(brandFor('refuseless').accent).toBe('#DC2626');
    expect(brandFor('openrouter').accent).toBe('#6366F1');
    expect(brandFor('deepseek').accent).toBe('#4D6BFE');
    expect(brandFor('commandcode').accent).toBe('#0EA5E9');
    expect(brandFor('opencode').accent).toBe('#8B5CF6');
    expect(brandFor('opendesign').accent).toBe('#EC4899');
    expect(brandFor('grok').accent).toBe('#F59E0B');
    expect(brandFor('cursor').accent).toBe('#0EA5E9');
    expect(brandFor('gemini').accent).toBe('#4285F4');
    expect(brandFor('custom').accent).toBe('#255429');
  });

  it('renders an inline svg mark for every brand', () => {
    for (const key of [
      'openai',
      'codex',
      'claude',
      'claudeplatform',
      'refuseless',
      'openrouter',
      'deepseek',
      'commandcode',
      'opencode',
      'opendesign',
      'cursor',
      'grok',
      'gemini',
      'custom',
    ] as const) {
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

  it('renders the reference-video card: tier pill, limit row, bar and footer', () => {
    const inFiveDays = new Date(Date.now() + 5 * 86_400_000 + 60_000).toISOString();
    const out = str(
      renderProviderCard(
        snapshot({
          reset_at: inFiveDays,
          updated_at: new Date(Date.now() - 8_000).toISOString(),
          details_json: '{"plan":"Pro","window":"Weekly limit"}',
        }),
        0,
        false,
      ),
    );
    expect(out).toContain('class="tier-pill">Pro<');
    expect(out).toContain('class="limit-label">Weekly limit<');
    expect(out).toContain('class="hero metric">66.4% left<');
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="66"');
    expect(out).toContain('aria-valuetext="66.4% remaining"');
    expect(out).toContain('class="bar-fill"');
    expect(out).toMatch(/Resets \w{3} at \d{1,2}:\d{2} [AP]M/);
    expect(out).toContain('Updated 8s ago');
    expect(out).toContain('style="--accent:#10A37F"');
    expect(out).toContain('provider-glow');
  });

  it('derives the tier pill and limit label without details_json', () => {
    expect(tierLabel(snapshot({ provider_id: 'codex' }))).toBe('ChatGPT');
    expect(tierLabel(snapshot({ provider_id: 'claude' }))).toBe('Claude');
    expect(tierLabel(snapshot({ provider_id: 'grok' }))).toBe('SuperGrok');
    expect(tierLabel(snapshot({ provider_id: 'deepseek', remaining_usd: 10, remaining_percent: null }))).toBe('API');
    expect(tierLabel(snapshot({ details_json: '{"plan":"Team"}' }))).toBe('Team');
    expect(limitLabel(snapshot({ remaining_usd: null, limit_usd: null, remaining_percent: 42 }))).toBe('Remaining');
    expect(limitLabel(snapshot({ details_json: '{"window":"5h limit"}' }))).toBe('5h limit');
  });

  it('formats reset lines and update stamps for the footer', () => {
    const now = Date.parse('2025-11-29T12:00:00.000Z');
    const near = resetLine('2025-12-04T19:02:00.000Z', now);
    expect(near).toMatch(/^Resets \w{3} at \d{1,2}:02 [AP]M$/);
    expect(resetLine('2026-01-07T12:00:00.000Z', now)).toBe('Resets Jan 7');
    expect(resetLine(null, now)).toBeNull();
    expect(updatedAgo('2025-11-29T11:59:52.000Z', now)).toBe('Updated 8s ago');
    expect(updatedAgo('2025-11-24T11:00:00.000Z', now)).toBe('Updated 5d ago');
    expect(updatedAgo(null, now)).toBe('Updated —');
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

  it('falls back to a plain footer when there is no reset time', () => {
    const out = str(renderProviderCard(snapshot({ reset_at: null }), 0, false));
    expect(out).toContain('No reset');
    expect(out).not.toContain('Resets');
    expect(out).toContain('card-foot');
  });

  it('shows the remaining percentage as the bold right-hand metric', () => {
    const out = str(renderProviderCard(snapshot({ remaining_usd: null, limit_usd: null, remaining_percent: 85 }), 0, false));
    expect(out).toContain('>85% left<');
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

  it('renders the interactive template grid as the empty state', () => {
    const out = str(renderProviderList([], new Set()));
    expect(out).toContain('data-action="pick-template"');
    expect(out).toContain('class="thumb-deck"');
    expect(out).not.toContain('Tap Add');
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
  const PLAN_IDS = ['codex', 'claude', 'grok'];
  const API_IDS = [
    'openai',
    'claudeplatform',
    'refuseless',
    'openrouter',
    'deepseek',
    'commandcode',
    'opencode',
    'opendesign',
    'custom',
  ];

  it('ships all twelve templates split into plans and APIs', () => {
    const ids = TEMPLATES.map((template) => template.id);
    expect(ids).toEqual([
      'codex',
      'claude',
      'grok',
      'openai',
      'claudeplatform',
      'refuseless',
      'openrouter',
      'deepseek',
      'commandcode',
      'opencode',
      'opendesign',
      'custom',
    ]);
    expect(PLAN_TEMPLATES.map((template) => template.id)).toEqual(PLAN_IDS);
    expect(API_TEMPLATES.map((template) => template.id)).toEqual(API_IDS);
    for (const id of PLAN_IDS) expect(templateById(id)).toMatchObject({ kind: 'mac_plan', group: 'plan' });
    expect(templateById('openai')).toMatchObject({ kind: 'openai_budget', providerId: 'openai' });
    expect(templateById('claudeplatform')).toMatchObject({ kind: 'api_key', providerId: 'claudeplatform' });
    expect(templateById('custom')).toMatchObject({ kind: 'custom_endpoint' });
  });

  it('gives every template a distinct logo mark and signature accent', () => {
    for (const template of TEMPLATES) {
      const mark = str(providerMark(template.key, 22));
      expect(mark).toContain('<svg class="mark"');
      expect(mark).toContain('currentColor');
    }
    const marks = new Set(TEMPLATES.map((template) => str(providerMark(template.key, 22))));
    expect(marks.size).toBe(TEMPLATES.length);

    const expected: Record<string, string> = {
      codex: '#10A37F',
      claude: '#D97757',
      grok: '#F59E0B',
      openai: '#10A37F',
      claudeplatform: '#D97757',
      refuseless: '#DC2626',
      openrouter: '#6366F1',
      deepseek: '#4D6BFE',
      commandcode: '#0EA5E9',
      opencode: '#8B5CF6',
      opendesign: '#EC4899',
      custom: '#255429',
    };
    for (const template of TEMPLATES) expect(brandFor(template.providerId).accent).toBe(expected[template.id]);
  });

  it('renders the empty dashboard as the thumb-zone template grid', () => {
    const out = str(renderEmptyDashboard());
    expect(out).toContain('class="thumb-deck"');
    expect(out).toContain('data-action="pick-template"');
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(12);
    expect(out).toContain('Plans');
    expect(out).toContain('APIs');
    expect(out).not.toContain('Tap Add');
  });

  it('renders the template grid with real logos and accent tints', () => {
    const out = str(renderTemplateGrid());
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(12);
    expect(out).toContain('data-group="plan"');
    expect(out).toContain('data-group="api"');
    expect(out).toContain('ChatGPT Plan');
    expect(out).toContain('OpenAI API');
    expect(out).toContain('Claude Platform');
    expect(out).toContain('Command Code');
    expect(out).toContain('OpenCode');
    expect(out).toContain('Open Design');
    expect(out).toContain('style="--accent:#DC2626"');
    expect(out).toContain('style="--accent:#EC4899"');
    expect(out).toContain('<svg class="mark"');
  });

  it('renders the + sheet as a list with Cancel, rows and chevrons', () => {
    const out = str(renderTemplatesScreen());
    expect(out).toContain('data-sheet');
    expect(out).toContain('class="sheet-backdrop" data-action="close-sheet"');
    expect(out).toContain('data-action="close-sheet">Cancel<');
    expect(out).toContain('id="sheet-title">Add account<');
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(12);
    expect((out.match(/class="sheet-row-chevron"/g) ?? []).length).toBe(12);
    expect(out).toContain('class="sheet-row-hint">Sign in<');
    expect(out).toContain('class="sheet-row-hint">Token<');
    expect(out).toContain('class="sheet-row-hint">API key<');
    expect(out).toContain('ChatGPT Plan');
    expect(out).toContain('Grok Plan');
    expect(out).not.toContain('Generate Mac Code');
  });

  it('routes plans to mobile sign-in and Grok to a token field', () => {
    expect(templateRoute('codex')).toEqual({ view: 'oauth', templateId: 'codex' });
    expect(templateRoute('claude')).toEqual({ view: 'oauth', templateId: 'claude' });
    expect(templateRoute('grok')).toEqual({ view: 'grok-token', templateId: 'grok' });
    expect(templateRoute('deepseek').view).toBe('template-form');
  });

  it('opens ChatGPT Plan as direct sign-in, not a Mac code', () => {
    expect(signInLabel('codex')).toBe('Sign in with ChatGPT');
    expect(signInLabel('claude')).toBe('Sign in with Claude');
    expect(pasteLabel('codex')).toBe('Paste callback URL');
    expect(pasteLabel('claude')).toBe('Paste code');

    const out = str(renderOAuth(oauthFor('codex')));
    expect(out).toContain('data-action="oauth-start"');
    expect(out).toContain('Sign in with ChatGPT');
    expect(out).toContain('Paste callback URL');
    expect(out).toContain('data-form="oauth"');
    expect(out).toMatch(/>\s*Connect\s*</);
    expect(out).toContain('data-action="open-mac-sync">Or sync from Mac<');
    expect(out).not.toContain('Generate Mac Code');
    expect(out).not.toContain('generate-mac-code');
    expect((out.match(/<input/g) ?? []).length).toBe(1);
  });

  it('opens Claude Plan with a paste-code field', () => {
    const out = str(renderOAuth(oauthFor('claude')));
    expect(out).toContain('Sign in with Claude');
    expect(out).toContain('Paste code');
    expect(out).toContain('data-action="open-mac-sync"');
    expect(out).not.toContain('Generate Mac Code');
  });

  it('gives Grok Plan one token field and the Mac fallback', () => {
    const out = str(renderGrokToken(grokTokenFor('grok')));
    expect(out).toContain('data-form="grok"');
    expect(out).toContain('name="token"');
    expect((out.match(/<input/g) ?? []).length).toBe(1);
    expect(out).toContain('data-action="open-mac-sync">Or sync from Mac<');
  });

  it('keeps the Mac sync sheet reachable as the fallback', () => {
    const out = str(renderConnectMac(connectMacFor('codex', 'https://box.example.com/api')));
    expect(out).toContain('Generate Mac Code');
    expect(out).toContain('data-action="generate-mac-code"');
    expect(out).toContain('https://box.example.com/api');
    expect(out).toContain('data-action="copy-endpoint"');
  });

  it('shows the code and copy control once a Mac code exists', () => {
    const out = str(renderConnectMac({ ...connectMacFor('claude', 'https://box.example.com/api'), token: 'tok_mac' }));
    expect(out).toContain('tok_mac');
    expect(out).toContain('data-action="copy-mac-code"');
  });

  it('routes an API tap to a one-field key form', () => {
    for (const id of API_IDS as TemplateId[]) {
      expect(templateRoute(id).view).toBe('template-form');
    }
    for (const id of ['claudeplatform', 'refuseless', 'openrouter', 'deepseek', 'commandcode', 'opencode', 'opendesign'] as const) {
      const out = str(renderTemplateForm(templateFormFor(id)));
      expect((out.match(/<input/g) ?? []).length).toBe(1);
      expect(out).toContain('API Key');
    }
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
    expect(main).toContain('UNAUTH_401');
    expect(main).toContain('clearDashboardCache');
    expect(main).toContain('error.status === 401');
  });

  it('saves templates with refresh=1 and returns to the dashboard', () => {
    expect(main).toContain('api.vault.save(id, parsed.body, true)');
    expect(main).toContain("type: 'CLOSE_FLOW'");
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

  it('animates the sheet with the iOS curve and honors reduced motion', () => {
    const css = readFileSync('app/src/ui/styles.css', 'utf8');
    expect(css).toContain('cubic-bezier(0.32, 0.72, 0, 1)');
    expect(css).toContain('280ms');
    expect(css).toContain('backdrop-filter: blur(8px)');
    expect(css).toContain('translate3d(0, 100%, 0)');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('height: 8px');
    expect(css).toContain('tabular-nums');
  });
});

describe('app shell state machine (SM-A)', () => {
  const populated: DashboardResponse = {
    snapshots: [snapshot()],
    summary: { total_remaining_usd: 66.4, active_providers: 1, last_mac_sync_at: null, last_cloud_refresh_at: null },
  };

  const dash: AppState = reduceState(initialAppState('dark', false), {
    type: 'LOADED',
    dashboard: populated,
  });

  it('boots to the dashboard from cache and to the gate without one', () => {
    expect(reduceState(initialAppState('dark', false), { type: 'BOOT', cached: null, theme: 'dark' }).screen).toEqual({
      kind: 'gate',
      error: null,
    });
    const cached = reduceState(initialAppState('dark', false), {
      type: 'BOOT',
      cached: populated,
      theme: 'light',
    });
    expect(cached.screen).toEqual({ kind: 'dashboard' });
    expect(cached.dashboard).toEqual(populated);
    expect(cached.theme).toBe('light');
  });

  it('sends + from a populated dashboard to the templates screen', () => {
    expect(dash.screen).toEqual({ kind: 'dashboard' });
    const next = reduceState(dash, { type: 'OPEN_TEMPLATES' });
    expect(next.screen).toEqual({ kind: 'templates' });
  });

  it('sends + from settings to the templates screen too', () => {
    const settings = reduceState(dash, { type: 'OPEN_SETTINGS' });
    expect(settings.screen.kind).toBe('settings');
    expect(reduceState(settings, { type: 'OPEN_TEMPLATES' }).screen).toEqual({ kind: 'templates' });
  });

  it('opens an API template as a form that owns its template', () => {
    const state = reduceState(reduceState(dash, { type: 'OPEN_TEMPLATES' }), {
      type: 'PICK_TEMPLATE',
      id: 'deepseek',
      workerUrl: 'https://box.example.com/api',
    });
    expect(state.screen.kind).toBe('template-form');
    if (state.screen.kind !== 'template-form') throw new Error('expected template-form');
    expect(state.screen.template.id).toBe('deepseek');
    expect(state.screen.form.templateId).toBe('deepseek');
    expect(state.screen.editing).toBeNull();
  });

  it('opens plan templates as direct mobile sign-in', () => {
    const state = reduceState(dash, {
      type: 'PICK_TEMPLATE',
      id: 'codex',
      workerUrl: 'https://box.example.com/api',
    });
    expect(state.screen.kind).toBe('oauth');
    if (state.screen.kind !== 'oauth') throw new Error('expected oauth');
    expect(state.screen.template.id).toBe('codex');
    expect(state.screen.signIn.input).toBe('');
    expect(state.screen.signIn.started).toBe(false);

    const grok = reduceState(dash, { type: 'PICK_TEMPLATE', id: 'grok', workerUrl: 'https://box.example.com/api' });
    expect(grok.screen.kind).toBe('grok-token');
  });

  it('steps the OAuth screen through start and paste without leaving it', () => {
    const oauth = oauthScreen(templateById('claude')!);
    const state = reduceState(dash, { type: 'EDIT_TEMPLATE', template: oauth.template, form: templateFormFor('claude'), entry: null });
    expect(state.screen.kind).toBe('template-form');
    const direct = reduceState(dash, { type: 'PICK_TEMPLATE', id: 'claude', workerUrl: '' });
    const started = reduceState(direct, {
      type: 'SET_OAUTH',
      signIn: { ...oauthFor('claude'), started: true, busy: false },
    });
    expect(started.screen.kind).toBe('oauth');
    if (started.screen.kind !== 'oauth') throw new Error('expected oauth');
    expect(started.screen.signIn.started).toBe(true);
    const pasted = reduceState(started, {
      type: 'SET_OAUTH',
      signIn: { ...started.screen.signIn, input: 'code-123', submitting: true },
    });
    if (pasted.screen.kind !== 'oauth') throw new Error('expected oauth');
    expect(pasted.screen.signIn.input).toBe('code-123');
    expect(pasted.screen.signIn.submitting).toBe(true);
  });

  it('switches to the Mac sync sheet only when asked', () => {
    const oauth = reduceState(dash, { type: 'PICK_TEMPLATE', id: 'codex', workerUrl: '' });
    expect(oauth.screen.kind).toBe('oauth');
    const mac = reduceState(oauth, { type: 'OPEN_MAC_SYNC', workerUrl: 'https://box.example.com/api' });
    expect(mac.screen.kind).toBe('connect-mac');
    if (mac.screen.kind !== 'connect-mac') throw new Error('expected connect-mac');
    expect(mac.screen.connect.workerUrl).toBe('https://box.example.com/api');
    expect(mac.screen.template.id).toBe('codex');

    const grok = grokTokenScreen(templateById('grok')!);
    const grokState = reduceState(dash, { type: 'PICK_TEMPLATE', id: 'grok', workerUrl: '' });
    expect(grokState.screen.kind).toBe('grok-token');
    expect(reduceState(grokState, { type: 'OPEN_MAC_SYNC', workerUrl: 'u' }).screen.kind).toBe('connect-mac');
    expect(grok.form.templateId).toBe('grok');
  });

  it('resets everything to the gate on a 401 and on sign-out', () => {
    const busy = reduceState(
      { ...dash, settingsLoaded: true, newSecret: { token: 'tok', copied: false }, settings: { ...emptySettings(), entries: [entry()] } },
      { type: 'OPEN_SETTINGS' },
    );
    const after401 = reduceState(busy, { type: 'UNAUTH_401' });
    expect(after401.screen).toEqual({ kind: 'gate', error: null });
    expect(after401.dashboard).toBeNull();
    expect(after401.settingsLoaded).toBe(false);
    expect(after401.settings.entries).toEqual([]);
    expect(after401.settings.tokens).toEqual([]);
    expect(after401.newSecret).toBeNull();

    const afterSignOut = reduceState(busy, { type: 'SIGN_OUT' });
    expect(afterSignOut.screen).toEqual({ kind: 'gate', error: null });
    expect(afterSignOut.dashboard).toBeNull();
    expect(afterSignOut.settingsLoaded).toBe(false);
  });

  it('keeps the cached dashboard on a failed reload but errors with nothing cached', () => {
    expect(reduceState(dash, { type: 'LOAD_FAILED', message: 'offline' }).screen).toEqual({ kind: 'dashboard' });
    const blank = reduceState(initialAppState('dark', false), { type: 'LOAD_FAILED', message: 'boom' });
    expect(blank.screen).toEqual({ kind: 'error', message: 'boom' });
  });

  it('renders the Add account sheet over a dismissible backdrop from +', () => {
    const out = str(renderTemplatesScreen());
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(12);
    expect(out).toContain('data-action="close-sheet">Cancel<');
    expect(out).toContain('class="sheet-backdrop" data-action="close-sheet"');
    expect(out).toContain('Add account');
    expect(out).toContain('Plans');
    expect(out).toContain('APIs');
    expect(out).not.toContain('thumb-deck');
    /* Reaching the screen from a populated dashboard is the regression under test. */
    const screen = reduceState(dash, { type: 'OPEN_TEMPLATES' }).screen;
    expect(screen.kind).toBe('templates');
    expect(reduceState(dash, { type: 'OPEN_TEMPLATES' }).screen).toEqual({ kind: 'templates' });
    expect(reduceState({ ...dash, screen: { kind: 'templates' } }, { type: 'CLOSE_FLOW' }).screen).toEqual({
      kind: 'dashboard',
    });
  });

  it('carries an edited vault entry on the form screen', () => {
    const target = templateById('openai');
    if (!target) throw new Error('missing openai template');
    const editing = entry();
    const screen = formScreen(target, templateFormFor('openai', true), editing);
    const state = reduceState(dash, { type: 'EDIT_TEMPLATE', template: target, form: screen.form, entry: editing });
    expect(state.screen.kind).toBe('template-form');
    if (state.screen.kind !== 'template-form') throw new Error('expected template-form');
    expect(state.screen.editing?.id).toBe('openai');
    expect(state.screen.form.editing).toBe(true);
  });
});

function entry(): VaultEntry {
  return {
    id: 'openai',
    provider_id: 'openai',
    label: 'OpenAI Credits',
    kind: 'openai_budget',
    updated_at: '2025-11-29T12:00:00.000Z',
    configured: true,
    monthlyBudgetUSD: 100,
    resetDayOfMonth: 1,
  };
}

describe('iOS horizontal clipping', () => {
  const css = readFileSync('app/src/ui/styles.css', 'utf8');

  const rule = (selector: string): string => {
    const index = css.indexOf(`${selector} {`);
    expect(index).toBeGreaterThanOrEqual(0);
    return css.slice(index, css.indexOf('}', index));
  };

  it('clips overflow at the document and app frame', () => {
    expect(css).toContain('overflow-x: clip');
    const app = rule('.app');
    expect(app).toContain('overflow-x: clip');
    expect(app).toContain('max-width: 520px');
    expect(app).toContain('width: 100%');
    expect(app).toContain('box-sizing: border-box');
  });

  it('lets the brand shrink while the actions stay fixed', () => {
    const brand = rule('.brand');
    expect(brand).toContain('min-width: 0');
    expect(brand).toContain('flex: 1 1 auto');
    expect(brand).toContain('overflow: hidden');
    const name = rule('.brand-name');
    expect(name).toContain('min-width: 0');
    expect(name).toContain('text-overflow: ellipsis');
    expect(name).toContain('white-space: nowrap');
    const actions = rule('.topbar-actions');
    expect(actions).toContain('flex: 0 0 auto');
    expect(actions).toContain('gap: 6px');
  });

  it('keeps the topbar inside the app with no negative margins', () => {
    const topbar = rule('.topbar');
    expect(topbar).not.toMatch(/margin[^;]*-\d/);
    expect(topbar).toContain('margin: 0 0 1rem');
    expect(topbar).toContain('gap: 8px');
    expect(topbar).toContain('min-width: 0');
    expect(rule('.topbar-actions .icon-btn')).toContain('2.75rem');
  });

  it('guards cards and the hero value', () => {
    const card = rule('.card');
    expect(card).toContain('min-width: 0');
    expect(card).toContain('overflow: hidden');
    const hero = rule('.hero');
    expect(hero).toContain('clamp(2.1rem, 9vw, 3rem)');
    expect(hero).toContain('min-width: 0');
    expect(hero).toContain('overflow-wrap: anywhere');
  });
});

describe('service worker cache lifecycle (SM-B)', () => {
  const sw = readFileSync('app/public/sw.js', 'utf8');

  it('uses the v3 cache names', () => {
    expect(sw).toContain("'usagebox-shell-v3'");
    expect(sw).toContain("'usagebox-assets-v3'");
    expect(sw).not.toContain("'usagebox-shell-v1'");
    expect(sw).not.toContain("'usagebox-immutable-v1'");
  });

  it('prunes every cache outside the current pair on activate', () => {
    const activate = sw.slice(sw.indexOf("addEventListener('activate'"), sw.indexOf("addEventListener('fetch'"));
    expect(activate).toContain('.keys()');
    expect(activate).toContain('caches.delete(key)');
    expect(activate).toContain('self.clients.claim()');
    expect(activate).toContain('[SHELL_CACHE, IMMUTABLE_CACHE]');
  });

  it('activates immediately on install', () => {
    expect(sw.slice(sw.indexOf("addEventListener('install'"), sw.indexOf("addEventListener('activate'"))).toContain(
      'self.skipWaiting()',
    );
  });

  it('serves navigation network-first with an offline cache fallback', () => {
    const navigation = sw.slice(sw.indexOf("request.mode === 'navigate'"));
    expect(navigation).toContain("await fetch(request, { cache: 'reload' })");
    expect(navigation).toContain('catch');
    expect(navigation).toContain("cache.match('/')");
    expect(navigation).not.toContain('stale-while-revalidate');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("cache: 'no-store'");
  });
});

describe('logo variants', () => {
  it('ships light, dark and transparent svg marks', () => {
    const light = readFileSync('app/public/icons/logo-light.svg', 'utf8');
    const dark = readFileSync('app/public/icons/logo-dark.svg', 'utf8');
    const transparent = readFileSync('app/public/icons/logo-transparent.svg', 'utf8');

    expect(light).toContain('fill="#FFFFFF"');
    expect(light).toContain('fill="#255429"');
    expect(light).toContain('fill="#A8F240"');
    expect((light.match(/<rect/g) ?? []).length).toBe(10);

    expect(dark).toContain('fill="#0B100C"');
    expect(dark).toContain('fill="#2E6B34"');
    expect(dark).toContain('fill="#A8F240"');
    expect(dark).toContain('fill="#9FB393"');
    expect(dark).not.toContain('fill="#255429"');
    expect((dark.match(/<rect/g) ?? []).length).toBe(10);

    expect(transparent).not.toContain('width="512" height="512" rx="112"');
    expect(transparent).toContain('fill="#255429"');
    expect((transparent.match(/<rect/g) ?? []).length).toBe(9);
  });

  it('ships matching 512px pngs', () => {
    for (const name of ['logo-light-512.png', 'logo-dark-512.png', 'logo-transparent-512.png']) {
      const png = readFileSync(`app/public/icons/${name}`);
      expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect(png.readUInt32BE(16)).toBe(512);
      expect(png.readUInt32BE(20)).toBe(512);
    }
  });

  it('generates all published icon names', () => {
    const script = readFileSync('app/scripts/generate-icons.mjs', 'utf8');
    for (const name of [
      'icon.svg',
      'logo-light.svg',
      'logo-dark.svg',
      'logo-transparent.svg',
      'logo-light-512.png',
      'logo-dark-512.png',
      'logo-transparent-512.png',
      'icon-maskable-512.png',
      'apple-touch-icon.png',
    ]) {
      expect(script).toContain(name);
    }
    expect(script).toContain('#2E6B34'.toUpperCase());
  });
});
