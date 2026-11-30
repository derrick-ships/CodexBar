import './ui/styles.css';
import { api, ApiError } from './lib/api';
import { html, escapeHtml, type Html } from './lib/html';
import { absoluteTime } from './lib/format';
import type { CreatedDeviceToken, DashboardResponse, Theme, VaultKind } from './lib/types';
import { renderTopbar } from './ui/components/topbar';
import { renderGate } from './ui/components/gate';
import { renderProviderList } from './ui/components/provider-card';
import { renderSummary } from './ui/components/summary';
import { defaultSettingsState, renderSettings, type SettingsState } from './ui/components/settings';
import { renderSecretDialog } from './ui/components/secrets-dialog';
import { EMPTY_FORM, defaultsForKind, formValuesFromEntry, parseForm, type VaultFormState } from './ui/components/vault-form';

const POLL_INTERVAL_MS = 30_000;
const THEME_KEY = 'codexbar.theme';

type View = 'dashboard' | 'settings';
type Phase = 'boot' | 'gate' | 'ready' | 'error';

interface AppState {
  phase: Phase;
  view: View;
  theme: Theme;
  login: string | null;
  gateError: string | null;
  dashboard: DashboardResponse | null;
  dashboardError: string | null;
  refreshing: boolean;
  openDetails: Set<string>;
  settings: SettingsState;
  secret: { token: string; copied: boolean } | null;
  toast: string | null;
  offline: boolean;
}

const mount = document.getElementById('app');
if (!mount) throw new Error('Missing #app root');
const root: HTMLElement = mount;

const prefersDark = (): boolean =>
  typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : true;

function initialTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    /* storage unavailable */
  }
  return prefersDark() ? 'dark' : 'light';
}

const state: AppState = {
  phase: 'boot',
  view: 'dashboard',
  theme: initialTheme(),
  login: null,
  gateError: null,
  dashboard: null,
  dashboardError: null,
  refreshing: false,
  openDetails: new Set(),
  settings: defaultSettingsState(),
  secret: null,
  toast: null,
  offline: !navigator.onLine,
};

let pollTimer: number | undefined;
let toastTimer: number | undefined;
let settingsLoaded = false;

/* ---------- rendering ---------- */

function render(): void {
  document.documentElement.dataset.theme = state.theme;

  if (state.phase === 'boot') {
    root.innerHTML = html`
      <div class="app">
        <div class="boot" role="status" aria-live="polite">
          <div class="spinner" aria-hidden="true"></div>
          <p>Loading CodexBar</p>
        </div>
      </div>
    `.value;
    return;
  }

  if (state.phase === 'gate') {
    root.innerHTML = html`<div class="app">${renderGate(state.gateError)}</div>`.value;
    return;
  }

  if (state.phase === 'error') {
    root.innerHTML = html`
      <div class="app">
        <main class="gate" id="main">
          <div class="card gate-card" role="alert">
            <h1 class="modal-title">Could not load CodexBar</h1>
            <p class="gate-lede">${state.dashboardError ?? 'Unexpected error.'}</p>
            <button type="button" class="btn btn-primary btn-block" data-action="reload">Try again</button>
          </div>
        </main>
      </div>
    `.value;
    return;
  }

  const body =
    state.view === 'settings'
      ? renderSettings(state.settings)
      : renderDashboard();

  root.innerHTML = html`
    <div class="app">
      <a class="skip-link" href="#main">Skip to content</a>
      ${state.offline
        ? html`<p class="offline-banner" role="status">Offline. Showing the last loaded data.</p>`
        : null}
      ${renderTopbar({ theme: state.theme, view: state.view })}
      <div id="live-region" class="sr-only" aria-live="polite" role="status"></div>
      ${body}
    </div>
    ${state.secret ? renderModal() : null}
    ${state.toast ? html`<p class="toast" role="status">${state.toast}</p>` : null}
  `.value;

  if (state.secret) openModal();
  restoreFocus();
}

function renderDashboard(): Html {
  const data = state.dashboard;
  if (!data) {
    return html`
      <main id="main">
        <div class="card empty">
          <p>${state.dashboardError ?? 'Loading dashboard…'}</p>
        </div>
      </main>
    `;
  }
  return html`
    <main id="main" class="stack">
      ${state.dashboardError
        ? html`<p class="form-error" role="alert">${escapeHtml(state.dashboardError)}</p>`
        : null}
      ${renderSummary(data.summary, state.refreshing)}
      <div class="section">
        <div class="section-head">
          <h2 class="section-title">Providers</h2>
          <span class="hint">${data.snapshots.length} tracked</span>
        </div>
        ${renderProviderList(data.snapshots, state.openDetails)}
      </div>
    </main>
  `;
}

function renderModal(): Html {
  const secret = state.secret;
  if (!secret) return html``;
  return html`
    <dialog class="modal" id="secret-modal" aria-labelledby="secret-title">
      ${renderSecretDialog(secret.token, secret.copied)}
    </dialog>
  `;
}

let lastFocus: Element | null = null;

function openModal(): void {
  const dialog = document.getElementById('secret-modal') as HTMLDialogElement | null;
  if (dialog && typeof dialog.showModal === 'function' && !dialog.open) {
    try {
      dialog.showModal();
    } catch {
      dialog.setAttribute('open', '');
    }
  }
}

function restoreFocus(): void {
  if (lastFocus && document.contains(lastFocus)) {
    (lastFocus as HTMLElement).focus({ preventScroll: true });
    lastFocus = null;
  }
}

function announce(message: string): void {
  const region = document.getElementById('live-region');
  if (region) region.textContent = message;
}

function toast(message: string): void {
  state.toast = message;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toast = null;
    render();
  }, 3200);
  render();
}

/* ---------- data flow ---------- */

async function loadDashboard(): Promise<void> {
  try {
    const data = await api.dashboard();
    state.dashboard = data;
    state.dashboardError = null;
    if (state.phase !== 'ready') state.phase = 'ready';
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      state.phase = 'gate';
      stopPolling();
      render();
      return;
    }
    if (state.dashboard) {
      state.dashboardError = error instanceof ApiError ? error.message : 'Unable to refresh dashboard.';
    } else {
      state.phase = 'error';
      state.dashboardError = error instanceof ApiError ? error.message : 'Unable to load dashboard.';
    }
  }
  render();
}

async function bootstrap(): Promise<void> {
  state.phase = 'boot';
  render();
  let me: { github_login?: string } | null;
  try {
    me = await api.me();
  } catch (error) {
    state.phase = 'gate';
    state.gateError = error instanceof ApiError ? error.message : 'Unable to verify session.';
    render();
    return;
  }
  if (!me) {
    state.phase = 'gate';
    state.gateError = null;
    render();
    return;
  }
  state.login = me.github_login ?? null;
  state.phase = 'ready';
  await loadDashboard();
  startPolling();
}

function startPolling(): void {
  stopPolling();
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible' && state.phase === 'ready' && state.view === 'dashboard') {
      void loadDashboard();
    }
  }, POLL_INTERVAL_MS);
}

function stopPolling(): void {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

async function handleRefresh(): Promise<void> {
  if (state.refreshing) return;
  state.refreshing = true;
  render();
  try {
    await api.refresh();
    await loadDashboard();
    announce('Budgets refreshed.');
    toast('Refreshed from cloud providers.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      state.phase = 'gate';
      stopPolling();
      render();
      return;
    }
    state.refreshing = false;
    state.dashboardError = error instanceof ApiError ? error.message : 'Refresh failed.';
    toast(state.dashboardError);
    render();
    return;
  }
  state.refreshing = false;
  render();
}

/* ---------- settings ---------- */

async function ensureSettingsLoaded(): Promise<void> {
  if (settingsLoaded) return;
  settingsLoaded = true;
  state.settings = { ...state.settings, loadingEntries: true, loadingTokens: true };
  if (state.view === 'settings') render();
  const [entries, tokens] = await Promise.allSettled([api.vault.list(), api.tokens.list()]);
  state.settings = {
    ...state.settings,
    loadingEntries: false,
    loadingTokens: false,
    entries: entries.status === 'fulfilled' ? entries.value : [],
    tokens: tokens.status === 'fulfilled' ? tokens.value : [],
    entryError:
      entries.status === 'rejected' ? 'Could not load vault entries.' : null,
  };
  if (state.view === 'settings') render();
}

async function reloadSettings(): Promise<void> {
  settingsLoaded = false;
  await ensureSettingsLoaded();
}

function openSettings(): void {
  state.view = 'settings';
  state.settings = { ...state.settings, form: null };
  render();
  void ensureSettingsLoaded();
}

function closeSettings(): void {
  state.view = 'dashboard';
  state.settings = { ...state.settings, form: null };
  render();
}

function startAddEntry(): void {
  const defaults = defaultsForKind('openai_budget');
  state.settings = {
    ...state.settings,
    form: { ...EMPTY_FORM, kind: 'openai_budget', values: defaults },
  };
  render();
  focusFirstField();
}

function startEditEntry(id: string): void {
  const entry = state.settings.entries.find((item) => item.id === id);
  if (!entry) return;
  state.settings = {
    ...state.settings,
    form: {
      id: entry.id,
      kind: entry.kind,
      error: null,
      busy: false,
      values: formValuesFromEntry(entry),
    },
  };
  render();
  focusFirstField();
}

function focusFirstField(): void {
  const field = document.querySelector<HTMLInputElement>('[data-form="vault"] .input');
  field?.focus({ preventScroll: true });
}

function pickKind(kind: VaultKind): void {
  const form = state.settings.form;
  if (!form || form.id) return;
  const preserved: Record<string, string> = {};
  if (form.values.label) preserved.label = form.values.label;
  state.settings = {
    ...state.settings,
    form: { ...form, kind, error: null, values: { ...defaultsForKind(kind), ...preserved } },
  };
  render();
}

async function submitVaultForm(formElement: HTMLFormElement): Promise<void> {
  const form = state.settings.form;
  if (!form || form.busy) return;
  const values: Record<string, string> = { ...form.values };
  for (const element of Array.from(formElement.elements)) {
    if (element instanceof HTMLInputElement && element.name) values[element.name] = element.value;
  }
  const working: VaultFormState = { ...form, values };
  const parsed = parseForm(working);
  if (!parsed.ok) {
    state.settings = { ...state.settings, form: { ...working, error: parsed.message } };
    render();
    const field = parsed.field ? document.getElementById(`field-${parsed.field}`) : null;
    field?.focus({ preventScroll: true });
    return;
  }
  state.settings = { ...state.settings, form: { ...working, busy: true, error: null } };
  render();
  const id = form.id ?? `${parsed.body.provider_id}-${Date.now().toString(36)}`;
  try {
    await api.vault.save(id, parsed.body);
  } catch (error) {
    state.settings = {
      ...state.settings,
      form: { ...working, busy: false, error: error instanceof ApiError ? error.message : 'Could not save entry.' },
    };
    render();
    return;
  }
  state.settings = { ...state.settings, form: null };
  await reloadSettings();
  toast('Vault entry saved.');
}

async function deleteEntry(id: string): Promise<void> {
  const entry = state.settings.entries.find((item) => item.id === id);
  const name = entry?.label ?? 'this entry';
  if (!window.confirm(`Delete ${name}? This cannot be undone.`)) return;
  try {
    await api.vault.remove(id);
  } catch (error) {
    state.settings = {
      ...state.settings,
      entryError: error instanceof ApiError ? error.message : 'Could not delete entry.',
    };
    render();
    return;
  }
  await reloadSettings();
  toast('Vault entry deleted.');
}

async function submitTokenForm(formElement: HTMLFormElement): Promise<void> {
  const name = (new FormData(formElement).get('name') ?? '').toString().trim();
  if (!name) {
    state.settings = { ...state.settings, tokenError: 'Enter a name for this device.' };
    render();
    document.getElementById('token-name')?.focus();
    return;
  }
  state.settings = { ...state.settings, creatingToken: true, tokenError: null, tokenName: name };
  render();
  let created: CreatedDeviceToken;
  try {
    created = await api.tokens.create(name);
  } catch (error) {
    state.settings = {
      ...state.settings,
      creatingToken: false,
      tokenError: error instanceof ApiError ? error.message : 'Could not create token.',
    };
    render();
    return;
  }
  state.settings = { ...state.settings, creatingToken: false, tokenName: '' };
  state.secret = { token: created.token, copied: false };
  await reloadSettings();
  lastFocus = document.getElementById('token-name');
  toast('Device token generated.');
}

async function revokeToken(id: string): Promise<void> {
  const token = state.settings.tokens.find((item) => item.id === id);
  if (!window.confirm(`Revoke ${token?.name ?? 'this token'}? The Mac using it will stop syncing.`)) return;
  try {
    await api.tokens.remove(id);
  } catch (error) {
    state.settings = {
      ...state.settings,
      entryError: error instanceof ApiError ? error.message : 'Could not revoke token.',
    };
    render();
    return;
  }
  await reloadSettings();
  toast('Token revoked.');
}

async function copyToken(token: string): Promise<void> {
  let copied = false;
  try {
    await navigator.clipboard.writeText(token);
    copied = true;
  } catch {
    copied = false;
  }
  if (!copied) {
    const field = document.getElementById('secret-value');
    if (field) {
      const range = document.createRange();
      range.selectNodeContents(field);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    toast('Select and copy the token manually.');
    return;
  }
  if (state.secret) state.secret = { ...state.secret, copied: true };
  render();
  announce('Token copied to clipboard.');
}

async function signOut(): Promise<void> {
  try {
    await api.logout();
  } catch {
    /* ignore: treat as signed out */
  }
  settingsLoaded = false;
  stopPolling();
  state.phase = 'gate';
  state.dashboard = null;
  state.settings = defaultSettingsState();
  state.view = 'dashboard';
  state.login = null;
  render();
}

/* ---------- events ---------- */

function toggleTheme(): void {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, state.theme);
  } catch {
    /* storage unavailable */
  }
  render();
  announce(`${state.theme === 'dark' ? 'Dark' : 'Light'} theme enabled.`);
}

function toggleDetails(providerId: string): void {
  const next = new Set(state.openDetails);
  if (next.has(providerId)) next.delete(providerId);
  else next.add(providerId);
  state.openDetails = next;
  render();
  const button = document.querySelector<HTMLElement>(
    `[data-action="toggle-details"][data-provider="${CSS.escape(providerId)}"]`,
  );
  button?.focus({ preventScroll: true });
}

document.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  switch (action) {
    case 'toggle-theme':
      toggleTheme();
      break;
    case 'toggle-view':
      if (state.view === 'settings') closeSettings();
      else openSettings();
      break;
    case 'refresh':
      void handleRefresh();
      break;
    case 'reload':
      void bootstrap();
      break;
    case 'toggle-details':
      if (target.dataset.provider) toggleDetails(target.dataset.provider);
      break;
    case 'add-entry':
      startAddEntry();
      break;
    case 'edit-entry':
      if (target.dataset.id) startEditEntry(target.dataset.id);
      break;
    case 'delete-entry':
      if (target.dataset.id) void deleteEntry(target.dataset.id);
      break;
    case 'close-vault':
      state.settings = { ...state.settings, form: null };
      render();
      break;
    case 'pick-kind':
      if (target.dataset.kind) pickKind(target.dataset.kind as VaultKind);
      break;
    case 'revoke-token':
      if (target.dataset.id) void revokeToken(target.dataset.id);
      break;
    case 'copy-token':
      if (target.dataset.token) void copyToken(target.dataset.token);
      break;
    case 'close-secret':
      state.secret = null;
      render();
      break;
    case 'logout':
      void signOut();
      break;
    default:
      break;
  }
});

document.addEventListener('submit', (event) => {
  const formElement = event.target as HTMLFormElement | null;
  if (!formElement || !(formElement instanceof HTMLFormElement)) return;
  const kind = formElement.dataset.form;
  if (!kind) return;
  event.preventDefault();
  if (kind === 'vault') void submitVaultForm(formElement);
  if (kind === 'token') void submitTokenForm(formElement);
});

document.addEventListener('input', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.form?.dataset.form) return;
  const form = state.settings.form;
  if (!form) return;
  // Keep values in state so re-renders (busy, errors) preserve typing.
  form.values[input.name] = input.value;
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.phase === 'ready' && state.view === 'dashboard') {
    void loadDashboard();
  }
});

window.addEventListener('online', () => {
  state.offline = false;
  render();
  if (state.phase === 'ready') void loadDashboard();
});

window.addEventListener('offline', () => {
  state.offline = true;
  render();
});

/* ---------- service worker ---------- */

function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      /* offline support is best effort */
    });
  });
}

void bootstrap();
registerServiceWorker();

/* ---------- boot theme before first paint ---------- */
document.documentElement.dataset.theme = state.theme;

export { absoluteTime };
