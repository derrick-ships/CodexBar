import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { relativeTime } from '../../lib/format';
import type { DeviceToken, VaultEntry } from '../../lib/types';
import { formTitle, renderVaultForm, type VaultFormState } from './vault-form';

const KIND_NAME: Record<string, string> = {
  openai_budget: 'OpenAI budget',
  api_key: 'API key',
  custom_endpoint: 'Custom endpoint',
};

export interface SettingsState {
  entries: VaultEntry[];
  tokens: DeviceToken[];
  loadingEntries: boolean;
  loadingTokens: boolean;
  tokenName: string;
  tokenError: string | null;
  creatingToken: boolean;
  entryError: string | null;
  form: VaultFormState | null;
  login: string | null;
}

export function defaultSettingsState(): SettingsState {
  return {
    entries: [],
    tokens: [],
    loadingEntries: false,
    loadingTokens: false,
    tokenName: '',
    tokenError: null,
    creatingToken: false,
    entryError: null,
    form: null,
    login: null,
  };
}

function entrySub(entry: VaultEntry): string {
  if (entry.kind === 'openai_budget') {
    return `${entry.monthlyBudgetUSD !== undefined ? `$${entry.monthlyBudgetUSD}` : 'Budget'} · resets day ${entry.resetDayOfMonth ?? '—'}`;
  }
  if (entry.kind === 'custom_endpoint') return entry.url ?? 'Custom endpoint';
  return 'API key stored';
}

function renderEntry(entry: VaultEntry): Html {
  return html`
    <li class="card entry">
      <div class="entry-head">
        <div>
          <p class="entry-title">${entry.label}</p>
          <p class="entry-sub">${entrySub(entry)}</p>
        </div>
        <span class="kind-tag">${KIND_NAME[entry.kind] ?? entry.kind}</span>
      </div>
      ${
        entry.decrypt_error || entry.configured === false
          ? html`<p class="form-error" role="alert">
              ${icons.warning()}Could not decrypt — re-enter secret
            </p>`
          : null
      }
      <div class="entry-actions">
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          data-action="edit-entry"
          data-id="${entry.id}"
          aria-label="Edit ${entry.label}"
        >
          Edit
        </button>
        <button
          type="button"
          class="btn btn-danger btn-sm"
          data-action="delete-entry"
          data-id="${entry.id}"
          aria-label="Delete ${entry.label}"
        >
          ${icons.trash()}Delete
        </button>
      </div>
    </li>
  `;
}

function renderToken(token: DeviceToken): Html {
  return html`
    <li class="card token-row">
      <div>
        <p class="token-name">${token.name}</p>
        <p class="entry-sub">Created ${relativeTime(token.created_at)} · ${
          token.last_seen_at ? `last used ${relativeTime(token.last_seen_at)}` : 'never used'
        }</p>
      </div>
      <button
        type="button"
        class="btn btn-danger btn-sm"
        data-action="revoke-token"
        data-id="${token.id}"
        aria-label="Revoke token ${token.name}"
      >
        Revoke
      </button>
    </li>
  `;
}

export function renderSettings(state: SettingsState): Html {
  if (state.form) {
    return html`
      <main class="settings" id="main">
        <div class="section-head">
          <h2 class="modal-title">${formTitle(state.form)}</h2>
        </div>
        ${renderVaultForm(state.form)}
      </main>
    `;
  }

  return html`
    <main class="settings" id="main">
      <div class="section">
        <div class="section-head">
          <h2 class="section-title">Vault</h2>
          <button type="button" class="btn btn-primary btn-sm" data-action="add-entry">
            ${icons.plus()}Add
          </button>
        </div>
        <p class="hint">
          Credentials are encrypted at rest and never sent back to this page. Add an entry to pull
          cloud limits.
        </p>
        ${state.entryError ? html`<p class="form-error" role="alert">${icons.warning()}${state.entryError}</p>` : null}
        ${state.loadingEntries
          ? html`<p class="hint" aria-live="polite">Loading vault…</p>`
          : state.entries.length === 0
            ? html`
                <div class="card empty">
                  ${icons.key()}
                  <h3>Vault is empty</h3>
                  <p>Add an OpenAI budget or provider API key to begin tracking cloud limits.</p>
                </div>
              `
            : html`<ul class="stack">${state.entries.map(renderEntry)}</ul>`}
      </div>

      <div class="section">
        <div class="section-head">
          <h2 class="section-title">Mac device sync</h2>
        </div>
        <p class="hint">
          Generate a token, then paste it into CodexBar on your Mac to push local provider limits here.
        </p>
        <form class="form-grid" data-form="token" novalidate>
          <div class="field">
            <label for="token-name">Token name</label>
            <input
              class="input"
              id="token-name"
              name="name"
              value="${state.tokenName}"
              placeholder="Derrick's MacBook"
              autocomplete="off"
              required
              aria-required="true"
            />
          </div>
          ${state.tokenError ? html`<p class="form-error" role="alert">${icons.warning()}${state.tokenError}</p>` : null}
          <button type="submit" class="btn btn-secondary btn-block" ${attr(state.creatingToken && 'disabled aria-busy="true"')}>
            ${state.creatingToken ? 'Generating' : 'Generate token'}
          </button>
        </form>
        ${state.loadingTokens
          ? html`<p class="hint" aria-live="polite">Loading tokens…</p>`
          : state.tokens.length === 0
            ? html`<p class="hint">No device tokens yet.</p>`
            : html`<ul class="stack">${state.tokens.map(renderToken)}</ul>`}
      </div>

      <div class="section">
        <div class="section-head">
          <h2 class="section-title">Account</h2>
        </div>
        ${state.login ? html`<p class="hint">Signed in as <strong>${state.login}</strong></p>` : null}
        <button type="button" class="btn btn-danger btn-block" data-action="logout">
          ${icons.logout()}Sign out
        </button>
      </div>
    </main>
  `;
}
