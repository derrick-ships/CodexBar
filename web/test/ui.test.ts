import { describe, it, expect, vi } from 'vitest';
import { api } from '../app/src/lib/api';
import { readFileSync } from 'node:fs';
import { html, escapeHtml, cls } from '../app/src/lib/html';
import {
  money,
  percent,
  relativeTime,
  resetAbsolute,
  resetLine,
  updatedAgo,
} from '../app/src/lib/format';
import {
  accountIdSlug,
  accountSlug,
  baseProviderId,
  brandFor,
  providerDisplayName,
  providerKey,
  providerMark,
  type ProviderKey,
} from '../app/src/lib/providers';
import {
  accountTag,
  baseCardName,
  cardError,
  credentialActionLabel,
  detailRows,
  limitLabel,
  readiness,
  renderProviderCard,
  remainingPercent,
  renderProviderList,
  renderTagFilter,
  tierLabel,
} from '../app/src/ui/components/provider-card';
import { renderGate } from '../app/src/ui/components/gate';
import { renderSummary } from '../app/src/ui/components/summary';
import { defaultSettingsState, renderSettings } from '../app/src/ui/components/settings';
import { renderDashboardLayout } from '../app/src/ui/components/dashboard-layout';
import { renderUndoToast, renderViewBar } from '../app/src/ui/components/dashboard-views';
import { resolveDashboardView } from '../app/src/lib/dashboard-views';
import {
  API_TEMPLATES,
  PLAN_TEMPLATES,
  TEMPLATES,
  accountEntryId,
  accountLabel,
  addAccountAction,
  connectMacFor,
  filterTemplates,
  grokTokenFor,
  oauthFor,
  parseTemplateForm,
  pasteLabel,
  pickTemplateId,
  renderConnectMac,
  renderEmptyDashboard,
  renderGrokToken,
  renderOAuth,
  renderTemplateForm,
  renderTemplateList,
  renderTemplatesScreen,
  signInLabel,
  templateAllowsMacSync,
  templateById,
  templateForProvider,
  templateFormFor,
  templateFormSheetTitle,
  templateMatches,
  templateRoute,
  type TemplateId,
} from '../app/src/ui/components/templates';
import { renderTopbar } from '../app/src/ui/components/topbar';
import { renderSheetFrame } from '../app/src/ui/components/sheet';
import { renderScaffold } from '../app/src/ui/components/shell';
import { handleClick, type ClickHandlers } from '../app/src/ui/actions';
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
  type AppEvent,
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

  it('renders relative timestamps', () => {
    const now = Date.parse('2025-11-29T12:00:00.000Z');
    expect(relativeTime('2025-11-29T11:58:00.000Z', now)).toBe('2m ago');
    expect(relativeTime(null, now)).toBe('Never');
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
    expect(brandFor('antigravity').accent).toBe('#7C3AED');
    expect(brandFor('tavily').accent).toBe('#0EA5E9');
    expect(brandFor('exa').accent).toBe('#1D4ED8');
    expect(brandFor('apify').accent).toBe('#00B37E');
    expect(brandFor('scrapecreators').accent).toBe('#F97316');
    expect(brandFor('serper').accent).toBe('#16A34A');
    expect(brandFor('brightdata').accent).toBe('#2563EB');
    expect(brandFor('typesafe').accent).toBe('#14B8A6');
    expect(brandFor('higgsfield').accent).toBe('#E11D48');
    expect(brandFor('elevenlabs').accent).toBe('#111827');
    expect(brandFor('fishaudio').accent).toBe('#0891B2');
    expect(brandFor('kieai').accent).toBe('#4F46E5');
    expect(brandFor('scaledown').accent).toBe('#6D28D9');
    expect(brandFor('custom').accent).toBe('#255429');
  });

  it('resolves a multi-account id to its base provider logo, accent and name', () => {
    expect(baseProviderId('openai:work')).toBe('openai');
    expect(baseProviderId('refuseless:client')).toBe('refuseless');
    expect(baseProviderId('codex:2')).toBe('codex');
    expect(baseProviderId('openai')).toBe('openai');
    expect(accountSlug('openai:work')).toBe('work');
    expect(accountSlug('openai')).toBeNull();

    for (const id of ['openai:work', 'openai:personal', 'openai:2']) {
      expect(providerKey(id)).toBe('openai');
      expect(brandFor(id)).toEqual(brandFor('openai'));
      expect(str(providerMark(providerKey(id), 20))).toBe(str(providerMark('openai', 20)));
    }
    expect(brandFor('claudeplatform:team').name).toBe('Anthropic');
    expect(brandFor('claudeplatform:team').accent).toBe('#D97757');

    /* A slug never leaks into a custom provider's pretty name. */
    expect(brandFor('mything:work').name).toBe('Mything');
  });

  it('slugs an account name into a stable id suffix', () => {
    expect(accountIdSlug('Work')).toBe('work');
    expect(accountIdSlug('  Client A  ')).toBe('client-a');
    expect(accountIdSlug('Personal / Main')).toBe('personal-main');
    expect(accountIdSlug('')).toBe('');
  });

  it('generates unique account ids without overwriting the default', () => {
    /* First unnamed account keeps the bare id. */
    expect(accountEntryId('openai', '')).toBe('openai');
    expect(accountEntryId('openai', 'Work')).toBe('openai:work');
    expect(accountEntryId('openai', 'personal')).toBe('openai:personal');

    /* A second account with a blank name falls to `:2`, then `:3`. */
    expect(accountEntryId('openai', '', ['openai'])).toBe('openai:2');
    expect(accountEntryId('openai', '', ['openai', 'openai:2'])).toBe('openai:3');

    /* A repeated name never collides. */
    expect(accountEntryId('openai', 'Work', ['openai', 'openai:work'])).toBe('openai:work-2');

    /* The base id is stripped of any stray suffix before rebuilding. */
    expect(accountEntryId('openai:old', 'Work')).toBe('openai:work');
  });

  it('names the claudeplatform API surface Anthropic, keeping its provider key', () => {
    expect(providerKey('claudeplatform')).toBe('claudeplatform');
    expect(brandFor('claudeplatform').name).toBe('Anthropic');
    expect(templateById('claudeplatform')?.title).toBe('Anthropic');
    expect(templateById('claudeplatform')?.providerId).toBe('claudeplatform');
  });

  it('gives the Anthropic sheet badge its dark plate everywhere a mark is drawn', () => {
    const sheet = str(
      renderSheetFrame(
        { title: 'Anthropic', badge: providerMark('claudeplatform', 20), brand: 'claudeplatform' },
        html`<p>body</p>`,
      ),
    );
    expect(sheet).toContain('data-brand="claudeplatform"');
    const row = str(
      renderTemplatesScreen(),
    );
    expect(row).toContain('data-brand="claudeplatform"');
    const tile = str(renderEmptyDashboard());
    expect(tile).toContain('data-brand="claudeplatform"');
  });

  it('re-labels a legacy Claude Platform snapshot as Anthropic without changing its id', () => {
    expect(providerDisplayName('claudeplatform', 'Claude Platform')).toBe('Anthropic');
    expect(providerDisplayName('claudeplatform', 'Anthropic')).toBe('Anthropic');
    /* A user-chosen label is never overwritten, and other providers pass through. */
    expect(providerDisplayName('claudeplatform', 'My Console')).toBe('My Console');
    expect(providerDisplayName('refuseless', 'Claude Platform')).toBe('Claude Platform');
    expect(providerDisplayName('claudeplatform', null)).toBe('');
    const card = str(
      renderProviderCard(snapshot({ provider_id: 'claudeplatform', display_name: 'Claude Platform' }), 0, false),
    );
    expect(card).toContain('>Anthropic</span>');
    expect(card).not.toContain('>Claude Platform</span>');
    expect(card).toContain('data-provider="claudeplatform"');
  });

  it('draws the Anthropic A\\ mark as a pure-white geometric glyph', () => {
    const out = str(providerMark('claudeplatform', 20));
    expect(out).toContain('viewBox="0 0 24 24"');
    expect(out).toContain('fill="#FFFFFF"');
    expect(out).not.toContain('currentColor');
    /* Two solid polys: the slanted A and the backslash bar. */
    expect((out.match(/<path/g) ?? []).length).toBe(2);
    const card = str(renderProviderCard(snapshot({ provider_id: 'claudeplatform' }), 0, false));
    expect(card).toContain('data-brand="claudeplatform"');
    expect(card).toContain('fill="#FFFFFF"');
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
      'antigravity',
      'tavily',
      'exa',
      'apify',
      'scrapecreators',
      'serper',
      'brightdata',
      'typesafe',
      'higgsfield',
      'elevenlabs',
      'fishaudio',
      'kieai',
      'scaledown',
      'custom',
    ] as const) {
      const out = str(providerMark(key, 20));
      expect(out).toContain('<svg');
      expect(out).toContain(key === 'claudeplatform' ? 'fill="#FFFFFF"' : 'currentColor');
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
  it('draws nine tiles with no white background plate', () => {
    const out = str(logo(32));
    expect(out).toContain('class="logo"');
    expect(out).toContain('fill="none"');
    expect((out.match(/<rect/g) ?? []).length).toBe(9);
    expect(out).not.toContain('#FFFFFF');
    expect(out).not.toContain('fill="#fff');
    /* Tones come from theme tokens, so one mark works on light and dark. */
    expect(out).toContain('data-tone="deep"');
    expect(out).toContain('data-tone="mid"');
    expect(out).toContain('data-tone="lime"');
  });

  it('tints each tile tone from the theme, dark tiles in forest green', () => {
    const css = readFileSync('app/src/ui/styles.css', 'utf8');
    expect(css).toContain('.logo .logo-tile[data-tone="deep"]');
    expect(css).toContain('fill: var(--mark-dark)');
    const light = css.slice(css.indexOf('[data-theme="light"]'), css.indexOf('[data-theme="dark"]'));
    const dark = css.slice(css.indexOf('[data-theme="dark"]'), css.indexOf('*,\n*::before'));
    expect(light).toContain('--mark-dark: #255429');
    expect(dark).toContain('--mark-dark: #2e6b34');
    expect(dark).toContain('--mark-lime: #a8f240');
    /* No plate means no white box behind the mark in either theme. */
    expect(light).not.toContain('--mark-bg');
    expect(dark).not.toContain('--mark-bg');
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
    /* A balance row names the money it shows, not a billing window it has no
       live quota for; the plan's name still lives in the tier pill. */
    expect(out).toContain('class="limit-label">66.4% left<');
    /* The base snapshot carries a dollar balance, so the $ amount is the bold metric. */
    expect(out).toContain('class="hero metric">$66.40<');
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="66.4"');
    expect(out).toContain('aria-valuetext="66.4% remaining"');
    expect(out).toContain('class="bar-fill"');
    expect(out).toContain('data-card-reset');
    expect(out).toContain('Resets in 5d');
    expect(out).toContain('Measured Just now');
    expect(out).toContain('style="--accent:#10A37F"');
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
    expect(near).toBe('Resets in 5d');
    expect(resetLine('2026-01-07T12:00:00.000Z', now)).toBe('Resets in 39d');
    expect(resetLine('2025-11-29T12:20:00.000Z', now)).toBe('Resets in 20m');
    expect(resetLine(null, now)).toBeNull();
    /* A real reset stamp earns an exact moment for the tooltip, relative days
       for the face; an unparseable one says so instead of going blank. The
       clock is the viewer's local time, so the expectation derives it rather
       than pinning a zone — the product keeps local time and the test stays
       portable across machines. */
    const instant = new Date('2025-12-04T19:02:00.000Z');
    const localClock = instant.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    expect(resetAbsolute('2025-12-04T19:02:00.000Z')).toBe(`Thu, Dec 4 at ${localClock}`);
    expect(resetAbsolute(null)).toBeNull();
    expect(resetLine('not-a-date', now)).toBe('Reset time unknown');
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

  it('marks only an unhealthy card with a written status tag', () => {
    const ok = str(renderProviderCard(snapshot(), 0, false));
    expect(ok).toContain('data-status="ok"');
    expect(ok).not.toContain('class="status-tag"');
    const err = str(renderProviderCard(snapshot({ status: 'error' }), 0, false));
    expect(err).toContain('class="status-tag" data-status="error"');
    expect(err).toContain('>Error<');
    const stale = str(renderProviderCard(snapshot({ status: 'stale' }), 0, false));
    expect(stale).toContain('class="status-tag" data-status="stale"');
    expect(stale).toContain('>Stale<');
  });

  it('reads connecting-provider errors straight off the card, before any tap', () => {
    const err = snapshot({
      provider_id: 'openai',
      status: 'error',
      remaining_usd: null,
      remaining_percent: null,
      details_json: JSON.stringify({ error: 'Needs OpenAI Admin key (sk-admin-...)' }),
    });
    expect(cardError(err)).toBe('Needs OpenAI Admin key (sk-admin-...)');
    const collapsed = str(renderProviderCard(err, 0, false));
    expect(collapsed).toContain('class="card-error"');
    expect(collapsed).toContain('Needs OpenAI Admin key (sk-admin-...)');
    /* The reason is visible in the collapsed card, not buried in the panel. */
    expect(collapsed.slice(0, collapsed.indexOf('class="details"'))).toContain('Needs OpenAI Admin key');

    const cookie = snapshot({
      provider_id: 'opendesign',
      status: 'error',
      details_json: JSON.stringify({ error: 'Needs Open Design browser cookie' }),
    });
    expect(str(renderProviderCard(cookie, 1, false))).toContain('Needs Open Design browser cookie');

    /* Collapses whitespace so a wrapped server message stays one crisp line. */
    const wrapped = snapshot({ status: 'error', details_json: JSON.stringify({ error: 'Needs  OpenAI\nAdmin key' }) });
    expect(cardError(wrapped)).toBe('Needs OpenAI Admin key');
  });

  it('shows no error pill on a healthy or errorless snapshot', () => {
    expect(cardError(snapshot())).toBeNull();
    expect(str(renderProviderCard(snapshot(), 0, false))).not.toContain('card-error');
    /* Error status without a message must not render an empty pill. */
    const bare = snapshot({ status: 'error', details_json: JSON.stringify({ spent: 1 }) });
    expect(cardError(bare)).toBeNull();
    expect(str(renderProviderCard(bare, 0, false))).not.toContain('class="card-error"');
    /* A stale card never shows an error pill even if an old error lingers. */
    expect(cardError(snapshot({ status: 'stale', details_json: JSON.stringify({ error: 'old' }) }))).toBeNull();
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

  it('shows the dollar amount on a credit card that also carries a percent', () => {
    /* Refuseless: remaining_usd 3.06 against a 12.75 key limit, 24% left. */
    const out = str(
      renderProviderCard(
        snapshot({ provider_id: 'refuseless', remaining_usd: 3.06, limit_usd: 12.75, remaining_percent: 24 }),
        0,
        false,
      ),
    );
    expect(out).toContain('class="limit-label">24% left<');
    expect(out).toContain('class="hero metric">$3.06<');
    expect(out).toContain('style="width:24%"');
    expect(out).toContain('role="progressbar"');
  });

  it('keeps a plan card showing only the percentage', () => {
    const out = str(
      renderProviderCard(
        snapshot({ provider_id: 'codex', remaining_usd: null, limit_usd: null, remaining_percent: 38 }),
        0,
        false,
      ),
    );
    expect(out).toContain('class="hero metric">38% left<');
    expect(out).not.toContain('$');
  });

  it('puts Update credentials and Remove on an error card and in every expanded panel', () => {
    expect(str(renderProviderCard(snapshot(), 0, false))).not.toContain('data-action="update-credentials"');
    const healthy = str(renderProviderCard(snapshot(), 0, true));
    const healthyPanel = healthy.slice(healthy.indexOf('class="details"'));
    expect(healthyPanel).toMatch(/data-action="update-credentials"\s+data-provider="openai"/);
    expect(healthyPanel).toMatch(/data-action="remove-provider"\s+data-provider="openai"/);
    expect(healthyPanel).toContain('Update credentials');
    expect(healthyPanel).toMatch(/>\s*Remove\s*</);

    /* An error card shows them without a tap. */
    const failing = str(renderProviderCard(snapshot({ status: 'error' }), 0, false));
    expect(failing).toContain('class="card-actions error-actions"');
    expect(failing.slice(0, failing.indexOf('class="details"'))).toContain('data-action="remove-provider"');
    /* The error card already shows them, so its panel does not repeat the pair. */
    expect((failing.match(/data-action="update-credentials"/g) ?? []).length).toBe(1);

    /* Plan providers re-word the credential action; the data-action stays stable. */
    expect(credentialActionLabel('codex')).toBe('Sign in again');
    expect(credentialActionLabel('claude')).toBe('Sign in again');
    expect(credentialActionLabel('refuseless')).toBe('Update credentials');
    expect(str(renderProviderCard(snapshot({ provider_id: 'codex' }), 0, true))).toContain('Sign in again');
  });

  it('routes a card Remove tap without toggling the card', () => {
    const card = parseDom(`<div>${str(renderProviderCard(snapshot({ status: 'error' }), 0, false))}</div>`);
    const remove = card
      .findAll((element) => element.attrs.get('data-action') === 'remove-provider')[0]!;
    const events: AppEvent[] = [];
    expect(handleClick(remove, recorder(events))).toBe(true);
    expect(events).toEqual([{ type: 'APP_ERROR', message: 'remove-provider:openai' }]);

    const update = card
      .findAll((element) => element.attrs.get('data-action') === 'update-credentials')[0]!;
    const updateEvents: AppEvent[] = [];
    expect(handleClick(update, recorder(updateEvents))).toBe(true);
    expect(updateEvents).toEqual([{ type: 'APP_ERROR', message: 'update-credentials:openai' }]);
  });

  it('toggles the numeric breakdown with aria-expanded and hidden', () => {
    const withDetails = snapshot({ details_json: '{"spent":33.6}' });
    const closed = str(renderProviderCard(withDetails, 0, false));
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('aria-controls="provider-details-0"');
    expect(closed).toContain('hidden');
    expect(closed).not.toContain('Spent');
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

  it('states readiness only from a measured reading, never by inference', () => {
    const live = snapshot({ provider_id: 'codex', status: 'ok', measurement_kind: 'quota', remaining_usd: null, limit_usd: null, remaining_percent: 28, last_success_at: '2026-12-01T12:00:00.000Z', details_json: '{"window":"Weekly limit"}' });
    expect(readiness(live, 28)).toBe('usable');
    expect(readiness(live, 0)).toBe('exhausted');
    expect(readiness({ ...live, status: 'stale' }, 28)).toBe('unknown');
    expect(readiness({ ...live, status: 'error' }, 28)).toBe('unknown');
    expect(readiness(live, 28, true)).toBe('unknown');
    /* No percentage at all is not a guess either way. */
    expect(readiness(live, null)).toBe('unknown');

    /* A plan card: the big number is the percent, and its label names the
       binding window. The percent itself appears once — nothing is repeated. */
    const card = str(renderProviderCard(live, 0, false));
    expect(card).toContain('data-readiness="usable"');
    expect(card).toContain('class="limit-label">Weekly limit<');
    expect(card).toContain('class="hero metric">28% left<');

    /* A balance card: money is the big number, so its label is a money label
       and the plan's window wording never captions a dollar figure. */
    const balance = str(renderProviderCard(snapshot({ details_json: '{"window":"Weekly limit"}' }), 0, false));
    expect(balance).toContain('class="hero metric">$66.40<');
    expect(balance).toContain('class="limit-label">66.4% left<');
    expect(balance).not.toContain('Weekly limit');
  });

  it('presents a typed manual plan as reported by you, never as measured or live', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-01T12:00:00Z'));
    try {
      const manual = snapshot({
        provider_id: 'higgsfield-plan', display_name: 'Higgsfield Plan',
        measurement_kind: 'credits', currency: null, remaining_usd: null, limit_usd: null,
        remaining_percent: 40, last_success_at: '2026-11-24T12:00:00Z',
        details_json: '{"window":"Credits","manual":true,"source":"manual","reported_at":"2026-11-24T12:00:00Z"}',
      });
      /* A typed figure is never ranked as live, even with a computed percent. */
      expect(readiness(manual, 40)).toBe('unknown');
      const card = str(renderProviderCard(manual, 0, false));
      expect(card).toContain('data-readiness="unknown"');
      expect(card).toContain('Reported 7d ago');
      expect(card).not.toContain('Measured ');
      expect(card).toContain('data-status="ok"');
      /* No "Live" word: the status tag stays absent, and manual provenance shows
         as the report age instead of a measurement stamp. */
      expect(card).not.toContain('class="status-tag"');
    } finally {
      vi.useRealTimers();
    }
  });

  it('measures a retained reading against its own moment, not today', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-06-05T12:00:00Z'));
    try {
      const card = str(renderProviderCard(snapshot({
        status: 'error',
        reset_at: '2026-06-05T22:00:00Z',
        last_success_at: '2026-06-05T10:00:00Z',
      }), 0, false));
      expect(card).toContain('Resets 12h after reading');
      /* The exact moment is still reachable, as a tooltip on the same line,
         in the viewer's local clock (derived here so the test is portable). */
      const localClock = new Date('2026-06-05T22:00:00Z').toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      expect(card).toContain(`title="Fri, Jun 5 at ${localClock}"`);
      expect(card).toContain('Last known · 2h ago');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a clean account tag and the base provider name on a multi-account card', () => {
    /* `openai:work` with an "OpenAI API · Work" label reads base name + tag. */
    const labeled = snapshot({ provider_id: 'openai:work', display_name: 'OpenAI API · Work' });
    expect(baseCardName(labeled)).toBe('OpenAI API');
    expect(accountTag(labeled)).toBe('Work');
    const out = str(renderProviderCard(labeled, 0, false));
    expect(out).toContain('class="account-tag">Work<');
    expect(out).toContain('class="provider-name">OpenAI API<');
    /* The account card still inherits the base brand accent and mark. */
    expect(out).toContain('style="--accent:#10A37F"');
    expect(out).toContain('data-brand="openai"');
    expect(out).toContain('data-provider="openai:work"');

    /* A bare `codex:2` slug with no ` · ` label still gets a readable tag. */
    const slugOnly = snapshot({ provider_id: 'codex:2', display_name: '' });
    expect(accountTag(slugOnly)).toBe('2');
    expect(str(renderProviderCard(slugOnly, 0, false))).toContain('class="account-tag">2<');

    /* An ordinary single-account card carries no tag at all. */
    expect(accountTag(snapshot())).toBeNull();
    expect(str(renderProviderCard(snapshot(), 0, false))).not.toContain('account-tag');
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

  it('renders the searchable account picker as the empty state', () => {
    const out = str(renderProviderList([], new Set()));
    expect(out).toContain('data-action="pick-template"');
    expect(out).toContain('class="first-account"');
    expect(out).not.toContain('Tap Add');
  });
});

describe('summary and gate', () => {
  const summary: DashboardSummary = {
    verified_usd_accounts: 2,
    total_remaining_usd: 1234.5,
    active_providers: 2,
    last_mac_sync_at: null,
    last_cloud_refresh_at: null,
  };

  it('renders the total with no helper copy', () => {
    const out = str(renderSummary(summary));
    expect(out).toContain('$1,234.50');
    expect(out).toContain('Verified USD balance');
    expect(str(renderSummary({ ...summary, verified_usd_accounts: 0 }))).toContain('Account readings');
    expect(out).toContain('2 reporting');
    expect(out).not.toContain('provider');
  });

  it('pairs the balance with a reporting count and a written sync state', () => {
    const out = str(renderSummary({ ...summary, last_cloud_refresh_at: '2025-11-29T11:58:00.000Z' }));
    expect(out).toContain('class="summary-meta" data-sync="live"');
    expect(out).toContain('2 reporting');
    /* No bare dot: the state is text, and only the offline case tints. */
    expect(out).not.toContain('summary-sync');
    const offline = str(renderSummary(summary, { offline: true }));
    expect(offline).toContain('data-sync="offline"');
    expect(offline).toContain('Offline');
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

  it('names the refresh in progress and keeps its control focusable', () => {
    const out = str(renderTopbar({ theme: 'light', view: 'dashboard', refreshing: true }));
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('aria-label="Checking accounts"');
    expect(out).toContain('data-phase="checking"');
  });
});

describe('provider templates', () => {
  const PLAN_IDS: TemplateId[] = ['codex', 'claude', 'grok', 'antigravity', 'gemini', 'higgsfieldplan', 'raycast'];
  const API_IDS: TemplateId[] = [
    'openai',
    'claudeplatform',
    'refuseless',
    'openrouter',
    'deepseek',
    'tavily',
    'exa',
    'apify',
    'scrapecreators',
    'serper',
    'brightdata',
    'typesafe',
    'higgsfield',
    'elevenlabs',
    'fishaudio',
    'kieai',
    'scaledown',
    'commandcode',
    'opencode',
    'opendesign',
    'custom',
  ];

  it('ships all 28 templates split into plans and APIs', () => {
    /* Source order is not render order: the sheet groups plans first. Assert
       the two groups by id, and that together they cover every template once. */
    expect(PLAN_TEMPLATES.map((template) => template.id)).toEqual(PLAN_IDS);
    expect(API_TEMPLATES.map((template) => template.id)).toEqual(API_IDS);
    expect([...PLAN_IDS, ...API_IDS].sort()).toEqual(TEMPLATES.map((template) => template.id).sort());
    expect(TEMPLATES).toHaveLength(28);
    /* Four Mac-sync plans; Gemini, a plan row, saves through the key path. */
    for (const id of ['codex', 'claude', 'grok', 'antigravity'] as const) {
      expect(templateById(id)).toMatchObject({ kind: 'mac_plan', group: 'plan' });
    }
    expect(templateById('gemini')).toMatchObject({ kind: 'gemini_key', group: 'plan' });
    /* Two plan rows save a key or a typed balance, so a plan group alone must
       never route them to OAuth. */
    expect(templateById('raycast')).toMatchObject({ kind: 'api_key', group: 'plan', providerId: 'raycast' });
    expect(templateById('higgsfieldplan')).toMatchObject({ kind: 'manual_credits', group: 'plan', providerId: 'higgsfield-plan' });
    expect(templateById('openai')).toMatchObject({ kind: 'openai_budget', providerId: 'openai' });
    expect(templateById('claudeplatform')).toMatchObject({ kind: 'api_key', providerId: 'claudeplatform' });
    expect(templateById('exa')).toMatchObject({ kind: 'api_key', providerId: 'exa' });
    expect(templateById('custom')).toMatchObject({ kind: 'custom_endpoint' });
  });

  it('routes the manual plan and cookie plan through their own forms', () => {
    /* A picker tap on a plan-grouped row must land on the form that can save
       it: the manual plan takes typed credits, Raycast takes a session cookie. */
    expect(templateRoute('higgsfieldplan')).toMatchObject({ view: 'template-form' });
    expect(templateRoute('raycast')).toMatchObject({ view: 'template-form' });
    expect(templateRoute('codex')).toMatchObject({ view: 'oauth' });
    expect(templateRoute('antigravity')).toMatchObject({ view: 'connect-mac' });
    const manual = parseTemplateForm({ ...templateFormFor('higgsfieldplan'), creditBalance: '40', budget: '100' });
    expect(manual.ok).toBe(true);
    if (manual.ok) {
      /* Non-USD allotment rides in `monthlyBudget`; the vault still needs a secret. */
      expect(manual.body).toMatchObject({
        provider_id: 'higgsfield-plan', kind: 'api_key',
        config: { manual: true, secret: 'manual', creditBalance: 40, monthlyBudget: 100 },
      });
    }
    /* A blank balance is never inferred as zero, and a negative one is refused. */
    expect(parseTemplateForm(templateFormFor('higgsfieldplan'))).toMatchObject({ ok: false, field: 'creditBalance' });
    expect(parseTemplateForm({ ...templateFormFor('higgsfieldplan'), creditBalance: '-1' }))
      .toMatchObject({ ok: false, field: 'creditBalance' });
    /* An optional renewal date is the user's own: blank stays absent, a real
       date is normalized, and a typo is refused rather than silently dropped. */
    const dated = parseTemplateForm({ ...templateFormFor('higgsfieldplan'), creditBalance: '40', renewalAt: '2026-12-28' });
    if (dated.ok) expect(dated.body.config.renewalAt).toBe(new Date('2026-12-28').toISOString());
    expect(dated.ok && 'renewalAt' in manual.body.config).toBe(false);
    const blankDate = parseTemplateForm({ ...templateFormFor('higgsfieldplan'), creditBalance: '40', renewalAt: '   ' });
    if (blankDate.ok) expect(blankDate.body.config).not.toHaveProperty('renewalAt');
    expect(parseTemplateForm({ ...templateFormFor('higgsfieldplan'), creditBalance: '40', renewalAt: 'soon' }))
      .toMatchObject({ ok: false, field: 'renewalAt' });
    /* Raycast demands its cookie by name, not a generic key. */
    const raycast = parseTemplateForm(templateFormFor('raycast'));
    expect(raycast.ok).toBe(false);
    if (!raycast.ok) expect(raycast.message).toBe('Session cookie is required.');
  });

  it('gives every template a distinct logo mark and signature accent', () => {
    for (const template of TEMPLATES) {
      const mark = str(providerMark(template.key, 22));
      expect(mark).toContain('<svg class="mark"');
      expect(mark).toContain(template.key === 'claudeplatform' ? 'fill="#FFFFFF"' : 'currentColor');
    }
    /* Each template draws its own path geometry, not a shared placeholder. */
    const marks = new Set(TEMPLATES.map((template) => str(providerMark(template.key, 22))));
    expect(marks.size).toBe(TEMPLATES.length);

    const expected: Record<TemplateId, string> = {
      codex: '#10A37F',
      claude: '#D97757',
      grok: '#F59E0B',
      antigravity: '#7C3AED',
      gemini: '#4285F4',
      openai: '#10A37F',
      claudeplatform: '#D97757',
      refuseless: '#DC2626',
      openrouter: '#6366F1',
      deepseek: '#4D6BFE',
      tavily: '#0EA5E9',
      exa: '#1D4ED8',
      apify: '#00B37E',
      scrapecreators: '#F97316',
      serper: '#16A34A',
      brightdata: '#2563EB',
      typesafe: '#14B8A6',
      higgsfield: '#E11D48',
      higgsfieldplan: '#BE123C',
      raycast: '#FF6363',
      elevenlabs: '#111827',
      fishaudio: '#0891B2',
      kieai: '#4F46E5',
      scaledown: '#6D28D9',
      commandcode: '#0EA5E9',
      opencode: '#8B5CF6',
      opendesign: '#EC4899',
      custom: '#255429',
    };
    for (const template of TEMPLATES) expect(brandFor(template.providerId).accent).toBe(expected[template.id]);
  });

  it('offers provider search and setup methods when adding the first account', () => {
    const out = str(renderEmptyDashboard());
    expect(out).toContain('class="first-account"');
    expect(out).toContain('Add your first account');
    expect(out).toContain('id="first-account-filter"');
    expect(out).toContain('aria-controls="first-account-results"');
    expect(out).toContain('class="sheet-row-hint">Sign in<');
    expect(out).toContain('class="sheet-row-hint">Mac<');
    const searched = str(renderEmptyDashboard('google'));
    expect(searched).toContain('data-id="antigravity"');
    expect(searched).not.toContain('data-id="openai"');
    expect(str(renderEmptyDashboard('no matches'))).toContain('No providers match');
    expect(out).toContain('data-action="pick-template"');
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(TEMPLATES.length);
    expect(out).toContain('Plans');
    expect(out).toContain('APIs');
    expect(out).not.toContain('Tap Add');
  });

  it('renders provider search results with real logos and accent tints', () => {
    const out = str(renderEmptyDashboard());
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(TEMPLATES.length);
    expect(out).toContain('data-group="plan"');
    expect(out).toContain('data-group="api"');
    expect(out).toContain('ChatGPT Plan');
    expect(out).toContain('OpenAI API');
    expect(out).toContain('Anthropic');
    expect(out).toContain('Antigravity');
    expect(out).toContain('Command Code');
    expect(out).toContain('OpenCode');
    expect(out).toContain('Open Design');
    expect(out).toContain('Tavily');
    expect(out).toContain('JEV (TypeSafe)');
    expect(out).toContain('style="--accent:#DC2626"');
    expect(out).toContain('style="--accent:#EC4899"');
    expect(out).toContain('style="--accent:#7C3AED"');
    expect(out).toContain('<svg class="mark"');
  });

  it('renders the + sheet as a filterable list with Cancel, rows and chevrons', () => {
    const out = str(renderTemplatesScreen());
    expect(out).toContain('data-sheet');
    expect(out).toContain('class="sheet-backdrop" data-action="close-sheet"');
    expect(out).toContain('data-action="close-sheet">Cancel<');
    expect(out).toContain('id="sheet-title">Add account<');
    expect(out).toContain('data-filter="templates"');
    expect(out).toContain('placeholder="Filter providers..."');
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(TEMPLATES.length);
    expect((out.match(/class="sheet-row-chevron"/g) ?? []).length).toBe(TEMPLATES.length);
    expect(out).toContain('class="sheet-row-hint">Sign in<');
    expect(out).toContain('class="sheet-row-hint">Token<');
    expect(out).toContain('class="sheet-row-hint">Mac<');
    expect(out).toContain('class="sheet-row-hint">API key<');
    expect(out).toContain('class="sheet-row-hint">Cookie<');
    expect(out).toContain('ChatGPT Plan');
    expect(out).toContain('Grok Plan');
    expect(out).not.toContain('Generate Mac Code');
  });

  it('narrows the Add account list on a keystroke without dropping the input', () => {
    /* The typed filter matches titles, ids and aliases. */
    expect(filterTemplates('tav').map((t) => t.id)).toEqual(['tavily']);
    expect(filterTemplates('gem').map((t) => t.id)).toEqual(['gemini']);
    expect(filterTemplates('type').map((t) => t.id)).toEqual(['typesafe']);
    /* "search" is an alias shared by the search APIs. */
    expect(filterTemplates('search').map((t) => t.id)).toEqual(['tavily', 'exa', 'serper']);
    /* Case and spacing are ignored; an empty query keeps everything. */
    expect(filterTemplates('  ANTHROPIC ').map((t) => t.id)).toEqual(['claude', 'claudeplatform']);
    expect(filterTemplates('')).toHaveLength(TEMPLATES.length);
    expect(filterTemplates('zzz')).toHaveLength(0);
    expect(templateMatches(templateById('openai')!, 'chatgpt')).toBe(true);

    /* The full sheet keeps its search input while only rows are re-rendered. */
    const narrowed = str(renderTemplateList('tav'));
    expect(narrowed).toContain('data-id="tavily"');
    expect(narrowed).not.toContain('data-id="openai"');
    expect(narrowed).not.toContain('data-filter="templates"');
    const none = str(renderTemplateList('zzz'));
    expect(none).toContain('No providers match');
    expect(none).not.toContain('data-action="pick-template"');
  });

  it('routes plans to mobile sign-in, Antigravity to Mac, Grok to a token', () => {
    expect(templateRoute('codex')).toEqual({ view: 'oauth', templateId: 'codex' });
    expect(templateRoute('claude')).toEqual({ view: 'oauth', templateId: 'claude' });
    expect(templateRoute('grok')).toEqual({ view: 'grok-token', templateId: 'grok' });
    expect(templateRoute('antigravity')).toEqual({ view: 'connect-mac', templateId: 'antigravity' });
    expect(templateRoute('gemini').view).toBe('template-form');
    expect(templateRoute('deepseek').view).toBe('template-form');
    expect(templateAllowsMacSync(templateById('gemini')!)).toBe(true);
    expect(templateAllowsMacSync(templateById('opendesign')!)).toBe(true);
    expect(templateAllowsMacSync(templateById('tavily')!)).toBe(false);
    expect(addAccountAction(templateById('antigravity')!)).toBe('Mac');
  });

  it('builds account labels and sheet titles with the account tag', () => {
    expect(accountLabel('OpenAI API', '')).toBe('OpenAI API');
    expect(accountLabel('OpenAI API', '  Work ')).toBe('OpenAI API · Work');
    const form = { ...templateFormFor('openai'), accountName: 'Work' };
    expect(templateFormSheetTitle(form)).toBe('OpenAI API · Work');
    expect(templateFormSheetTitle(templateFormFor('openai'))).toBe('OpenAI API');
  });

  it('opens ChatGPT Plan as direct sign-in, not a Mac code', () => {
    expect(signInLabel('codex')).toBe('Sign in with ChatGPT');
    expect(signInLabel('claude')).toBe('Sign in with Claude');
    expect(pasteLabel('codex')).toBe('Paste callback URL');
    expect(pasteLabel('claude')).toBe('Paste code or setup token');

    /* Before the pre-fetch lands: a disabled, non-navigating placeholder. */
    const loading = str(renderOAuth(oauthFor('codex')));
    expect(loading).toContain('Preparing sign-in...');
    expect(loading).not.toContain('<a ');

    const out = str(renderOAuth({ ...oauthFor('codex'), authorizeUrl: 'https://auth.openai.com/oauth/authorize?x=1' }));
    expect(out).toContain('Sign in with ChatGPT');
    expect(out).toContain('Paste callback URL');
    expect(out).toContain('data-form="oauth"');
    expect(out).toMatch(/>\s*Connect\s*</);
    expect(out).toContain('data-action="open-mac-sync">Or sync from Mac<');
    expect(out).not.toContain('Generate Mac Code');
    expect(out).not.toContain('generate-mac-code');
    expect(out).toContain('name="accountName"');
  });

  it('opens Claude Plan with a paste-code field', () => {
    const out = str(renderOAuth({ ...oauthFor('claude'), authorizeUrl: 'https://claude.ai/oauth/authorize?y=2' }));
    expect(out).toContain('Sign in with Claude');
    expect(out).toContain('Paste code or setup token');
    expect(out).toContain('data-action="open-mac-sync"');
    expect(out).not.toContain('Generate Mac Code');
  });

  it('renders the sign-in control as a real anchor once authorizeUrl is loaded (no window.open trap)', () => {
    const url = 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=abc&state=xyz';
    const out = str(renderOAuth({ ...oauthFor('codex'), authorizeUrl: url }));

    /* The regression under test: a native <a target=_blank>, never an async window.open. */
    expect(out).toContain(`<a`);
    expect(out).toContain(`href="${url.replace(/&/g, '&amp;')}"`);
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('Sign in with ChatGPT');
    expect(out).not.toContain('data-action="oauth-start"');
    expect(out).not.toContain('Preparing sign-in...');

    /* The copy-link fallback and the paste/Connect path stay right below. */
    expect(out).toContain('data-action="copy-oauth-link"');
    expect(out).toContain('Copy sign-in link');
    expect(out).toContain('data-form="oauth"');
    expect(out).toMatch(/>\s*Connect\s*</);
    expect(out).toContain('data-action="open-mac-sync">Or sync from Mac<');
  });

  it('shows a disabled placeholder while loading and a retry after a failed pre-fetch', () => {
    const loading = str(renderOAuth(oauthFor('claude')));
    expect(loading).toContain('Preparing sign-in...');
    expect(loading).toContain('data-action="oauth-start"');
    expect(loading).toMatch(/data-action="oauth-start"\s+disabled aria-busy="true"/);
    expect(loading).not.toContain('Copy sign-in link');

    const failed = str(renderOAuth({ ...oauthFor('claude'), authorizeError: 'Could not start sign-in.' }));
    expect(failed).toContain('Retry sign-in');
    expect(failed).toContain('Could not start sign-in.');
    expect(failed).not.toMatch(/data-action="oauth-start"\s+disabled/);
  });

  it('labels the OpenAI key field as an Admin key and warns off project keys', () => {
    const out = str(renderTemplateForm(templateFormFor('openai')));
    expect(out).toContain('Admin Key (sk-admin-...)');
    expect(out).toContain('sk-proj-');
  });

  it('gives Grok Plan a token field, an account name, and the Mac fallback', () => {
    const out = str(renderGrokToken(grokTokenFor('grok')));
    expect(out).toContain('data-form="grok"');
    expect(out).toContain('name="token"');
    expect(out).toContain('name="accountName"');
    /* The token field plus the shared, optional account-name field. */
    expect((out.match(/<input/g) ?? []).length).toBe(2);
    expect(out).toContain('data-action="open-mac-sync">Or sync from Mac<');
  });

  it('keeps the Mac sync sheet reachable as the fallback', () => {
    const out = str(renderConnectMac(connectMacFor('codex', 'https://box.example.com/api')));
    expect(out).toContain('Generate Mac Code');
    expect(out).toContain('data-action="generate-mac-code"');
    expect(out).toContain('https://box.example.com/api');
    expect(out).toContain('data-action="copy-endpoint"');
  });

  it('opens Antigravity as the Mac sync sheet and Gemini as a key form with Mac fallback', () => {
    const antigravity = reduceState(initialAppState('dark', false), {
      type: 'PICK_TEMPLATE',
      id: 'antigravity',
      workerUrl: 'https://box.example.com/api',
    });
    expect(antigravity.screen.kind).toBe('connect-mac');

    const gemini = reduceState(initialAppState('dark', false), {
      type: 'PICK_TEMPLATE',
      id: 'gemini',
      workerUrl: 'https://box.example.com/api',
    });
    expect(gemini.screen.kind).toBe('template-form');
    const sheet = str(renderTemplateForm(templateFormFor('gemini')));
    expect(sheet).toContain('API Key');
    expect(sheet).toContain('data-action="open-mac-sync">Or sync from Mac<');
  });

  it('shows the code and copy control once a Mac code exists', () => {
    const out = str(renderConnectMac({ ...connectMacFor('claude', 'https://box.example.com/api'), token: 'tok_mac' }));
    expect(out).toContain('tok_mac');
    expect(out).toContain('data-action="copy-mac-code"');
  });

  it('routes an API tap to a key form carrying the account-name field', () => {
    for (const id of API_IDS) {
      expect(templateRoute(id).view).toBe('template-form');
    }
    for (const id of [
      'refuseless',
      'openrouter',
      'deepseek',
      'tavily',
      'apify',
      'scrapecreators',
      'serper',
      'brightdata',
      'typesafe',
      'elevenlabs',
      'fishaudio',
      'kieai',
      'commandcode',
      'opencode',
    ] as const) {
      const out = str(renderTemplateForm(templateFormFor(id)));
      /* One key field plus the shared, optional account-name field. */
      expect((out.match(/<input/g) ?? []).length).toBe(2);
      expect(out).toContain('name="accountName"');
      expect(out).toContain('placeholder="Personal, Work..."');
      expect(out).toContain('name="secret"');
    }
    /* Exa adds a mandatory management Key ID beside its service key. */
    const exa = str(renderTemplateForm(templateFormFor('exa')));
    expect((exa.match(/<input/g) ?? []).length).toBe(5);
    expect(exa).toContain('name="apiKeyId"');
  });

  it('labels the Exa key field as a x-api-key service key and takes an ID plus budget', () => {
    const out = str(renderTemplateForm(templateFormFor('exa')));
    expect(out).toContain('Service Key (x-api-key)');
    expect(out).toContain('name="apiKeyId"');
    expect(out).toContain('API Key ID');
    expect(out).toContain('Monthly budget (USD)');
    expect(out).toContain('Reset day (1-31)');
    const form = parseTemplateForm({
      ...templateFormFor('exa'),
      secret: 'sk-x',
      apiKeyId: 'key-123',
      budget: '200',
      resetDay: '5',
    });
    expect(form.ok).toBe(true);
    if (form.ok) {
      expect(form.body).toMatchObject({ provider_id: 'exa', kind: 'api_key' });
      expect(form.body.config).toEqual({ secret: 'sk-x', apiKeyId: 'key-123', monthlyBudgetUSD: 200, resetDayOfMonth: 5 });
    }
    const noBudget = parseTemplateForm({ ...templateFormFor('exa'), secret: 'sk-x', apiKeyId: 'key-123', budget: '', resetDay: '' });
    if (noBudget.ok) expect(noBudget.body.config).toEqual({ secret: 'sk-x', apiKeyId: 'key-123' });
    /* The key id is mandatory: the usage endpoint needs it. */
    const missingId = parseTemplateForm({ ...templateFormFor('exa'), secret: 'sk-x' });
    expect(missingId.ok).toBe(false);
    if (!missingId.ok) expect(missingId.field).toBe('apiKeyId');
  });

  it('gives TypeSafe a key-or-cookie field and Higgsfield a key plus credit balance', () => {
    const typesafe = str(renderTemplateForm(templateFormFor('typesafe')));
    expect(typesafe).toContain('API Key or Session Cookie');
    expect(typesafe).toContain('console.typesafe.ai');
    expect(typesafe).toContain('api.typesafe.ai');

    const higgs = str(renderTemplateForm(templateFormFor('higgsfield')));
    expect(higgs).toContain('Manual credit balance');
    const withBalance = parseTemplateForm({ ...templateFormFor('higgsfield'), secret: 'hf-1', creditBalance: '40' });
    if (withBalance.ok) expect(withBalance.body.config).toEqual({ secret: 'hf-1', creditBalance: 40 });
    const plain = parseTemplateForm({ ...templateFormFor('higgsfield'), secret: 'hf-1' });
    if (plain.ok) expect(plain.body.config).toEqual({ secret: 'hf-1' });
    const badBalance = parseTemplateForm({ ...templateFormFor('higgsfield'), secret: 'hf-1', creditBalance: '-1' });
    expect(badBalance.ok).toBe(false);
  });

  it('gives the voice and media/SLM APIs a key form, and ScaleDown an optional budget', () => {
    for (const id of ['elevenlabs', 'fishaudio', 'kieai'] as const) {
      const out = str(renderTemplateForm(templateFormFor(id)));
      expect(out).toContain('name="secret"');
      expect((out.match(/<input/g) ?? []).length).toBe(2);
    }
    const scaledown = str(renderTemplateForm(templateFormFor('scaledown')));
    expect(scaledown).toContain('name="secret"');
    expect(scaledown).toContain('Monthly budget (USD)');
    expect((scaledown.match(/<input/g) ?? []).length).toBe(3);

    const withBudget = parseTemplateForm({ ...templateFormFor('scaledown'), secret: 'sd-1', budget: '25' });
    expect(withBudget.ok).toBe(true);
    if (withBudget.ok) expect(withBudget.body.config).toEqual({ secret: 'sd-1', monthlyBudgetUSD: 25 });
    const plain = parseTemplateForm({ ...templateFormFor('scaledown'), secret: 'sd-1', budget: '' });
    if (plain.ok) expect(plain.body.config).toEqual({ secret: 'sd-1' });
    const badBudget = parseTemplateForm({ ...templateFormFor('scaledown'), secret: 'sd-1', budget: '0' });
    expect(badBudget.ok).toBe(false);
  });

  it('matches the new voice, media, and SLM aliases in the provider filter', () => {
    expect(filterTemplates('tts').map((t) => t.id)).toEqual(['elevenlabs', 'fishaudio']);
    expect(filterTemplates('kie').map((t) => t.id)).toEqual(['kieai']);
    expect(filterTemplates('slm').map((t) => t.id)).toEqual(['scaledown']);
    expect(filterTemplates('jev').map((t) => t.id)).toEqual(['typesafe']);
  });

  it('saves a Gemini key with an optional display-only budget', () => {
    const withBudget = parseTemplateForm({ ...templateFormFor('gemini'), secret: 'AIza-1', budget: '50', resetDay: '3' });
    expect(withBudget.ok).toBe(true);
    if (withBudget.ok) expect(withBudget.body.config).toEqual({ secret: 'AIza-1', monthlyBudgetUSD: 50, resetDayOfMonth: 3 });
    const noBudget = parseTemplateForm({ ...templateFormFor('gemini'), secret: 'AIza-1', budget: '', resetDay: '' });
    if (noBudget.ok) expect(noBudget.body.config).toEqual({ secret: 'AIza-1' });
  });

  it('resolves a new-account label into the payload', () => {
    const work = parseTemplateForm({ ...templateFormFor('tavily'), secret: 'tvly-1', accountName: 'Work' });
    expect(work.ok).toBe(true);
    if (work.ok) expect(work.body.label).toBe('Tavily · Work');
    const plain = parseTemplateForm({ ...templateFormFor('tavily'), secret: 'tvly-1' });
    if (plain.ok) expect(plain.body.label).toBe('Tavily');
  });

  it('maps a multi-account provider id back to its base template', () => {
    expect(templateForProvider('openai:work')?.id).toBe('openai');
    expect(templateForProvider('codex:2')?.id).toBe('codex');
    expect(templateForProvider('exa:client')?.id).toBe('exa');
    expect(templateForProvider('nope:1')).toBeNull();
  });

  it('asks Anthropic for an admin key or sessionKey plus an optional budget', () => {
    const form = templateFormFor('claudeplatform');
    expect(form.budget).toBe('100');
    expect(form.resetDay).toBe('1');
    expect(templateById('claudeplatform')?.kind).toBe('api_key');

    const out = str(renderTemplateForm(form));
    expect(out).toContain('Admin key (sk-ant-admin-...) or sessionKey');
    expect(out).toContain('name="secret"');
    expect(out).toContain('Monthly budget (USD)');
    expect(out).toContain('Reset day (1-31)');
    expect(out).toContain('value="100"');
    expect(out).not.toContain('api_key');

    /* Budget fields are optional: no aria-required on either. */
    const budgetInput = out.slice(out.indexOf('name="budget"'), out.indexOf('/>', out.indexOf('name="budget"')));
    expect(budgetInput).not.toContain('required');
  });

  it('saves the Anthropic budget into config while keeping kind api_key', () => {
    const withBudget = parseTemplateForm({ ...templateFormFor('claudeplatform'), secret: 'sk-ant-admin-1', budget: '250', resetDay: '15' });
    expect(withBudget.ok).toBe(true);
    if (withBudget.ok) {
      expect(withBudget.body).toMatchObject({ provider_id: 'claudeplatform', kind: 'api_key' });
      expect(withBudget.body.config).toEqual({ secret: 'sk-ant-admin-1', monthlyBudgetUSD: 250, resetDayOfMonth: 15 });
    }

    /* Blank budget means prepaid credits only: neither config field is written. */
    const noBudget = parseTemplateForm({ ...templateFormFor('claudeplatform'), secret: 'sessionKey=abc', budget: '', resetDay: '' });
    expect(noBudget.ok).toBe(true);
    if (noBudget.ok) expect(noBudget.body.config).toEqual({ secret: 'sessionKey=abc' });

    /* Budget with a blank reset day still settles on day 1. */
    const defaultDay = parseTemplateForm({ ...templateFormFor('claudeplatform'), secret: 'k', budget: '50', resetDay: '' });
    expect(defaultDay.ok).toBe(true);
    if (defaultDay.ok) expect(defaultDay.body.config).toEqual({ secret: 'k', monthlyBudgetUSD: 50, resetDayOfMonth: 1 });

    const badBudget = parseTemplateForm({ ...templateFormFor('claudeplatform'), secret: 'k', budget: '0', resetDay: '1' });
    expect(badBudget.ok).toBe(false);
    if (!badBudget.ok) expect(badBudget.field).toBe('budget');
    const badDay = parseTemplateForm({ ...templateFormFor('claudeplatform'), secret: 'k', budget: '50', resetDay: '32' });
    expect(badDay.ok).toBe(false);
    if (!badDay.ok) expect(badDay.field).toBe('resetDay');
    const noKey = parseTemplateForm({ ...templateFormFor('claudeplatform'), secret: '', budget: '', resetDay: '' });
    expect(noKey.ok).toBe(false);
    if (!noKey.ok) expect(noKey.field).toBe('secret');
  });

  it('asks Open Design for a browser session cookie, not an API key', () => {
    const out = str(renderTemplateForm(templateFormFor('opendesign')));
    expect(out).toContain('Session cookie');
    expect(out).not.toContain('API Key');
    /* The cookie field plus the shared, optional account-name field. */
    expect((out.match(/<input/g) ?? []).length).toBe(2);
    expect(out).toContain('name="secret"');
    expect(addAccountAction(templateById('opendesign')!)).toBe('Cookie');

    /* Same Mac fallback as Grok, right under the Save button. */
    expect(out).toContain('data-action="open-mac-sync">Or sync from Mac<');
    const other = str(renderTemplateForm(templateFormFor('deepseek')));
    expect(other).not.toContain('open-mac-sync');

    const missing = parseTemplateForm(templateFormFor('opendesign'));
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toBe('Session cookie is required.');
    const ok = parseTemplateForm({ ...templateFormFor('opendesign'), secret: 'session=xyz' });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.body.config).toEqual({ secret: 'session=xyz' });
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
    /* The optional organization id is a plain field, never required. */
    expect(out).toContain('name="organizationId"');
    expect(out).toContain('Organization ID (optional)');
  });

  it('records an optional OpenAI organization id and rejects a malformed one', () => {
    const base = { ...templateFormFor('openai'), secret: 'sk-admin', budget: '100', resetDay: '1' };
    const withOrg = parseTemplateForm({ ...base, organizationId: 'org-abc123' });
    expect(withOrg.ok).toBe(true);
    if (withOrg.ok) expect(withOrg.body.config).toMatchObject({ organizationId: 'org-abc123' });
    const blank = parseTemplateForm(base);
    expect(blank.ok).toBe(true);
    if (blank.ok) expect(blank.body.config).not.toHaveProperty('organizationId');
    const bad = parseTemplateForm({ ...base, organizationId: 'team-1' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.field).toBe('organizationId');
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

  it('offers Add another account from the Connected Providers section', () => {
    const withEntries = str(renderSettings({ ...defaultSettingsState(), entries: [entry] }));
    expect(withEntries).toContain('Add another account');
    expect(withEntries).toMatch(/data-action="add-entry"[\s\S]*Add another account/);
    /* The action is present even in the empty state, so a second account is one tap. */
    const empty = str(renderSettings(defaultSettingsState()));
    expect(empty).toContain('Add another account');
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

  it('puts copy feedback inside the active sheet or secret dialog', () => {
    const mac = str(renderConnectMac({ ...connectMacFor('codex', 'https://box.example/api'), token: 'device-fixture' }));
    const oauth = str(renderOAuth({ ...oauthFor('codex'), authorizeUrl: 'https://auth.example/authorize' }));
    const secret = str(renderSecretDialog('device-fixture', false));
    for (const [action, markup] of [
      ['copy-token', secret], ['copy-mac-code', mac], ['copy-endpoint', mac], ['copy-oauth-link', oauth],
    ]) {
      expect(markup).toContain(`data-action="${action}"`);
      expect(markup).toMatch(new RegExp(`id="${action}-status"[^>]*role="status"`));
    }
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

  it('round-trips the dashboard through the current cache key', () => {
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
    expect(readDashboardCache(storage)).toBeNull();
    for (const row of [null, 5, { ...snapshot(), display_name: {} }, { ...snapshot(), remaining_usd: 'unknown' }]) {
      storage.setItem(DASH_CACHE_KEY, JSON.stringify({ ...dashboard, snapshots: [row] }));
      expect(readDashboardCache(storage)).toBeNull();
    }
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

  it('never leaks one identity\'s readings into the next session, even on colliding ids', () => {
    /* Identity A caches a personal balance and a saved tag on account ids that
       identity B will also use. Nothing account-scoped survives a sign-out. */
    const storage = new MemoryStorage();
    const identityA: DashboardResponse = {
      snapshots: [snapshot({ provider_id: 'codex:personal', display_name: 'ChatGPT · Personal', remaining_usd: 999 })],
      summary: { total_remaining_usd: 999, active_providers: 1, last_mac_sync_at: null, last_cloud_refresh_at: null },
    };
    writeDashboardCache(storage, identityA);
    const beforeSignOut = reduceState(
      reduceState(initialAppState('dark', false), { type: 'BOOT', cached: identityA, theme: 'dark' }),
      { type: 'SET_FILTER_TAG', tag: 'Personal' },
    );
    expect(readDashboardCache(storage)).toEqual(identityA);

    const signedOut = reduceState(beforeSignOut, { type: 'SIGN_OUT' });
    /* The reducer drops the in-memory dashboard and the tag, and the loader
       branch (asserted in the boot test) clears the persisted cache. Mirror
       that call here so the storage is in the exact post-sign-out state. */
    clearDashboardCache(storage);
    expect(signedOut.dashboard).toBeNull();
    expect(signedOut.filterTag).toBeNull();
    expect(readDashboardCache(storage)).toBeNull();

    /* Identity B boots on the same browser: it starts empty, not on A's $999. */
    const identityB = reduceState(signedOut, { type: 'BOOT', cached: readDashboardCache(storage), theme: 'dark' });
    expect(identityB.screen).toEqual({ kind: 'loading' });
    expect(identityB.dashboard).toBeNull();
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
    expect(main).toContain('api.vault.save(id, { ...parsed.body, provider_id: screen.editing?.provider_id ?? id }');
    expect(main).toContain("type: 'CLOSE_FLOW'");
  });

  it('filters the Add account list live without re-rendering the input', () => {
    /* The filter repaints only the list body, so the focused input survives. */
    expect(main).toContain('document.getElementById(`${location}-results`)');
    expect(main).toContain('renderTemplateList(input.value, location)');
    expect(main).toContain("target.dataset.filter === 'templates'");
    expect(main).toContain("document.addEventListener('input'");
    expect(main).not.toContain('innerHTML = renderTemplatesScreen');
  });

  it('derives a new account id and keeps an edited entry id', () => {
    expect(main).toContain('screen.editing?.id ?? await nextAccountId(parsed.body.provider_id, working.accountName)');
    expect(main).toContain('templateFormSheetTitle(screen.form)');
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

  it('shows the focus ring on :focus-visible only, never on a touch tap', () => {
    const css = readFileSync('app/src/ui/styles.css', 'utf8');
    /* The keyboard ring lives on :focus-visible… */
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--brand-action\)/);
    /* …and a focused-but-not-visible card paints no inner ring on iOS. */
    expect(css).toMatch(/\.provider-hit:focus:not\(:focus-visible\)\s*\{[^}]*outline:\s*none/);
    /* No bare `:focus {` rule that iOS would match on every tap. */
    expect(css).not.toMatch(/(^|\n)\s*:focus\s*\{/);
  });

  it('animates the sheet with the iOS curve and honors reduced motion', () => {
    const css = readFileSync('app/src/ui/styles.css', 'utf8');
    expect(css).toContain('cubic-bezier(0.32, 0.72, 0, 1)');
    expect(css).toContain('280ms');
    expect(css).toContain('background: rgb(6 10 7 / 0.5)');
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

  it('boots to the dashboard from cache and waits for a session without one', () => {
    expect(reduceState(initialAppState('dark', false), { type: 'BOOT', cached: null, theme: 'dark' }).screen).toEqual({
      kind: 'loading',
    });
    const cached = reduceState(initialAppState('dark', false), {
      type: 'BOOT',
      cached: populated,
      theme: 'light',
    });
    expect(cached.screen).toEqual({ kind: 'dashboard' });
    expect(cached.dashboard).toEqual(populated);
    expect(cached.dashboardConfirmed).toBe(false);
    expect(cached.theme).toBe('light');
  });

  it('keeps saved readings unconfirmed until the next online dashboard response', () => {
    const offline = reduceState(dash, { type: 'SET_OFFLINE', offline: true });
    const lateResponse = reduceState(offline, { type: 'LOADED', dashboard: populated });
    const reconnect = reduceState(lateResponse, { type: 'SET_OFFLINE', offline: false });
    expect(reconnect.dashboardConfirmed).toBe(false);
    const refreshed = reduceState(reconnect, { type: 'LOADED', dashboard: populated });
    expect(refreshed.dashboardConfirmed).toBe(true);
    expect(reduceState(refreshed, { type: 'LOAD_FAILED', message: 'Unavailable' }).dashboardConfirmed).toBe(false);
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
    expect(state.screen.signIn.authorizeUrl).toBeNull();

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

  it('lets the Open Design cookie form fall back to Mac sync', () => {
    const formState = reduceState(dash, { type: 'PICK_TEMPLATE', id: 'opendesign', workerUrl: '' });
    expect(formState.screen.kind).toBe('template-form');
    const mac = reduceState(formState, { type: 'OPEN_MAC_SYNC', workerUrl: 'https://box.example.com/api' });
    expect(mac.screen.kind).toBe('connect-mac');
    if (mac.screen.kind !== 'connect-mac') throw new Error('expected connect-mac');
    expect(mac.screen.template.id).toBe('opendesign');
    expect(mac.screen.connect.workerUrl).toBe('https://box.example.com/api');

    /* Every other API form ignores the Mac link it does not render. */
    const deepseek = reduceState(dash, { type: 'PICK_TEMPLATE', id: 'deepseek', workerUrl: '' });
    expect(reduceState(deepseek, { type: 'OPEN_MAC_SYNC', workerUrl: 'u' }).screen.kind).toBe('template-form');
  });

  it('resets everything to the gate on a 401 and on sign-out', () => {
    const busy = reduceState(
      { ...dash, settingsLoaded: true, newSecret: { token: 'tok', copied: false }, settings: { ...emptySettings(), entries: [entry()] } },
      { type: 'OPEN_SETTINGS' },
    );
    /* A tag filter from the signed-in identity never survives the gate. */
    const filtered = reduceState(busy, { type: 'SET_FILTER_TAG', tag: 'Client A' });
    expect(reduceState(filtered, { type: 'UNAUTH_401' }).filterTag).toBeNull();
    expect(reduceState(filtered, { type: 'SIGN_OUT' }).filterTag).toBeNull();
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
    expect((out.match(/data-action="pick-template"/g) ?? []).length).toBe(TEMPLATES.length);
    expect(out).toContain('placeholder="Filter providers..."');
    expect(out).toContain('data-action="close-sheet">Cancel<');
    expect(out).toContain('class="sheet-backdrop" data-action="close-sheet"');
    expect(out).toContain('Add account');
    expect(out).toContain('Plans');
    expect(out).toContain('APIs');
    expect(out).not.toContain('first-account-title');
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
    expect(app).toContain('max-width: var(--max-width)');
    expect(app).toContain('width: 100%');
    expect(app).toContain('box-sizing: border-box');
  });

  it('lets the brand shrink while the actions stay fixed', () => {
    const brand = rule('.brand');
    expect(brand).toContain('min-width: 0');
    expect(brand).toContain('flex: 1 1 max-content');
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

  it('wraps a long card error instead of stretching the card past 393px', () => {
    const error = rule('.card-error');
    /* A pill that never wraps forces every card wider than the iPhone viewport. */
    expect(error).not.toContain('white-space: nowrap');
    expect(error).toContain('white-space: normal');
    expect(error).toContain('overflow-wrap: anywhere');
    expect(error).toContain('word-break: break-word');
    expect(error).toContain('max-width: 100%');
    expect(error).toContain('width: fit-content');
    expect(error).toContain('box-sizing: border-box');
    expect(error).toContain('align-items: flex-start');
    const text = rule('.card-error-text');
    expect(text).not.toContain('white-space: nowrap');
    expect(text).toContain('overflow-wrap: anywhere');
  });

  it('keeps the summary band, account tag and filter row inside 375px', () => {
    const blockFor = (selector: string): string => {
      for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (match[1].split(',').map((s) => s.trim()).includes(selector)) return `{${match[2]}}`;
      }
      throw new Error(`no rule for ${selector}`);
    };
    /* Each new flex/grid row can shrink; none forces the card wider. */
    for (const selector of ['.summary', '.summary-head', '.summary-value', '.summary-meta', '.provider-title', '.account-tag', '.field', '.input']) {
      const row = blockFor(selector);
      expect(row, selector).toContain('min-width: 0');
    }
    /* Fixed rem type follows the user's preferred text size and wraps on narrow screens. */
    expect(blockFor('.summary-value')).toContain('overflow-wrap: anywhere');
    /* Preserve the account name even when a sibling account has a similar prefix. */
    expect(blockFor('.account-tag')).toContain('overflow-wrap: anywhere');
    expect(blockFor('.account-tag')).toContain('max-width: 100%');
    /* The filter input is a full-width control that cannot overflow the sheet. */
    expect(blockFor('.input')).toContain('width: 100%');
  });

  it('guards the account-name field and its tap target', () => {
    const field = rule('.field');
    expect(field).toContain('min-width: 0');
    const input = rule('.input');
    expect(input).toContain('min-height: var(--tap)');
    expect(input).toContain('width: 100%');
    /* Settings' Add another account is a 48px row, not an inline link. */
    const action = rule('.section-action');
    expect(action).toContain('min-height: var(--tap)');
  });

  it('lets every card row shrink instead of pushing the card right', () => {
    /* Combined selectors (e.g. `.provider, .provider-card`) span several
       tokens, so match the selector list rather than a single `X {` prefix. */
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const blockFor = (selector: string): string => {
      for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = match[1].split(',').map((s) => s.trim());
        if (selectors.includes(selector)) return `{${match[2]}}`;
      }
      throw new Error(`no rule found for ${selector}`);
    };
    /* The rules that actually exist: the dead aliases were removed with the
       markup they described, so the test tracks the shipped selectors. */
    for (const selector of ['.card', '.provider', '.provider-hit', '.provider-head', '.limit-row', '.card-foot', '.view-bar', '.organize-panel', '.card-organize', '.account-note']) {
      const row = blockFor(selector);
      expect(row, selector).toContain('min-width: 0');
      expect(row, selector).toContain('max-width: 100%');
      expect(row, selector).toContain('box-sizing: border-box');
    }
    /* New controls follow the 44px-plus target and never force the card wider. */
    for (const selector of ['.tag-chip', '.account-step', '.view-chip', '.organize-chip']) {
      const row = blockFor(selector);
      expect(row, selector).toContain('min-height: 2.75rem');
    }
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

/* ---------- Add account sheet: parsed DOM + real click routing ---------- */

/**
 * A miniature DOM: enough attribute parsing and `closest()` to prove a tap
 * inside the bottom sheet reaches the `data-action` router with the right id.
 */
class MiniElement {
  readonly tag: string;
  readonly attrs = new Map<string, string>();
  readonly children: MiniElement[] = [];
  readonly text: string[] = [];
  parent: MiniElement | null = null;
  classes = new Set<string>();

  constructor(tag: string) {
    this.tag = tag.toLowerCase();
  }

  get dataset(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of this.attrs) {
      if (!name.startsWith('data-')) continue;
      out[name.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
    }
    return out;
  }

  closest(selector: string): MiniElement | null {
    if (selector !== '[data-action]') throw new Error(`unsupported selector: ${selector}`);
    let node: MiniElement | null = this;
    while (node) {
      if (node.attrs.has('data-action')) return node;
      node = node.parent;
    }
    return null;
  }

  findAll(predicate: (element: MiniElement) => boolean, out: MiniElement[] = []): MiniElement[] {
    if (predicate(this)) out.push(this);
    for (const child of this.children) child.findAll(predicate, out);
    return out;
  }

  /** True when a tap could not land: the sheet must never sit inside `inert`. */
  blocked(): boolean {
    let node: MiniElement | null = this;
    while (node) {
      if (node.attrs.has('inert') || node.attrs.get('aria-hidden') === 'true') return true;
      node = node.parent;
    }
    return false;
  }
}

const VOID_TAGS = new Set(['area', 'br', 'circle', 'hr', 'img', 'input', 'link', 'meta', 'path', 'rect', 'source']);
const decodeEntities = (text: string): string =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** Parse the app's own markup the way a browser tokenizes attributes. */
function parseDom(source: string): MiniElement {
  const root = new MiniElement('#document');
  const stack: MiniElement[] = [root];
  let index = 0;

  while (index < source.length) {
    const open = source.indexOf('<', index);
    const text = source.slice(index, open === -1 ? source.length : open);
    if (text.trim()) stack[stack.length - 1]!.text.push(decodeEntities(text.trim()));
    if (open === -1) break;

    if (source.startsWith('<!--', open)) {
      index = source.indexOf('-->', open) + 3;
      continue;
    }

    const close = source.indexOf('>', open);
    if (close === -1) throw new Error('unterminated tag');
    const inner = source.slice(open + 1, close);

    if (inner.startsWith('/')) {
      const name = inner.slice(1).trim().toLowerCase();
      while (stack.length > 1 && stack[stack.length - 1]!.tag !== name) stack.pop();
      if (stack.length > 1) stack.pop();
      index = close + 1;
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const nameMatch = /^[a-zA-Z0-9-]+/.exec(body);
    if (!nameMatch) throw new Error(`bad tag: ${inner}`);
    const node = new MiniElement(nameMatch[0]);

    const attrPattern = /([a-zA-Z0-9_:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^^\s"'>]+)))?/g;
    attrPattern.lastIndex = nameMatch[0].length;
    for (let attr = attrPattern.exec(body); attr; attr = attrPattern.exec(body)) {
      /* A bare attribute (`inert`, `required`) is present with an empty value. */
      node.attrs.set(attr[1]!.toLowerCase(), decodeEntities(attr[2] ?? attr[3] ?? attr[4] ?? ''));
    }
    if (node.attrs.has('class')) {
      for (const cls of node.attrs.get('class')!.split(/\s+/)) if (cls) node.classes.add(cls);
    }

    const parent = stack[stack.length - 1]!;
    node.parent = parent;
    parent.children.push(node);
    if (!VOID_TAGS.has(node.tag) && !selfClosing) stack.push(node);
    index = close + 1;
  }

  return root;
}

describe('Add account sheet taps (parsed DOM + routing)', () => {
  const sheetDom = (): MiniElement => parseDom(str(renderTemplatesScreen()));
  const rowFor = (root: MiniElement, id: string): MiniElement => {
    const row = root
      .findAll((element) => element.attrs.get('data-action') === 'pick-template')
      .find((element) => element.dataset.id === id);
    expect(row, `row ${id}`).toBeTruthy();
    return row!;
  };

  it('emits row attributes the browser reads as real ids, never double-escaped', () => {
    const out = str(renderTemplatesScreen());
    expect(out).not.toContain('&quot;');
    expect(out).toContain('data-id="codex"');

    const root = sheetDom();
    const ids = root
      .findAll((element) => element.attrs.get('data-action') === 'pick-template')
      .map((element) => element.dataset.id);
    /* Rows render grouped: plans, then APIs. Together they are every template. */
    expect(ids).toEqual([...PLAN_TEMPLATES, ...API_TEMPLATES].map((template) => template.id));
    expect(ids.sort()).toEqual(TEMPLATES.map((template) => template.id).sort());
    for (const id of ids) expect(templateById(id!)).not.toBeNull();
  });

  it('climbs from the badge or label inside a row to the row itself', () => {
    const root = sheetDom();
    const row = rowFor(root, 'codex');
    const badge = row.findAll((element) => element.classes.has('provider-badge'))[0]!;
    const chevron = row.findAll((element) => element.classes.has('sheet-row-chevron'))[0]!;
    for (const child of [badge, chevron, row]) {
      expect(child.closest('[data-action]')).toBe(row);
      expect(child.closest('[data-action]')!.dataset.id).toBe('codex');
    }
  });

  it('keeps the Add account sheet outside the inert shell', () => {
    /* The shell paints the dashboard and gets `inert`; the sheet is its sibling. */
    const root = parseDom(
      str(
        renderScaffold({
          inert: true,
          header: renderTopbar({ theme: 'dark', view: 'templates' }),
          body: html`<main class="stack"></main>`,
          overlay: renderTemplatesScreen(),
        }),
      ),
    );
    const app = root.findAll((element) => element.classes.has('app'))[0]!;
    expect(app.attrs.has('inert')).toBe(true);
    expect(rowFor(root, 'claude').blocked()).toBe(false);
    expect(root.findAll((element) => element.classes.has('sheet-row'))).toHaveLength(TEMPLATES.length);

    /* Nested inside the shell instead, every row tap would be dead on iOS. */
    const trapped = parseDom(
      str(renderScaffold({ inert: true, header: html``, body: renderTemplatesScreen() })),
    );
    expect(rowFor(trapped, 'claude').blocked()).toBe(true);
  });

  it('dispatches PICK_TEMPLATE for every row and lands on its follow-up screen', () => {
    for (const template of TEMPLATES) {
      const root = sheetDom();
      const events: AppEvent[] = [];
      const before = reduceState(initialAppState('dark', false), { type: 'OPEN_TEMPLATES' });
      expect(handleClick(rowFor(root, template.id), recorder(events))).toBe(true);
      expect(events).toEqual([{ type: 'PICK_TEMPLATE', id: template.id, workerUrl: 'https://box.example.com/api' }]);

      const after = reduceState(before, events[0]!);
      /* Antigravity is Mac-only. A plan row signs in only when its kind is
         mac_plan, so Gemini, Raycast and Higgsfield Plan keep their own
         forms instead of being sent to an OAuth screen they cannot finish. */
      const expected =
        template.id === 'antigravity'
          ? 'connect-mac'
          : template.kind === 'mac_plan' && template.group === 'plan'
            ? template.id === 'grok'
              ? 'grok-token'
              : 'oauth'
            : 'template-form';
      expect(after.screen.kind).toBe(expected);
      if (after.screen.kind !== 'templates') {
        expect(after.screen).toMatchObject({ kind: expected, template: { id: template.id } });
      }
    }
  });

  it('opens ChatGPT Plan and Claude Plan as direct mobile sign-in sheets', () => {
    for (const [id, label] of [
      ['codex', 'Sign in with ChatGPT'],
      ['claude', 'Sign in with Claude'],
    ] as const) {
      const root = sheetDom();
      const events: AppEvent[] = [];
      handleClick(rowFor(root, id), recorder(events));
      const screen = reduceState(initialAppState('dark', false), events[0]!).screen;
      if (screen.kind !== 'oauth') throw new Error(`expected oauth for ${id}`);

      const sheet = str(renderSheetFrame({ title: screen.template.title }, renderOAuth(screen.signIn)));
      expect(sheet).toContain('Preparing sign-in...');
      expect(sheet).toContain('data-form="oauth"');
      expect(sheet).toContain(pasteLabel(screen.template.id));
      expect(sheet).toContain('name="accountName"');

      /* Once the URL arrives the control is a real anchor, which iOS cannot block. */
      const ready = str(
        renderSheetFrame(
          { title: screen.template.title },
          renderOAuth({ ...screen.signIn, authorizeUrl: `https://auth.example.com/${id}?a=1` }),
        ),
      );
      expect(ready).toContain('href="https://auth.example.com/' + id + '?a=1"');
      expect(ready).toContain('target="_blank"');
      expect(ready).toContain('rel="noopener noreferrer"');
      expect(ready).toContain(label);
      expect(ready).not.toContain('data-action="oauth-start"');
    }
  });

  it('opens Grok Plan as the token sheet', () => {
    const root = sheetDom();
    const events: AppEvent[] = [];
    handleClick(rowFor(root, 'grok'), recorder(events));
    const screen = reduceState(initialAppState('dark', false), events[0]!).screen;
    if (screen.kind !== 'grok-token') throw new Error('expected grok-token');
    const sheet = str(renderSheetFrame({ title: screen.template.title }, renderGrokToken(screen.form)));
    expect(sheet).toContain('data-form="grok"');
    expect(sheet).toContain('name="token"');
    expect(sheet).toContain('name="accountName"');
    expect((sheet.match(/<input/g) ?? []).length).toBe(2);
  });

  it('opens a key form with the account-name field for every API row', () => {
    for (const template of API_TEMPLATES) {
      const root = sheetDom();
      const events: AppEvent[] = [];
      handleClick(rowFor(root, template.id), recorder(events));
      const screen = reduceState(initialAppState('dark', false), events[0]!).screen;
      if (screen.kind !== 'template-form') throw new Error(`expected template-form for ${template.id}`);
      const sheet = str(renderSheetFrame({ title: screen.template.title }, renderTemplateForm(screen.form)));
      expect(sheet).toContain('data-form="template"');
      expect(sheet).toContain('name="secret"');
      expect(sheet).toContain('name="accountName"');
      /* Every form names what its secret field wants, in plain words. */
      expect(sheet).toMatch(/API Key|Admin [Kk]ey|Service Key|Session [Cc]ookie/);
    }
  });

  it('closes to the dashboard from Cancel and from the dimmed backdrop', () => {
    for (const key of ['sheet-cancel', 'sheet-backdrop'] as const) {
      const root = sheetDom();
      const control = root.findAll((element) => element.classes.has(key))[0]!;
      const events: AppEvent[] = [];
      expect(handleClick(control, recorder(events))).toBe(true);
      expect(events).toEqual([{ type: 'CLOSE_FLOW' }]);
      expect(reduceState(initialAppState('dark', false), events[0]!).screen).toEqual({ kind: 'dashboard' });
    }
  });

  it('refuses a malformed data-id instead of falling through to a blank screen', () => {
    const bogus = parseDom('<div><button data-action="pick-template" data-id="&quot;codex&quot;"></button></div>');
    const events: AppEvent[] = [];
    expect(handleClick(bogus.findAll((element) => element.tag === 'button')[0]!, recorder(events))).toBe(false);
    expect(events).toEqual([]);
    expect(pickTemplateId('"codex"')).toBeNull();
    expect(pickTemplateId('codex')).toBe('codex');
  });

  it('ignores taps with no action owner or an unknown action', () => {
    for (const markup of ['<div><span>plain</span></div>', '<div><button data-action="teleport"></button></div>']) {
      const root = parseDom(markup);
      const target = root.findAll((element) => element.tag === 'span' || element.tag === 'button')[0]!;
      expect(handleClick(target, recorder([]))).toBe(false);
    }
    expect(handleClick(null, recorder([]))).toBe(false);
  });
});

/* ---------- data-action audit: every rendered action has a live handler ---------- */

describe('data-action audit', () => {
  /** Every screen the shell can render, with enough payload to arm each control. */
  const screens = (): Array<[string, string]> => [
    ['gate', str(renderGate(null))],
    ['gate error', str(renderGate('Session expired'))],
    ['templates', str(renderTemplatesScreen())],
    /* The dashboard is a summary, view bar + organize panel, tag row, and the
       cards — mirror all parts so the audit sees every rendered control. */
    ['dashboard', (() => {
      const auditLayout = {
        providers: [],
        accounts: [],
        hidden: ['apify:hidden'],
        tags: { refuseless: ['Team'] },
        notes: { refuseless: 'Primary' },
        views: [{ id: 'view:focus', name: 'Focus', categories: ['plans' as const], tags: [], brands: [], autoHideExhausted: true }],
      };
      const auditSnapshots = [
        snapshot({
          provider_id: 'antigravity',
          measurement_kind: 'quota',
          remaining_usd: null,
          remaining_percent: 40,
          details_json: JSON.stringify({
            groups: [
              { id: 'gemini-5h', group: 'Gemini Models', window: '5h', remaining_percent: 40 },
              { id: '3p-5h', group: 'Claude and GPT models', window: '5h', remaining_percent: 20 },
            ],
          }),
        }),
        snapshot({ provider_id: 'refuseless', details_json: '{"spent":1}' }),
        snapshot({ provider_id: 'apify:hidden' }),
      ];
      const auditView = resolveDashboardView(auditSnapshots, auditLayout, Date.now(), 'Team');
      return [
        str(renderSummary(
          { total_remaining_usd: 0, active_providers: 1, last_mac_sync_at: null, last_cloud_refresh_at: null },
          { snapshots: [snapshot({ provider_id: 'codex', measurement_kind: 'quota', remaining_usd: null, remaining_percent: 40, reset_at: null })], viewName: 'Available', exhaustedHiddenCount: 1 },
        )),
        str(renderUndoToast({ message: 'Removed.' })),
        str(renderViewBar(auditView, auditLayout, true)),
        str(renderTagFilter(auditLayout, 'Team')),
        str(renderProviderList(auditSnapshots, new Set(['refuseless']), false, auditLayout, new Map(), 'Team')),
      ].join('');
    })()],
    [
      'dashboard layout',
      str(renderDashboardLayout([
        snapshot({ provider_id: 'apify' }),
        snapshot({ provider_id: 'apify:work', display_name: 'Apify · Work' }),
      ], { providers: [], accounts: [], hidden: [], tags: {} })),
    ],
    ['topbar', str(renderTopbar({ theme: 'dark', view: 'dashboard', refreshing: false }))],
    [
      'settings',
      str(
        renderSettings({
          ...defaultSettingsState(),
          entries: [entry()],
          tokens: [
            { id: 'dev-1', name: 'Mac', last_seen_at: null, created_at: '2025-11-29T12:00:00.000Z' },
          ],
        }),
      ),
    ],
    ['secret dialog', str(renderSecretDialog('tok_live', false))],
    ...TEMPLATES.filter((t) => t.group === 'api').map(
      (t): [string, string] => [`form:${t.id}`, str(renderTemplateForm(templateFormFor(t.id)))],
    ),
    ['grok token', str(renderGrokToken(grokTokenFor('grok')))],
    ['connect mac before code', str(renderConnectMac(connectMacFor('codex', 'https://box.example.com')))],
    [
      'connect mac',
      str(renderConnectMac({ ...connectMacFor('codex', 'https://box.example.com/api'), token: 'tok_mac' })),
    ],
    [
      'oauth ready',
      str(renderOAuth({ ...oauthFor('codex'), authorizeUrl: 'https://auth.openai.com/oauth/authorize?x=1' })),
    ],
    ['oauth failed', str(renderOAuth({ ...oauthFor('claude'), authorizeError: 'Could not start sign-in.' }))],
    [
      'error screen',
      str(
        html`<main class="gate" id="main">
          <button type="button" data-action="reload">Try again</button>
        </main>`,
      ),
    ],
  ];

  const actionsIn = (markup: string): string[] =>
    [...markup.matchAll(/data-action="([^"]+)"/g)].map((match) => match[1]!);

  const formsIn = (markup: string): string[] =>
    [...markup.matchAll(/data-form="([^"]+)"/g)].map((match) => match[1]!);

  it('renders a control (action or form) on every screen', () => {
    for (const [name, markup] of screens()) {
      /* The gate signs in with an anchor (a native link iOS never blocks). */
      if (name.startsWith('gate')) expect(markup, name).toContain(`href="/api/auth/github"`);
      else expect(actionsIn(markup).length + formsIn(markup).length, name).toBeGreaterThan(0);
    }
  });

  it('binds every rendered form kind to a live submit handler', () => {
    const main = readFileSync('app/src/main.ts', 'utf8');
    const kinds = new Set<string>();
    for (const [, markup] of screens()) for (const kind of formsIn(markup)) kinds.add(kind);
    expect([...kinds].sort()).toEqual(['card-meta', 'grok', 'layout', 'layout-email', 'layout-note', 'layout-tags', 'oauth', 'save-view', 'template']);
    for (const kind of kinds) {
      expect(main, kind).toContain(`kind === '${kind}'`);
    }
  });

  it('hands every rendered action to a live handler', () => {
    const seen = new Set<string>();
    for (const [name, markup] of screens()) {
      for (const action of actionsIn(markup)) {
        seen.add(action);
        const target = parseDom(`<div><button data-action="${action}"></button></div>`).findAll(
          (element) => element.tag === 'button',
        )[0]!;
        /* A handler with the required data is a live route, not a dead attribute. */
        if (action === 'pick-template') target.attrs.set('data-id', 'codex');
        if (action === 'toggle-details' || action === 'toggle-hide-account') target.attrs.set('data-provider', 'refuseless');
        if (action === 'select-view' || action === 'delete-view') target.attrs.set('data-view-id', 'plans');
        if (action === 'toggle-category-filter' || action === 'toggle-hide-category') target.attrs.set('data-category', 'plans');
        if (action === 'toggle-hide-brand') target.attrs.set('data-brand', 'openai');
        if (action === 'toggle-hide-model') target.attrs.set('data-model', 'gemini models');
        if (action === 'update-credentials' || action === 'remove-provider') target.attrs.set('data-provider', 'refuseless');
        if (['edit-entry', 'delete-entry', 'revoke-token'].includes(action)) target.attrs.set('data-id', 'x');
        if (['copy-mac-code', 'copy-endpoint', 'copy-token'].includes(action)) target.attrs.set('data-token', 't');
        if (action === 'copy-oauth-link') target.attrs.set('data-url', 'https://auth.example.com/x');
        const events: AppEvent[] = [];
        expect(handleClick(target, recorder(events)), `${name}: ${action}`).toBe(true);
      }
    }
    /* The audit covers the whole router, not a lucky subset. */
    expect([...seen].sort()).toEqual(
      [
        'add-entry',
        'clear-hidden',
        'close-secret',
        'close-sheet',
        'copy-endpoint',
        'copy-mac-code',
        'copy-oauth-link',
        'copy-token',
        'delete-entry',
        'delete-view',
        'edit-entry',
        'filter-tag',
        'generate-mac-code',
        'logout',
        'new-code',
        'oauth-start',
        'open-mac-sync',
        'pick-template',
        'refresh',
        'reload',
        'remove-provider',
        'revoke-token',
        'select-view',
        'toggle-auto-hide',
        'toggle-category-filter',
        'toggle-details',
        'toggle-hide-account',
        'toggle-hide-brand',
        'toggle-hide-category',
        'toggle-hide-model',
        'toggle-organize',
        'toggle-theme',
        'toggle-view',
        'undo-hide',
        'update-credentials',
      ].sort(),
    );
  });

  it('routes the exhausted toggle on the view bar and both carousel directions', () => {
    const rows = [
      snapshot({ provider_id: 'codex:work', display_name: 'ChatGPT · Work', measurement_kind: 'quota', remaining_usd: null, limit_usd: null, remaining_percent: 40 }),
      snapshot({ provider_id: 'codex:personal', display_name: 'ChatGPT · Personal', measurement_kind: 'quota', remaining_usd: null, limit_usd: null, remaining_percent: 28 }),
      snapshot({ provider_id: 'codex:spent', display_name: 'ChatGPT · Spent', measurement_kind: 'quota', remaining_usd: null, limit_usd: null, remaining_percent: 0 }),
    ];
    const viewBarLayout = { providers: [], accounts: [], hidden: [], tags: {} };
    const viewBarDom = parseDom(str(renderViewBar(resolveDashboardView(rows, viewBarLayout, Date.now()), viewBarLayout, false)));
    const toggle = viewBarDom.findAll(element => element.attrs.get('data-action') === 'toggle-auto-hide')[0]!;
    expect(toggle.tag).toBe('button');
    const toggleEvents: AppEvent[] = [];
    expect(handleClick(toggle, recorder(toggleEvents))).toBe(true);
    expect(toggleEvents).toEqual([{ type: 'APP_ERROR', message: 'toggle-auto-hide' }]);

    /* A grouped card exposes a labeled Previous and Next, each a native button,
       so Enter/Space on either pages the carousel by keyboard. */
    const cardDom = parseDom(str(renderProviderList(rows, new Set(), false)));
    const steps = cardDom.findAll(element => element.classes.has('account-step'));
    expect(steps.map(step => step.tag)).toEqual(['button', 'button']);
    expect(steps.map(step => step.attrs.get('aria-label'))).toEqual([
      'Previous ChatGPT account', 'Next ChatGPT account',
    ]);
    expect(steps.map(step => step.attrs.get('value'))).toEqual(['-1', '1']);
    /* No explicit type: these sit in a form, so they submit by default and the
       form's submit handler (which reads the value) pages. */
    expect(steps.every(step => !step.attrs.has('type'))).toBe(true);
  });

  it('routes the sign-in retry button and the copy-link fallback', () => {
    const failed = parseDom(
      `<div>${str(renderOAuth({ ...oauthFor('codex'), authorizeError: 'Could not start sign-in.' }))}</div>`,
    );
    const retry = failed
      .findAll((element) => element.attrs.get('data-action') === 'oauth-start')
      .find((element) => !element.attrs.has('disabled'))!;
    const retryEvents: AppEvent[] = [];
    expect(handleClick(retry, recorder(retryEvents))).toBe(true);
    expect(retryEvents).toEqual([{ type: 'APP_ERROR', message: 'oauth-start' }]);

    const ready = parseDom(
      `<div>${str(renderOAuth({ ...oauthFor('claude'), authorizeUrl: 'https://claude.ai/oauth/authorize?y=2' }))}</div>`,
    );
    const copy = ready
      .findAll((element) => element.attrs.get('data-action') === 'copy-oauth-link')
      .find((element) => element.dataset.url === 'https://claude.ai/oauth/authorize?y=2')!;
    const copyEvents: AppEvent[] = [];
    expect(handleClick(copy, recorder(copyEvents))).toBe(true);
    expect(copyEvents).toEqual([
      { type: 'APP_ERROR', message: 'copy-oauth-link:https://claude.ai/oauth/authorize?y=2' },
    ]);
  });
});

/** Every handler records, so a wrong route shows up as an unexpected event. */
function recorder(events: AppEvent[]): ClickHandlers {
  const note = (message: string): void => {
    events.push({ type: 'APP_ERROR', message });
  };
  return {
    toggleTheme: () => note('toggle-theme'),
    toggleView: () => note('toggle-view'),
    refresh: () => note('refresh'),
    reload: () => note('reload'),
    toggleDetails: (providerId) => note(`toggle-details:${providerId}`),
    selectView: (viewId) => note(`select-view:${viewId}`),
    deleteView: (viewId) => note(`delete-view:${viewId}`),
    toggleAutoHide: () => note('toggle-auto-hide'),
    toggleOrganize: () => note('toggle-organize'),
    toggleCategoryFilter: (category) => note(`toggle-category-filter:${category}`),
    toggleHideCategory: (category) => note(`toggle-hide-category:${category}`),
    toggleHideBrand: (brand) => note(`toggle-hide-brand:${brand}`),
    toggleHideModel: (model) => note(`toggle-hide-model:${model}`),
    toggleHideAccount: (providerId) => note(`toggle-hide-account:${providerId}`),
    clearHidden: () => note('clear-hidden'),
    undoHide: () => note('undo-hide'),
    filterTag: (tag) => note(`filter-tag:${tag ?? 'all'}`),
    addEntry: () => note('add-entry'),
    pickTemplate: (id) => events.push({ type: 'PICK_TEMPLATE', id, workerUrl: 'https://box.example.com/api' }),
    oauthStart: () => note('oauth-start'),
    copyOauthLink: (url) => note(`copy-oauth-link:${url}`),
    openMacSync: () => note('open-mac-sync'),
    closeSheet: () => events.push({ type: 'CLOSE_FLOW' }),
    generateMacCode: () => note('generate-mac-code'),
    copyMacCode: (token) => note(`copy-mac-code:${token}`),
    copyEndpoint: (token) => note(`copy-endpoint:${token}`),
    editEntry: (id) => note(`edit-entry:${id}`),
    deleteEntry: (id) => note(`delete-entry:${id}`),
    updateCredentials: (providerId) => note(`update-credentials:${providerId}`),
    removeProvider: (providerId) => note(`remove-provider:${providerId}`),
    newCode: () => note('new-code'),
    revokeToken: (id) => note(`revoke-token:${id}`),
    copyToken: (token) => note(`copy-token:${token}`),
    closeSecret: () => note('close-secret'),
    logout: () => note('logout'),
  };
}

describe('account lifecycle regression cases', () => {
  it('uses an encoded path, an unencoded stable id and conditional credential writes', async () => {
    const calls: { path: string; options: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
      calls.push({ path, options });
      return Response.json({ ok: true });
    });
    try {
      const id = accountEntryId('tavily', 'Work');
      const data = { provider_id: id, label: 'Tavily · Work', kind: 'api_key' as const, config: { secret: 'fixture' } };
      await api.vault.save(id, data, 'create');
      await api.vault.save(id, data, 'update');
      await api.vault.remove(id);
      await api.oauth.complete('claude', 'fixture', { mode: 'update', id: 'claude:work', slug: 'work', label: 'Claude Plan · Work' });
      expect(calls[0].path).toBe('/api/vault/tavily%3Awork?refresh=1');
      expect(JSON.parse(String(calls[0].options.body)).provider_id).toBe('tavily:work');
      expect(calls[0].options.headers).toMatchObject({ 'If-None-Match': '*' });
      expect(calls[1].options.headers).toMatchObject({ 'If-Match': '*' });
      expect(calls[2].path).toBe('/api/vault/tavily%3Awork');
      expect(JSON.parse(String(calls[3].options.body))).toMatchObject({ mode: 'update', id: 'claude:work', slug: 'work' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('keeps a credential form open during dashboard updates and rejects late data after logout', () => {
    const data: DashboardResponse = { snapshots: [snapshot()], summary: { active_providers: 1, total_remaining_usd: 2, last_mac_sync_at: null, last_cloud_refresh_at: null } };
    const connected = reduceState(initialAppState('light', false), { type: 'LOADED', dashboard: data });
    const entry = { id: 'claude:work', provider_id: 'claude:work', label: 'Claude Plan · Work', kind: 'api_key' as const, configured: true, updated_at: '' };
    const reconnect = reduceState(connected, { type: 'PICK_TEMPLATE', id: 'claude', workerUrl: '', editing: entry });
    if (reconnect.screen.kind !== 'oauth') throw Error('Expected an OAuth form');
    expect(reconnect.screen.editing?.id).toBe('claude:work');
    expect(reconnect.screen.signIn.accountName).toBe('Work');
    expect(reduceState(reconnect, { type: 'LOADED', dashboard: data }).screen).toBe(reconnect.screen);
    expect(reduceState(reconnect, { type: 'LOAD_FAILED', message: 'Offline' }).screen).toBe(reconnect.screen);
    const loggedOut = reduceState(reconnect, { type: 'SIGN_OUT' });
    expect(reduceState(loggedOut, { type: 'LOADED', dashboard: data })).toBe(loggedOut);
  });
  it('labels configured money and budget headroom and retains the last successful observation', () => {
    const configured = str(renderProviderCard(snapshot({measurement_kind:'configured',remaining_usd:null,remaining_percent:null,limit_usd:100}), 0, false));
    expect(configured).toContain('Configured budget');
    expect(configured).toContain('$100.00');
    const headroom = str(renderProviderCard(snapshot({measurement_kind:'budget_headroom',status:'error',last_success_at:null}),0,false));
    expect(headroom).toContain('Budget remaining');
    expect(headroom).toContain('No reading');
  });
});
