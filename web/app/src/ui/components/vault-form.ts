import { attr, html, type Html } from '../../lib/html';
import type { VaultEntry, VaultKind } from '../../lib/types';

export interface VaultFormState {
  id: string | null;
  kind: VaultKind;
  error: string | null;
  busy: boolean;
  values: Record<string, string>;
}

export const EMPTY_FORM: VaultFormState = {
  id: null,
  kind: 'openai_budget',
  error: null,
  busy: false,
  values: {},
};

const KIND_LABEL: Record<VaultKind, string> = {
  openai_budget: 'OpenAI budget',
  api_key: 'API key',
  custom_endpoint: 'Custom endpoint',
};

export function formTitle(state: VaultFormState): string {
  const action = state.id ? 'Edit' : 'Add';
  return `${action} ${KIND_LABEL[state.kind]}`;
}

export function formValuesFromEntry(entry: VaultEntry): Record<string, string> {
  return {
    label: entry.label,
    providerId: entry.provider_id,
    monthlyBudgetUSD: entry.monthlyBudgetUSD !== undefined ? String(entry.monthlyBudgetUSD) : '100',
    resetDayOfMonth: entry.resetDayOfMonth !== undefined ? String(entry.resetDayOfMonth) : '1',
    url: entry.url ?? '',
    authHeader: entry.authHeader ?? '',
    authPrefix: entry.authPrefix ?? '',
    remainingPath: entry.remainingPath ?? '',
    limitPath: entry.limitPath ?? '',
    resetAtPath: entry.resetAtPath ?? '',
  };
}

export function defaultsForKind(kind: VaultKind): Record<string, string> {
  if (kind === 'openai_budget') {
    return {
      providerId: 'openai',
      label: 'OpenAI',
      monthlyBudgetUSD: '100',
      resetDayOfMonth: '1',
      adminApiKey: '',
    };
  }
  if (kind === 'api_key') {
    return { providerId: 'refuseless', label: 'Refuseless.com', secret: '' };
  }
  return {
    providerId: 'custom',
    label: '',
    url: '',
    authHeader: 'Authorization',
    authPrefix: 'Bearer',
    secret: '',
    remainingPath: '',
    limitPath: '',
    resetAtPath: '',
  };
}

export interface ParsedForm {
  ok: true;
  body: { provider_id: string; label: string; kind: VaultKind; config: Record<string, unknown> };
}
export interface ParsedFormError {
  ok: false;
  message: string;
  field?: string;
}

const text = (values: Record<string, string>, key: string): string => (values[key] ?? '').trim();

export function parseForm(state: VaultFormState): ParsedForm | ParsedFormError {
  const values = state.values;
  const providerId = text(values, 'providerId');
  const label = text(values, 'label');
  if (!providerId) return { ok: false, message: 'Provider ID is required.', field: 'providerId' };
  if (!label) return { ok: false, message: 'Display name is required.', field: 'label' };

  if (state.kind === 'openai_budget') {
    const budget = Number(values.monthlyBudgetUSD);
    const day = Number(values.resetDayOfMonth);
    const key = text(values, 'adminApiKey');
    if (!Number.isFinite(budget) || budget <= 0) {
      return { ok: false, message: 'Budget must be greater than 0.', field: 'monthlyBudgetUSD' };
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return { ok: false, message: 'Reset day must be a whole number from 1 to 31.', field: 'resetDayOfMonth' };
    }
    if (!key) {
      return { ok: false, message: 'Admin API key is required. It is never shown again, so re-enter it to save.', field: 'adminApiKey' };
    }
    return {
      ok: true,
      body: {
        provider_id: providerId,
        label,
        kind: state.kind,
        config: { monthlyBudgetUSD: budget, resetDayOfMonth: day, adminApiKey: key },
      },
    };
  }

  if (state.kind === 'api_key') {
    const secret = text(values, 'secret');
    if (!secret) return { ok: false, message: 'API key is required. It is never shown again, so re-enter it to save.', field: 'secret' };
    return {
      ok: true,
      body: { provider_id: providerId, label, kind: state.kind, config: { secret } },
    };
  }

  const url = text(values, 'url');
  const remainingPath = text(values, 'remainingPath');
  let validUrl = false;
  try {
    const parsed = new URL(url);
    validUrl = parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    validUrl = false;
  }
  if (!validUrl) {
    return { ok: false, message: 'Enter a valid HTTPS URL with no embedded credentials.', field: 'url' };
  }
  if (!remainingPath) {
    return { ok: false, message: 'Remaining path is required, for example credits.left.', field: 'remainingPath' };
  }
  const secret = text(values, 'secret');
  if (!secret) {
    // The API stores the secret inside the encrypted config and never returns it,
    // so every save must include one or auth would be silently dropped.
    return { ok: false, message: 'Secret is required. It is never shown again, so re-enter it to save.', field: 'secret' };
  }
  return {
    ok: true,
    body: {
      provider_id: providerId,
      label,
      kind: state.kind,
      config: {
        url,
        remainingPath,
        ...(text(values, 'limitPath') ? { limitPath: text(values, 'limitPath') } : {}),
        ...(text(values, 'resetAtPath') ? { resetAtPath: text(values, 'resetAtPath') } : {}),
        ...(text(values, 'authHeader') ? { authHeader: text(values, 'authHeader') } : {}),
        ...(text(values, 'authPrefix') ? { authPrefix: text(values, 'authPrefix') } : {}),
        ...(secret ? { secret } : {}),
      },
    },
  };
}

const input = (
  id: string,
  label: string,
  state: VaultFormState,
  opts: {
    type?: string;
    placeholder?: string;
    hint?: string;
    required?: boolean;
    autocomplete?: string;
    inputmode?: string;
    min?: string;
    max?: string;
  } = {},
): Html => {
  const value = state.values[id] ?? '';
  const invalid = state.error !== null && state.error.toLowerCase().includes(label.toLowerCase());
  return html`
    <div class="field">
      <label for="field-${id}">${label}${opts.required ? html`<span aria-hidden="true"> *</span>` : null}</label>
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
        ${attr(invalid && 'aria-invalid="true"')}
      />
      ${opts.hint ? html`<p class="hint" id="hint-${id}">${opts.hint}</p>` : null}
    </div>
  `;
};

export function renderVaultForm(state: VaultFormState): Html {
  const kinds: VaultKind[] = ['openai_budget', 'api_key', 'custom_endpoint'];
  const secretHint = state.id
    ? 'Re-enter the secret. Stored values are never shown again.'
    : 'Stored encrypted in the vault. Never returned to this page.';

  return html`
    <form class="form-grid" data-form="vault" novalidate>
      <div class="segmented" role="group" aria-label="Entry type">
        ${kinds.map(
          (kind) => html`
            <button
              type="button"
              data-action="pick-kind"
              data-kind="${kind}"
              aria-pressed="${state.kind === kind ? 'true' : 'false'}"
              ${state.id ? 'disabled' : ''}
            >
              ${KIND_LABEL[kind]}
            </button>
          `,
        )}
      </div>

      ${input('label', 'Display name', state, { required: true, placeholder: 'OpenAI' })}
      ${input('providerId', 'Provider ID', state, {
        required: true,
        placeholder: 'openai',
        hint: 'Short identifier used in sync payloads, for example openai or refuseless.',
      })}

      ${state.kind === 'openai_budget'
        ? html`
            <div class="form-row">
              ${input('monthlyBudgetUSD', 'Monthly budget (USD)', state, {
                type: 'number',
                inputmode: 'decimal',
                min: '1',
                placeholder: '100',
                required: true,
              })}
              ${input('resetDayOfMonth', 'Reset day', state, {
                type: 'number',
                inputmode: 'numeric',
                min: '1',
                max: '31',
                placeholder: '1',
                required: true,
              })}
            </div>
            ${input('adminApiKey', 'Admin API key', state, {
              type: 'password',
              autocomplete: 'off',
              placeholder: state.id ? 'Unchanged' : 'sk-admin-',
              hint: secretHint,
              required: true,
            })}
          `
        : null}

      ${state.kind === 'api_key'
        ? input('secret', 'API key', state, {
            type: 'password',
            autocomplete: 'off',
            hint: secretHint,
            required: !state.id,
          })
        : null}

      ${state.kind === 'custom_endpoint'
        ? html`
            ${input('url', 'Endpoint URL', state, {
              type: 'url',
              inputmode: 'url',
              placeholder: 'https://api.example.com/usage',
              required: true,
            })}
            <div class="form-row">
              ${input('authHeader', 'Auth header', state, { placeholder: 'Authorization' })}
              ${input('authPrefix', 'Auth prefix', state, { placeholder: 'Bearer' })}
            </div>
            ${input('secret', 'Secret', state, {
              type: 'password',
              autocomplete: 'off',
              hint: secretHint,
              required: true,
            })}
            ${input('remainingPath', 'Remaining path', state, {
              placeholder: 'credits.left',
              hint: 'Dot-separated JSON path to the remaining value.',
              required: true,
            })}
            <div class="form-row">
              ${input('limitPath', 'Limit path', state, { placeholder: 'credits.total' })}
              ${input('resetAtPath', 'Reset path', state, { placeholder: 'reset_at' })}
            </div>
          `
        : null}

      ${state.error
        ? html`<p class="form-error" role="alert" id="vault-form-error">${state.error}</p>`
        : null}

      <div class="form-actions">
        <button type="button" class="btn btn-secondary" data-action="close-vault">Cancel</button>
        <button type="submit" class="btn btn-primary" ${attr(state.busy && 'disabled aria-busy="true"')}>
          ${state.busy ? 'Saving' : 'Save entry'}
        </button>
      </div>
    </form>
  `;
}
