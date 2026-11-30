import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { brandFor, providerMark, type ProviderKey } from '../../lib/providers';
import type { VaultKind } from '../../lib/types';

export type TemplateId = 'openai' | 'refuseless' | 'openrouter' | 'deepseek' | 'custom';

export interface ProviderTemplate {
  id: TemplateId;
  key: ProviderKey;
  title: string;
  kind: VaultKind;
  providerId: string;
  defaults: Record<string, string>;
}

export const TEMPLATES: ProviderTemplate[] = [
  {
    id: 'openai',
    key: 'openai',
    title: 'OpenAI Credits',
    kind: 'openai_budget',
    providerId: 'openai',
    defaults: { monthlyBudgetUSD: '100', resetDayOfMonth: '1' },
  },
  {
    id: 'refuseless',
    key: 'refuseless',
    title: 'Refuseless',
    kind: 'api_key',
    providerId: 'refuseless',
    defaults: {},
  },
  {
    id: 'openrouter',
    key: 'openrouter',
    title: 'OpenRouter',
    kind: 'api_key',
    providerId: 'openrouter',
    defaults: {},
  },
  {
    id: 'deepseek',
    key: 'deepseek',
    title: 'DeepSeek',
    kind: 'api_key',
    providerId: 'deepseek',
    defaults: {},
  },
  {
    id: 'custom',
    key: 'custom',
    title: 'Custom',
    kind: 'custom_endpoint',
    providerId: 'custom',
    defaults: { authHeader: 'Authorization', authPrefix: 'Bearer' },
  },
];

export function templateById(id: string): ProviderTemplate | null {
  return TEMPLATES.find((template) => template.id === id) ?? null;
}

export function renderTemplateGrid(): Html {
  return html`
    <div class="template-grid" role="list">
      ${TEMPLATES.map((template) => {
        const brand = brandFor(template.providerId);
        return html`
          <button
            type="button"
            role="listitem"
            class="template-card"
            data-action="pick-template"
            data-id="${template.id}"
            style="--accent:${brand.accent}"
            aria-label="${template.title}"
          >
            <span class="provider-badge">${providerMark(template.key, 22)}</span>
            <span class="template-title">${template.title}</span>
          </button>
        `;
      })}
    </div>
  `;
}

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
  if (!template) return html``;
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

  return html`
    <form class="form-grid template-form" data-form="template" novalidate style="--accent:${brand.accent}">
      <div class="template-form-head">
        <span class="provider-badge">${providerMark(key, 22)}</span>
        <h2 class="modal-title">${templateFormTitle(state)}</h2>
      </div>

      ${
        state.templateId === 'openai'
          ? html`
              ${field('secret', 'Admin Key', state.secret, {
                type: 'password',
                autocomplete: 'off',
                placeholder: state.editing ? 'Unchanged' : 'sk-admin-',
                required: true,
              })}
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
        state.templateId === 'refuseless' || state.templateId === 'openrouter' || state.templateId === 'deepseek'
          ? field('secret', 'API Key', state.secret, {
              type: 'password',
              autocomplete: 'off',
              placeholder: state.editing ? 'Unchanged' : '',
              required: true,
            })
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
              ${field('secret', 'API Key', state.secret, {
                type: 'password',
                autocomplete: 'off',
                placeholder: state.editing ? 'Unchanged' : '',
                required: true,
              })}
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

export interface TemplatePayload {
  provider_id: string;
  label: string;
  kind: VaultKind;
  config: Record<string, unknown>;
}

export type TemplateParse = { ok: true; body: TemplatePayload } | { ok: false; message: string; field: string };

export function parseTemplateForm(state: TemplateFormState): TemplateParse {
  const template = templateById(state.templateId);
  if (!template) return { ok: false, message: 'Pick a provider.', field: 'secret' };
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
