import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { relativeTime } from '../../lib/format';
import { brandFor, providerMark } from '../../lib/providers';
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
  return 'API Key';
}

function renderEntry(entry: VaultEntry): Html {
  const brand = brandFor(entry.provider_id);
  const needsKey = entry.decrypt_error === true || entry.configured === false;
  return html`
    <li class="card entry" style="--accent:${brand.accent}">
      <div class="entry-head">
        <span class="provider-badge" data-brand="${brand.key}">${providerMark(brand.key, 20)}</span>
        <div class="entry-text">
          <p class="entry-title">${entry.label}</p>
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
          ? html`<p class="reenter" role="alert">${icons.warning()}Re-enter key</p>`
          : null
      }
    </li>
  `;
}

function renderToken(token: DeviceToken): Html {
  return html`
    <li class="card token-row">
      <div>
        <p class="entry-title">${token.name}</p>
        <p class="entry-sub">${relativeTime(token.created_at)}</p>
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

export function renderSettings(state: SettingsState): Html {
  return html`
    <main class="settings" id="main">
      <section class="section">
        <h2 class="section-title">Connected Providers</h2>
        ${state.entryError ? html`<p class="form-error" role="alert">${icons.warning()}${state.entryError}</p>` : null}
        ${state.loadingEntries
          ? html`<p class="hint" aria-live="polite">Loading…</p>`
          : state.entries.length === 0
            ? html`<div class="card empty">${icons.plus()}<p>Tap Add to connect a provider.</p></div>`
            : html`<ul class="stack">${state.entries.map(renderEntry)}</ul>`}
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
          ${attr(state.creatingToken && 'disabled aria-busy="true"')}
        >
          ${state.creatingToken ? 'Creating' : 'New Code'}
        </button>
        ${state.tokenError ? html`<p class="form-error" role="alert">${icons.warning()}${state.tokenError}</p>` : null}
        ${state.loadingTokens
          ? html`<p class="hint" aria-live="polite">Loading…</p>`
          : state.tokens.length === 0
            ? null
            : html`<ul class="stack">${state.tokens.map(renderToken)}</ul>`}
      </section>

      <section class="section">
        <button type="button" class="btn btn-danger btn-block" data-action="logout">
          ${icons.logout()}Sign out
        </button>
      </section>
    </main>
  `;
}
