import { attr, html, raw, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { relativeTime } from '../../lib/format';
import { baseProviderId, brandFor, providerMark } from '../../lib/providers';
import type { DeviceToken, VaultEntry } from '../../lib/types';

export interface SettingsState {
  entries: VaultEntry[];
  tokens: DeviceToken[];
  loadingEntries: boolean;
  loadingTokens: boolean;
  creatingToken: boolean;
  tokenError: string | null;
  entryError: string | null;
  login: string | null;
}

export function defaultSettingsState(): SettingsState {
  return {
    entries: [],
    tokens: [],
    loadingEntries: false,
    loadingTokens: false,
    creatingToken: false,
    tokenError: null,
    entryError: null,
    login: null,
  };
}

function entrySummary(entry: VaultEntry): string {
  if (entry.kind === 'openai_budget') {
    const budget = entry.monthlyBudgetUSD !== undefined ? `$${entry.monthlyBudgetUSD}` : '';
    const day = entry.resetDayOfMonth !== undefined ? `day ${entry.resetDayOfMonth}` : '';
    return [budget, day].filter(Boolean).join(' · ');
  }
  if (entry.kind === 'custom_endpoint' && entry.url) {
    try {
      return new URL(entry.url).hostname;
    } catch {
      return entry.label;
    }
  }
  switch (baseProviderId(entry.provider_id)) {
    case 'codex':
    case 'claude':
      return 'Plan sign-in';
    case 'grok':
      return 'Plan token';
    default:
      return 'API key';
  }
}

function renderEntry(entry: VaultEntry, grouped: boolean): Html {
  const brand = brandFor(entry.provider_id);
  const separator = entry.label.indexOf(' · ');
  const name = grouped && separator >= 0 ? entry.label.slice(separator + 3) : entry.label;
  const needsKey = entry.decrypt_error === true || entry.configured === false;
  const recovery = ['codex', 'claude', 'grok'].includes(baseProviderId(entry.provider_id)) ? 'Reconnect account' : 'Re-enter key';
  return html`
    <li class="card entry" style="--accent:${brand.accent}">
      <div class="entry-head">
        <span class="provider-badge" data-brand="${brand.key}">${providerMark(brand.key, 20)}</span>
        <div class="entry-text">
          <p class="entry-title">${name}</p>
          <p class="entry-sub">${entrySummary(entry)}</p>
        </div>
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
            class="icon-btn"
            data-action="delete-entry"
            data-id="${entry.id}"
            aria-label="Remove ${entry.label}"
          >
            ${icons.trash()}
          </button>
        </div>
      </div>
      ${
        needsKey
          ? html`<p class="reenter" role="alert">${icons.warning()}${recovery}</p>`
          : null
      }
    </li>
  `;
}

function renderAccounts(entries: VaultEntry[]): Html {
  const accounts = new Map<string, VaultEntry[]>();
  for (const entry of entries) {
    const provider = baseProviderId(entry.provider_id);
    const group = accounts.get(provider) ?? [];
    group.push(entry);
    accounts.set(provider, group);
  }
  return html`<div class="account-groups">
    ${Array.from(accounts, ([provider, group]) => html`<div class="account-group">
      ${group.length > 1 ? html`<h3 class="account-group-title">${brandFor(provider).name}</h3>` : null}
      <ul class="stack" aria-label="${brandFor(provider).name} accounts">${group.map(entry => renderEntry(entry, group.length > 1))}</ul>
    </div>`)}
  </div>`;
}

function renderToken(token: DeviceToken): Html {
  return html`
    <li class="card token-row">
      <div>
        <p class="entry-title">${token.name}</p>
        <p class="entry-sub">${token.last_seen_at
          ? html`Last seen <time datetime="${token.last_seen_at}">${relativeTime(token.last_seen_at).toLowerCase()}</time>`
          : 'Waiting for first sync'}</p>
      </div>
      <button
        type="button"
        class="icon-btn"
        data-action="revoke-token"
        data-id="${token.id}"
        aria-label="Revoke ${token.name}"
      >
        ${icons.close()}
      </button>
    </li>
  `;
}

export function renderSettings(state: SettingsState, layout?: Html, background = false): Html {
  const mainId = background ? '' : ' id="main"';
  return html`
    <main class="settings"${raw(mainId)}>
      <h1 class="settings-title">Settings</h1>
      <section class="section">
        <h2 class="section-title">Connected Providers</h2>
        ${state.entryError ? html`<p class="form-error" role="alert">${icons.warning()}${state.entryError}</p>` : null}
        ${state.loadingEntries
          ? html`<p class="hint" aria-live="polite">Loading…</p>`
          : state.entries.length === 0
            ? html`<div class="card empty">${icons.plus()}<p>Tap Add to connect a provider.</p></div>`
            : renderAccounts(state.entries)}
        <button type="button" class="section-action" data-action="add-entry">
          ${icons.plus()}Add another account
        </button>
      </section>

      <section class="section">
        <h2 class="section-title">Connect Mac</h2>
        <button
          type="button"
          class="btn btn-primary btn-block"
          data-action="new-code"
          aria-busy="${state.creatingToken}"
          ${attr((state.creatingToken || state.loadingTokens) && 'disabled')}
        >
          ${state.creatingToken ? 'Creating' : 'New Code'}
        </button>
        ${state.tokenError ? html`<p class="form-error" role="alert">${icons.warning()}${state.tokenError}</p>` : null}
        ${state.loadingTokens
          ? html`<p class="hint" aria-live="polite">Loading…</p>`
          : state.tokens.length === 0
            ? null
            : html`<ul class="stack">${state.tokens.map(renderToken)}</ul>`}
        ${state.tokens.length || state.tokenError ? html`<button type="button" class="section-action" data-action="reload"
          ${attr((state.loadingTokens || state.creatingToken) && 'disabled')}>${icons.refresh()}Check Mac connection</button>` : null}
      </section>

      ${layout}

      <section class="section">
        <button type="button" class="btn btn-danger btn-block" data-action="logout">
          ${icons.logout()}Sign out
        </button>
      </section>
    </main>
  `;
}
