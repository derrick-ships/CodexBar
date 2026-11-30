import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { brandFor, providerMark, type ProviderKey } from '../../lib/providers';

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
    title: 'Claude Platform',
    group: 'api',
    kind: 'api_key',
    providerId: 'claudeplatform',
    defaults: {},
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
      <span class="provider-badge">${providerMark(template.key, 22)}</span>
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

/** The dedicated templates screen: the same grid, reachable from +, with a Back control. */
export function renderTemplatesScreen(): Html {
  return html`
    <main id="main" class="stack sheet">
      <div class="sheet-head">
        <button type="button" class="btn btn-secondary btn-sm" data-action="close-template">Back</button>
        <h2 class="sheet-title">Add provider</h2>
      </div>
      ${renderTemplateGrid()}
    </main>
  `;
}

export type TemplateRoute =
  | { view: 'connect-mac'; templateId: TemplateId }
  | { view: 'template-form'; form: TemplateFormState };

/** Where a tile tap lands: plans open Connect Mac, APIs open their key form. */
export function templateRoute(id: TemplateId): TemplateRoute {
  const template = templateById(id);
  if (template && template.group === 'plan') return { view: 'connect-mac', templateId: id };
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
  const key = template.key;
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

  return html`
    <form class="form-grid template-form" data-form="template" novalidate style="--accent:${brand.accent}">
      <div class="template-form-head">
        <span class="provider-badge">${providerMark(key, 22)}</span>
        <h2 class="modal-title">${templateFormTitle(state)}</h2>
      </div>

      ${
        state.templateId === 'openai'
          ? html`
              ${keyField('Admin Key', 'sk-admin-')}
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
        state.templateId === 'claudeplatform' ||
        state.templateId === 'refuseless' ||
        state.templateId === 'openrouter' ||
        state.templateId === 'deepseek' ||
        state.templateId === 'commandcode' ||
        state.templateId === 'opencode' ||
        state.templateId === 'opendesign'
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
        <button type="button" class="btn btn-secondary" data-action="close-template">Cancel</button>
        <button type="submit" class="btn btn-primary" ${attr(state.busy && 'disabled aria-busy="true"')}>
          ${state.busy ? 'Saving' : 'Save'}
        </button>
      </div>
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

/** One-tap Connect Mac: one big button, the code, and the Worker URL. */
export function renderConnectMac(state: ConnectMacState): Html {
  const template = templateById(state.templateId);
  if (!template) return html``;
  const brand = brandFor(template.providerId);

  return html`
    <div class="connect-sheet" style="--accent:${brand.accent}">
      <div class="template-form-head">
        <span class="provider-badge">${providerMark(template.key, 22)}</span>
        <h2 class="modal-title">${template.title}</h2>
      </div>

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

      <button type="button" class="btn btn-secondary btn-block" data-action="close-template">Cancel</button>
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
    if (!secret) return { ok: false, message: 'API Key is required.', field: 'secret' };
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
