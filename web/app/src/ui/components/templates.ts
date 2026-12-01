import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { brandFor, providerMark, type ProviderKey } from '../../lib/providers';
import { renderSheetFrame, renderSheetLink, renderSheetRow } from './sheet';

export type TemplateId =
  | 'codex'
  | 'claude'
  | 'grok'
  | 'openai'
  | 'claudeplatform'
  | 'refuseless'
  | 'openrouter'
  | 'deepseek'
  | 'commandcode'
  | 'opencode'
  | 'opendesign'
  | 'custom';

export type TemplateGroup = 'plan' | 'api';

export interface ProviderTemplate {
  id: TemplateId;
  key: ProviderKey;
  title: string;
  group: TemplateGroup;
  kind: 'api_key' | 'openai_budget' | 'custom_endpoint' | 'mac_plan';
  providerId: string;
  defaults: Record<string, string>;
}

export const TEMPLATES: ProviderTemplate[] = [
  {
    id: 'codex',
    key: 'codex',
    title: 'ChatGPT Plan',
    group: 'plan',
    kind: 'mac_plan',
    providerId: 'codex',
    defaults: {},
  },
  {
    id: 'claude',
    key: 'claude',
    title: 'Claude Plan',
    group: 'plan',
    kind: 'mac_plan',
    providerId: 'claude',
    defaults: {},
  },
  {
    id: 'grok',
    key: 'grok',
    title: 'Grok Plan',
    group: 'plan',
    kind: 'mac_plan',
    providerId: 'grok',
    defaults: {},
  },
  {
    id: 'openai',
    key: 'openai',
    title: 'OpenAI API',
    group: 'api',
    kind: 'openai_budget',
    providerId: 'openai',
    defaults: { monthlyBudgetUSD: '100', resetDayOfMonth: '1' },
  },
  {
    id: 'claudeplatform',
    key: 'claudeplatform',
    title: 'Anthropic',
    group: 'api',
    kind: 'api_key',
    providerId: 'claudeplatform',
    defaults: { monthlyBudgetUSD: '100', resetDayOfMonth: '1' },
  },
  {
    id: 'refuseless',
    key: 'refuseless',
    title: 'Refuseless',
    group: 'api',
    kind: 'api_key',
    providerId: 'refuseless',
    defaults: {},
  },
  {
    id: 'openrouter',
    key: 'openrouter',
    title: 'OpenRouter',
    group: 'api',
    kind: 'api_key',
    providerId: 'openrouter',
    defaults: {},
  },
  {
    id: 'deepseek',
    key: 'deepseek',
    title: 'DeepSeek',
    group: 'api',
    kind: 'api_key',
    providerId: 'deepseek',
    defaults: {},
  },
  {
    id: 'commandcode',
    key: 'commandcode',
    title: 'Command Code',
    group: 'api',
    kind: 'api_key',
    providerId: 'commandcode',
    defaults: {},
  },
  {
    id: 'opencode',
    key: 'opencode',
    title: 'OpenCode',
    group: 'api',
    kind: 'api_key',
    providerId: 'opencode',
    defaults: {},
  },
  {
    id: 'opendesign',
    key: 'opendesign',
    title: 'Open Design',
    group: 'api',
    kind: 'api_key',
    providerId: 'opendesign',
    defaults: {},
  },
  {
    id: 'custom',
    key: 'custom',
    title: 'Custom',
    group: 'api',
    kind: 'custom_endpoint',
    providerId: 'custom',
    defaults: { authHeader: 'Authorization', authPrefix: 'Bearer' },
  },
];

export const PLAN_TEMPLATES = TEMPLATES.filter((template) => template.group === 'plan');
export const API_TEMPLATES = TEMPLATES.filter((template) => template.group === 'api');

export function templateById(id: string): ProviderTemplate | null {
  return TEMPLATES.find((template) => template.id === id) ?? null;
}

/**
 * The template a `data-id` names, or null. Exact match only: a stray quote,
 * space or casing from a bad attribute is a miss, never a silent default.
 */
export function pickTemplateId(id: string | null | undefined): TemplateId | null {
  const template = id ? templateById(id) : null;
  return template ? template.id : null;
}

function renderTile(template: ProviderTemplate): Html {
  const brand = brandFor(template.providerId);
  return html`
    <button
      type="button"
      role="listitem"
      class="template-card"
      data-action="pick-template"
      data-id="${template.id}"
      data-group="${template.group}"
      style="--accent:${brand.accent}"
      aria-label="${template.title}"
    >
      <span class="provider-badge" data-brand="${template.key}">${providerMark(template.key, 22)}</span>
      <span class="template-title">${template.title}</span>
    </button>
  `;
}

/** Two compact sections (Plans, APIs) with no prose. */
export function renderTemplateGrid(): Html {
  return html`
    <div class="template-sections">
      <section class="template-section" aria-labelledby="templates-plans">
        <h3 class="template-section-title" id="templates-plans">Plans</h3>
        <div class="template-grid" role="list">${PLAN_TEMPLATES.map(renderTile)}</div>
      </section>
      <section class="template-section" aria-labelledby="templates-apis">
        <h3 class="template-section-title" id="templates-apis">APIs</h3>
        <div class="template-grid" role="list">${API_TEMPLATES.map(renderTile)}</div>
      </section>
    </div>
  `;
}

/** Empty dashboard body: the live template grid sits in the thumb zone. */
export function renderEmptyDashboard(): Html {
  return html`<div class="thumb-deck">${renderTemplateGrid()}</div>`;
}

/** The two-word action shown at the right of each Add account row. */
export function addAccountAction(template: ProviderTemplate): string {
  if (template.id === 'grok') return 'Token';
  if (template.id === 'opendesign') return 'Cookie';
  if (template.group === 'plan') return 'Sign in';
  return 'API key';
}

function addAccountRow(template: ProviderTemplate): Html {
  const brand = brandFor(template.providerId);
  return renderSheetRow({
    action: 'pick-template',
    title: template.title,
    hint: addAccountAction(template),
    attributes: html`data-id="${template.id}" data-group="${template.group}"`,
    badge: providerMark(template.key, 22),
    brand: template.key,
    accent: brand.accent,
  });
}

/**
 * The + sheet: one clean list, plans first. Tapping a row replaces this sheet
 * with that provider's sign-in or key form, which always keeps Cancel.
 */
export function renderTemplatesScreen(): Html {
  const rows = [...PLAN_TEMPLATES, ...API_TEMPLATES];
  return renderSheetFrame(
    { title: 'Add account' },
    html`
      <div class="sheet-groups">
        <h3 class="sheet-group-title" id="add-account-plans">Plans</h3>
        <div class="sheet-rows" role="list" aria-labelledby="add-account-plans">
          ${PLAN_TEMPLATES.map((template) => html`<div role="listitem">${addAccountRow(template)}</div>`)}
        </div>
        <h3 class="sheet-group-title" id="add-account-apis">APIs</h3>
        <div class="sheet-rows" role="list" aria-labelledby="add-account-apis">
          ${API_TEMPLATES.map((template) => html`<div role="listitem">${addAccountRow(template)}</div>`)}
        </div>
      </div>
      <p class="sr-only">${rows.length} providers</p>
    `,
  );
}

export type TemplateRoute =
  | { view: 'oauth'; templateId: TemplateId }
  | { view: 'grok-token'; templateId: TemplateId }
  | { view: 'template-form'; form: TemplateFormState };

/** Where a row tap lands: plans sign in on the phone, Grok takes a token, APIs take a key. */
export function templateRoute(id: TemplateId): TemplateRoute {
  const template = templateById(id);
  if (template && template.group === 'plan') {
    return template.id === 'grok' ? { view: 'grok-token', templateId: id } : { view: 'oauth', templateId: id };
  }
  return { view: 'template-form', form: templateFormFor(id) };
}

/* ---------- API key forms ---------- */

export interface TemplateFormState {
  templateId: TemplateId;
  editing: boolean;
  secret: string;
  budget: string;
  resetDay: string;
  url: string;
  path: string;
  limitPath: string;
  resetAtPath: string;
  error: string | null;
  busy: boolean;
}

export function templateFormTitle(state: TemplateFormState): string {
  const template = templateById(state.templateId);
  return template ? template.title : 'Provider';
}

export function renderTemplateForm(state: TemplateFormState): Html {
  const template = templateById(state.templateId);
  if (!template || template.group !== 'api') return html``;
  const brand = brandFor(template.providerId);

  const field = (
    id: string,
    label: string,
    value: string,
    opts: {
      type?: string;
      inputmode?: string;
      placeholder?: string;
      min?: string;
      max?: string;
      required?: boolean;
      autocomplete?: string;
    } = {},
  ): Html => html`
    <div class="field">
      <label for="field-${id}">${label}</label>
      <input
        class="input"
        id="field-${id}"
        name="${id}"
        type="${opts.type ?? 'text'}"
        value="${value}"
        placeholder="${opts.placeholder ?? ''}"
        ${attr(opts.required && 'required aria-required="true"')}
        ${opts.autocomplete ? html`autocomplete="${opts.autocomplete}"` : null}
        ${opts.inputmode ? html`inputmode="${opts.inputmode}"` : null}
        ${opts.min ? html`min="${opts.min}"` : null}
        ${opts.max ? html`max="${opts.max}"` : null}
        spellcheck="false"
      />
    </div>
  `;

  const keyField = (label: string, placeholder: string): Html =>
    field('secret', label, state.secret, {
      type: 'password',
      autocomplete: 'off',
      placeholder: state.editing ? 'Unchanged' : placeholder,
      required: true,
    });

  /* The OpenAI form needs an org Admin key; a project key (sk-proj-…) cannot read org costs. */
  const adminKeyField = (): Html => html`
    ${field('secret', 'Admin Key (sk-admin-...)', state.secret, {
      type: 'password',
      autocomplete: 'off',
      placeholder: state.editing ? 'Unchanged' : 'sk-admin-...',
      required: true,
    })}
    <p class="field-hint">Project keys (sk-proj-...) cannot read organization costs.</p>
  `;

  /* Anthropic Console accepts either an admin key or a copied sessionKey cookie. */
  const claudePlatformKeyField = (): Html =>
    field('secret', 'Admin key (sk-ant-admin-...) or sessionKey', state.secret, {
      type: 'password',
      autocomplete: 'off',
      placeholder: state.editing ? 'Unchanged' : 'sk-ant-admin-...',
      required: true,
    });

  /* Optional monthly budget: leave blank to track prepaid credits only. */
  const optionalBudgetRow = (): Html => html`
    <div class="form-row">
      ${field('budget', 'Monthly budget (USD)', state.budget, {
        type: 'number',
        inputmode: 'decimal',
        min: '1',
        placeholder: '100',
      })}
      ${field('resetDay', 'Reset day (1-31)', state.resetDay, {
        type: 'number',
        inputmode: 'numeric',
        min: '1',
        max: '31',
        placeholder: '1',
      })}
    </div>
  `;

  return html`
    <form class="form-grid template-form" data-form="template" novalidate style="--accent:${brand.accent}">
      ${
        state.templateId === 'openai'
          ? html`
              ${adminKeyField()}
              <div class="form-row">
                ${field('budget', '$ per month', state.budget, {
                  type: 'number',
                  inputmode: 'decimal',
                  min: '1',
                  placeholder: '100',
                  required: true,
                })}
                ${field('resetDay', 'Reset day', state.resetDay, {
                  type: 'number',
                  inputmode: 'numeric',
                  min: '1',
                  max: '31',
                  placeholder: '1',
                  required: true,
                })}
              </div>
            `
          : null
      }

      ${
        state.templateId === 'claudeplatform'
          ? html`${claudePlatformKeyField()}${optionalBudgetRow()}`
          : null
      }

      ${
        state.templateId === 'opendesign'
          ? field('secret', 'Session cookie', state.secret, {
              type: 'password',
              autocomplete: 'off',
              placeholder: state.editing ? 'Unchanged' : 'Paste session cookie',
              required: true,
            })
          : null
      }

      ${
        state.templateId === 'refuseless' ||
        state.templateId === 'openrouter' ||
        state.templateId === 'deepseek' ||
        state.templateId === 'commandcode' ||
        state.templateId === 'opencode'
          ? keyField('API Key', '')
          : null
      }

      ${
        state.templateId === 'custom'
          ? html`
              ${field('url', 'URL', state.url, {
                type: 'url',
                inputmode: 'url',
                placeholder: 'https://api.example.com/usage',
                required: true,
              })}
              ${keyField('API Key', '')}
              <details class="advanced">
                <summary>Advanced</summary>
                ${field('path', 'Remaining path', state.path, {
                  placeholder: 'credits.left',
                  required: true,
                })}
                ${field('limitPath', 'Limit path', state.limitPath, { placeholder: 'credits.total' })}
                ${field('resetAtPath', 'Reset path', state.resetAtPath, { placeholder: 'reset_at' })}
              </details>
            `
          : null
      }

      ${state.error ? html`<p class="form-error" role="alert">${icons.warning()}${state.error}</p>` : null}

      <div class="form-actions">
        <button
          type="submit"
          class="btn btn-primary btn-block btn-xl"
          ${attr(state.busy && 'disabled aria-busy="true"')}
        >
          ${state.busy ? 'Saving' : 'Save'}
        </button>
      </div>

      ${
        state.templateId === 'opendesign'
          ? renderSheetLink('open-mac-sync', 'Or sync from Mac')
          : null
      }
    </form>
  `;
}

/* ---------- Connect Mac (plan) sheet ---------- */

export interface ConnectMacState {
  templateId: TemplateId;
  token: string | null;
  copied: boolean;
  workerUrl: string;
  error: string | null;
  busy: boolean;
}

export function connectMacFor(templateId: TemplateId, workerUrl: string): ConnectMacState {
  return { templateId, token: null, copied: false, workerUrl, error: null, busy: false };
}

/* ---------- Direct mobile sign-in (OAuth PKCE) ---------- */

export interface OAuthState {
  templateId: TemplateId;
  /** The callback URL or code the user pasted back. */
  input: string;
  /**
   * Pre-fetched authorize URL. iOS Safari blocks `window.open()` after an
   * `await`, so the sign-in control is a native `<a href>` bound to this value
   * once it exists — a real link is never popup-blocked.
   */
  authorizeUrl: string | null;
  /** Why the pre-fetch failed, so the sheet can offer a retry instead of a dead button. */
  authorizeError: string | null;
  started: boolean;
  busy: boolean;
  submitting: boolean;
  error: string | null;
}

export function oauthFor(templateId: TemplateId): OAuthState {
  return {
    templateId,
    input: '',
    authorizeUrl: null,
    authorizeError: null,
    started: false,
    busy: false,
    submitting: false,
    error: null,
  };
}

/** "Sign in with ChatGPT" / "Sign in with Claude" — the real provider name. */
export function signInLabel(templateId: TemplateId): string {
  return templateId === 'claude' ? 'Sign in with Claude' : 'Sign in with ChatGPT';
}

/**
 * The paste field label: a full callback URL for ChatGPT, a bare code — or a
 * 1-year `claude setup-token` (`sk-ant-oat...`) — for Claude.
 */
export function pasteLabel(templateId: TemplateId): string {
  return templateId === 'claude' ? 'Paste code or setup token' : 'Paste callback URL';
}

export function renderOAuth(state: OAuthState): Html {
  const template = templateById(state.templateId);
  if (!template || template.group !== 'plan') return html``;
  const brand = brandFor(template.providerId);
  const label = signInLabel(state.templateId);

  /*
   * The sign-in control is a real `<a href>` whenever we hold the URL: iOS
   * Safari (and a Home-Screen PWA) blocks `window.open()` that runs after an
   * `await`, but never blocks a native anchor navigation. The button is only
   * used while the URL is still loading or after a failed pre-fetch.
   */
  const signIn = state.authorizeUrl
    ? html`
        <a
          class="btn btn-primary btn-block btn-xl"
          href="${state.authorizeUrl}"
          target="_blank"
          rel="noopener noreferrer"
        >
          ${icons.external()}${label}
        </a>
      `
    : html`
        <button
          type="button"
          class="btn btn-primary btn-block btn-xl"
          data-action="oauth-start"
          ${attr(!state.authorizeError && 'disabled aria-busy="true"')}
        >
          ${icons.external()}${state.authorizeError ? 'Retry sign-in' : 'Preparing sign-in...'}
        </button>
      `;

  return html`
    <div class="connect-sheet" style="--accent:${brand.accent}">
      ${signIn}

      ${
        state.authorizeError
          ? html`<p class="form-error" role="alert">${icons.warning()}${state.authorizeError}</p>`
          : null
      }

      ${
        state.authorizeUrl
          ? html`
              <button
                type="button"
                class="btn btn-secondary btn-block"
                data-action="copy-oauth-link"
                data-url="${state.authorizeUrl}"
              >
                ${icons.copy()}Copy sign-in link
              </button>
            `
          : null
      }

      <form class="form-grid" data-form="oauth" novalidate>
        <div class="field">
          <label for="field-oauth-input">${pasteLabel(state.templateId)}</label>
          <input
            class="input"
            id="field-oauth-input"
            name="input"
            type="text"
            value="${state.input}"
            placeholder="${pasteLabel(state.templateId)}"
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            inputmode="${state.templateId === 'claude' ? 'text' : 'url'}"
          />
          ${
            state.templateId === 'claude'
              ? html`<p class="field-hint">After signing in, paste the code. Or paste a 1-year token from <code>claude setup-token</code> — it skips the exchange.</p>`
              : null
          }
        </div>

        ${state.error ? html`<p class="form-error" role="alert">${icons.warning()}${state.error}</p>` : null}

        <button
          type="submit"
          class="btn btn-primary btn-block"
          ${attr(state.submitting && 'disabled aria-busy="true"')}
        >
          ${state.submitting ? 'Connecting' : 'Connect'}
        </button>
      </form>

      ${renderSheetLink('open-mac-sync', 'Or sync from Mac')}
    </div>
  `;
}

/* ---------- Grok token ---------- */

export interface GrokTokenState {
  templateId: TemplateId;
  token: string;
  busy: boolean;
  error: string | null;
}

export function grokTokenFor(templateId: TemplateId): GrokTokenState {
  return { templateId, token: '', busy: false, error: null };
}

export function renderGrokToken(state: GrokTokenState): Html {
  const template = templateById(state.templateId);
  if (!template) return html``;
  const brand = brandFor(template.providerId);

  return html`
    <div class="connect-sheet" style="--accent:${brand.accent}">
      <form class="form-grid" data-form="grok" novalidate>
        <div class="field">
          <label for="field-grok-token">Paste token</label>
          <input
            class="input"
            id="field-grok-token"
            name="token"
            type="password"
            value="${state.token}"
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
          />
        </div>

        ${state.error ? html`<p class="form-error" role="alert">${icons.warning()}${state.error}</p>` : null}

        <button
          type="submit"
          class="btn btn-primary btn-block btn-xl"
          ${attr(state.busy && 'disabled aria-busy="true"')}
        >
          ${state.busy ? 'Connecting' : 'Connect'}
        </button>
      </form>

      ${renderSheetLink('open-mac-sync', 'Or sync from Mac')}
    </div>
  `;
}

/* ---------- Connect Mac (fallback sync) ---------- */

/** One-tap Connect Mac: one big button, the code, and the Worker URL. */
export function renderConnectMac(state: ConnectMacState): Html {
  const template = templateById(state.templateId);
  if (!template) return html``;
  const brand = brandFor(template.providerId);

  return html`
    <div class="connect-sheet" style="--accent:${brand.accent}">
      <button
        type="button"
        class="btn btn-primary btn-block btn-xl"
        data-action="generate-mac-code"
        ${attr(state.busy && 'disabled aria-busy="true"')}
      >
        ${state.busy ? 'Generating' : 'Generate Mac Code'}
      </button>

      ${
        state.token
          ? html`
              <div class="secret-box">
                <code class="secret-value" id="mac-code">${state.token}</code>
                <button
                  type="button"
                  class="btn btn-secondary btn-block"
                  data-action="copy-mac-code"
                  data-token="${state.token}"
                >
                  ${state.copied ? icons.check() : icons.copy()}${state.copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            `
          : null
      }

      <div class="field">
        <span class="field-label" id="worker-url-label">Worker URL</span>
        <div class="endpoint-row" aria-labelledby="worker-url-label">
          <code class="endpoint-value" id="worker-url">${state.workerUrl}</code>
          <button
            type="button"
            class="icon-btn"
            data-action="copy-endpoint"
            data-token="${state.workerUrl}"
            aria-label="Copy Worker URL"
          >
            ${icons.copy()}
          </button>
        </div>
      </div>

      ${state.error ? html`<p class="form-error" role="alert">${icons.warning()}${state.error}</p>` : null}
    </div>
  `;
}

/* ---------- Payloads ---------- */

export interface TemplatePayload {
  provider_id: string;
  label: string;
  kind: 'api_key' | 'openai_budget' | 'custom_endpoint';
  config: Record<string, unknown>;
}

export type TemplateParse = { ok: true; body: TemplatePayload } | { ok: false; message: string; field: string };

export function parseTemplateForm(state: TemplateFormState): TemplateParse {
  const template = templateById(state.templateId);
  if (!template) return { ok: false, message: 'Pick a provider.', field: 'secret' };
  if (template.group !== 'api') return { ok: false, message: 'Use Connect Mac.', field: 'secret' };
  const secret = state.secret.trim();

  if (template.kind === 'openai_budget') {
    const budget = Number(state.budget);
    const day = Number(state.resetDay);
    if (!Number.isFinite(budget) || budget <= 0) {
      return { ok: false, message: 'Enter an amount above 0.', field: 'budget' };
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return { ok: false, message: 'Reset day must be 1 to 31.', field: 'resetDay' };
    }
    if (!secret) return { ok: false, message: 'Admin Key is required.', field: 'secret' };
    return {
      ok: true,
      body: {
        provider_id: template.providerId,
        label: template.title,
        kind: 'openai_budget',
        config: { monthlyBudgetUSD: budget, resetDayOfMonth: day, adminApiKey: secret },
      },
    };
  }

  if (template.kind === 'api_key') {
    if (!secret) {
      const label = template.id === 'opendesign' ? 'Session cookie' : 'API Key';
      return { ok: false, message: `${label} is required.`, field: 'secret' };
    }
    /* Anthropic Console: an optional monthly budget turns the balance read into a
       spend-vs-budget figure; both fields stay on the existing api_key kind so
       no vault schema change is needed. */
    if (template.id === 'claudeplatform') {
      const budget = state.budget.trim();
      const resetDay = state.resetDay.trim();
      const config: Record<string, unknown> = { secret };
      if (budget) {
        const amount = Number(budget);
        if (!Number.isFinite(amount) || amount <= 0) {
          return { ok: false, message: 'Enter an amount above 0.', field: 'budget' };
        }
        config.monthlyBudgetUSD = amount;
        if (resetDay) {
          const day = Number(resetDay);
          if (!Number.isInteger(day) || day < 1 || day > 31) {
            return { ok: false, message: 'Reset day must be 1 to 31.', field: 'resetDay' };
          }
          config.resetDayOfMonth = day;
        } else {
          config.resetDayOfMonth = 1;
        }
      } else if (resetDay) {
        return { ok: false, message: 'Enter a monthly budget first.', field: 'budget' };
      }
      return {
        ok: true,
        body: {
          provider_id: template.providerId,
          label: template.title,
          kind: 'api_key',
          config,
        },
      };
    }
    return {
      ok: true,
      body: {
        provider_id: template.providerId,
        label: template.title,
        kind: 'api_key',
        config: { secret },
      },
    };
  }

  const url = state.url.trim();
  let validUrl = false;
  try {
    const parsed = new URL(url);
    validUrl = parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    validUrl = false;
  }
  if (!validUrl) return { ok: false, message: 'Enter an https URL.', field: 'url' };
  if (!state.path.trim()) return { ok: false, message: 'Remaining path is required.', field: 'path' };
  if (!secret) return { ok: false, message: 'API Key is required.', field: 'secret' };
  return {
    ok: true,
    body: {
      provider_id: template.providerId,
      label: template.title,
      kind: 'custom_endpoint',
      config: {
        url,
        remainingPath: state.path.trim(),
        ...(state.limitPath.trim() ? { limitPath: state.limitPath.trim() } : {}),
        ...(state.resetAtPath.trim() ? { resetAtPath: state.resetAtPath.trim() } : {}),
        authHeader: 'Authorization',
        authPrefix: 'Bearer',
        secret,
      },
    },
  };
}

export function templateFormFor(id: TemplateId, editing = false): TemplateFormState {
  const template = templateById(id);
  return {
    templateId: id,
    editing,
    secret: '',
    budget: template?.defaults.monthlyBudgetUSD ?? '100',
    resetDay: template?.defaults.resetDayOfMonth ?? '1',
    url: '',
    path: '',
    limitPath: '',
    resetAtPath: '',
    error: null,
    busy: false,
  };
}
