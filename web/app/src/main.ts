import './ui/styles.css';
import { api, ApiError } from './lib/api';
import { escapeHtml, html, type Html } from './lib/html';
import {
  browserStorage,
  clearDashboardCache,
  readDashboardCache,
  readTheme,
  writeDashboardCache,
  writeTheme,
} from './lib/cache';
import type { CreatedDeviceToken, DashboardResponse, Theme, VaultEntry } from './lib/types';
import { renderTopbar } from './ui/components/topbar';
import { renderGate } from './ui/components/gate';
import { renderProviderList } from './ui/components/provider-card';
import { renderSummary } from './ui/components/summary';
import { defaultSettingsState, renderSettings, type SettingsState } from './ui/components/settings';
import { renderSecretDialog } from './ui/components/secrets-dialog';
import {
  connectMacFor,
  parseTemplateForm,
  renderConnectMac,
  renderEmptyDashboard,
  renderTemplateForm,
  TEMPLATES,
  templateById,
  templateFormFor,
  templateRoute,
  type ConnectMacState,
  type TemplateFormState,
  type TemplateId,
} from './ui/components/templates';

const POLL_INTERVAL_MS = 30_000;

type View = 'dashboard' | 'settings' | 'template-form' | 'connect-mac';
type Phase = 'gate' | 'ready' | 'error';

interface AppState {
  phase: Phase;
  view: View;
  theme: Theme;
  gateError: string | null;
  dashboard: DashboardResponse | null;
  dashboardError: string | null;
  refreshing: boolean;
  openDetails: Set<string>;
  settings: SettingsState;
  template: TemplateFormState | null;
  connect: ConnectMacState | null;
  editingId: string | null;
  secret: { token: string; copied: boolean } | null;
  offline: boolean;
}

const mount = document.getElementById('app');
if (!mount) throw new Error('Missing #app root');
const root: HTMLElement = mount;

const storage = browserStorage();

const prefersDark = (): boolean =>
  typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : true;

function initialTheme(): Theme {
  const stored = readTheme(storage);
  if (stored) return stored;
  return prefersDark() ? 'dark' : 'light';
}

/* Boot from cache on frame 0: the dashboard paints before any network call. */
const cached = readDashboardCache(storage);

const state: AppState = {
  phase: cached ? 'ready' : 'gate',
  view: 'dashboard',
  theme: initialTheme(),
  gateError: null,
  dashboard: cached,
  dashboardError: null,
  refreshing: false,
  openDetails: new Set(),
  settings: defaultSettingsState(),
  template: null,
  connect: null,
  editingId: null,
  secret: null,
  offline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
};


let pollTimer: number | undefined;
let settingsLoaded = false;

document.documentElement.dataset.theme = state.theme;

/* ---------- rendering ---------- */

function renderDashboard(): Html {
  const data = state.dashboard;
  if (!data) {
    return html`<main id="main" class="stack empty-deck">${renderEmptyDashboard()}</main>`;
  }
  /* Zero providers: put the live template grid in the thumb zone. */
  if (data.snapshots.length === 0) {
    return html`
      <main id="main" class="stack empty-deck">
        ${state.dashboardError
          ? html`<p class="form-error" role="alert">${escapeHtml(state.dashboardError)}</p>`
          : null}
        ${renderEmptyDashboard()}
      </main>
    `;
  }
  return html`
    <main id="main" class="stack">
      ${state.dashboardError
        ? html`<p class="form-error" role="alert">${escapeHtml(state.dashboardError)}</p>`
        : null}
      ${renderSummary(data.summary)}
      ${renderProviderList(data.snapshots, state.openDetails)}
    </main>
  `;
}

function renderBody(): Html {
  if (state.view === 'settings') return renderSettings(state.settings);
  if (state.view === 'connect-mac' && state.connect) {
    return html`<main class="sheet" id="main">${renderConnectMac(state.connect)}</main>`;
  }
  if (state.view === 'template-form' && state.template) {
    return html`<main class="sheet" id="main">${renderTemplateForm(state.template)}</main>`;
  }
  return renderDashboard();
}

function render(): void {
  document.documentElement.dataset.theme = state.theme;

  if (state.phase === 'gate') {
    root.innerHTML = html`<div class="app">${renderGate(state.gateError)}</div>`.value;
    return;
  }

  if (state.phase === 'error') {
    root.innerHTML = html`
      <div class="app">
        <main class="gate" id="main">
          <h1 class="gate-title">UsageBox</h1>
          <p class="form-error" role="alert">${state.dashboardError ?? 'Something went wrong.'}</p>
          <button type="button" class="btn btn-primary btn-block btn-xl" data-action="reload">
            Try again
          </button>
        </main>
      </div>
    `.value;
    return;
  }

  root.innerHTML = html`
    <div class="app">
      <a class="skip-link" href="#main">Skip to content</a>
      ${state.offline ? html`<p class="offline-banner" role="status">Offline</p>` : null}
      ${renderTopbar({ theme: state.theme, view: state.view === 'settings' ? 'settings' : 'dashboard', refreshing: state.refreshing })}
      <div id="live-region" class="sr-only" aria-live="polite" role="status"></div>
      ${renderBody()}
    </div>
    ${state.secret ? renderModal() : null}
  `.value;

  if (state.secret) openModal();
  restoreFocus();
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

/* ---------- data flow ---------- */

function showGate(error: string | null): void {
  state.phase = 'gate';
  state.gateError = error;
  state.dashboard = null;
  state.secret = null;
  stopPolling();
  clearDashboardCache(storage);
  render();
}

async function loadDashboard(): Promise<void> {
  try {
    const data = await api.dashboard();
    state.dashboard = data;
    state.dashboardError = null;
    state.phase = 'ready';
    writeDashboardCache(storage, data);
    render();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showGate(null);
      return;
    }
    if (state.dashboard) {
      state.dashboardError = error instanceof ApiError ? error.message : 'Could not refresh.';
      state.phase = 'ready';
    } else {
      state.dashboardError = error instanceof ApiError ? error.message : 'Could not load.';
      state.phase = 'error';
    }
    render();
  }
}

async function bootstrap(): Promise<void> {
  // Cached dashboard is already painted; this is the only boot request.
  await loadDashboard();
  if (state.phase === 'ready') startPolling();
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
  } catch (error) {
    state.refreshing = false;
    if (error instanceof ApiError && error.status === 401) {
      showGate(null);
      return;
    }
    state.dashboardError = error instanceof ApiError ? error.message : 'Refresh failed.';
    render();
    return;
  }
  state.refreshing = false;
  await loadDashboard();
  announce('Refreshed.');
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
    entryError: entries.status === 'rejected' ? 'Could not load providers.' : null,
  };
  if (state.view === 'settings') render();
}

async function reloadSettings(): Promise<void> {
  settingsLoaded = false;
  await ensureSettingsLoaded();
}

/** Cancel a flow: back to the start, where the template grid lives. */
function cancelFlow(): void {
  state.view = 'dashboard';
  state.template = null;
  state.connect = null;
  state.editingId = null;
  render();
}

function openSettings(): void {
  state.view = 'settings';
  state.template = null;
  state.connect = null;
  render();
  void ensureSettingsLoaded();
}

/**
 * The top-bar + is a shortcut, not the only door: with no providers the
 * template grid is already on screen, so this just re-centers it.
 */
function openTemplates(): void {
  state.view = 'dashboard';
  state.template = null;
  state.connect = null;
  state.editingId = null;
  render();
  const deck = document.querySelector<HTMLElement>('.thumb-deck .template-card');
  deck?.focus({ preventScroll: true });
}

function workerUrl(): string {
  if (typeof location === 'undefined') return '';
  return `${location.origin}/api`;
}

function startTemplate(id: TemplateId): void {
  const route = templateRoute(id);
  state.editingId = null;
  state.connect = null;
  state.template = null;
  if (route.view === 'connect-mac') {
    state.connect = connectMacFor(route.templateId, workerUrl());
    state.view = 'connect-mac';
    render();
    focusFirstField();
    return;
  }
  state.template = route.form;
  state.view = 'template-form';
  render();
  focusFirstField();
}

/** Template id for an existing vault entry, matched by provider first. */
function templateIdForEntry(entry: VaultEntry): TemplateId {
  if (entry.kind === 'custom_endpoint') return 'custom';
  if (entry.kind === 'openai_budget') return 'openai';
  const match = TEMPLATES.find((template) => template.providerId === entry.provider_id && template.group === 'api');
  return match ? match.id : 'refuseless';
}

function startEditEntry(id: string): void {
  const entry = state.settings.entries.find((item) => item.id === id);
  if (!entry) return;
  const form = templateFormFor(templateIdForEntry(entry), true);
  if (entry.kind === 'openai_budget') {
    if (entry.monthlyBudgetUSD !== undefined) form.budget = String(entry.monthlyBudgetUSD);
    if (entry.resetDayOfMonth !== undefined) form.resetDay = String(entry.resetDayOfMonth);
  }
  if (entry.kind === 'custom_endpoint') {
    form.url = entry.url ?? '';
    form.path = entry.remainingPath ?? '';
    form.limitPath = entry.limitPath ?? '';
    form.resetAtPath = entry.resetAtPath ?? '';
  }
  state.editingId = entry.id;
  state.template = form;
  state.view = 'template-form';
  render();
  focusFirstField();
}

function focusFirstField(): void {
  const field = document.querySelector<HTMLInputElement>('[data-form="template"] .input');
  field?.focus({ preventScroll: true });
}

function templateValuesFromForm(formElement: HTMLFormElement): Record<string, string> {
  const values: Record<string, string> = {};
  for (const element of Array.from(formElement.elements)) {
    if (element instanceof HTMLInputElement && element.name) values[element.name] = element.value;
  }
  return values;
}

async function submitTemplate(formElement: HTMLFormElement): Promise<void> {
  const form = state.template;
  if (!form || form.busy) return;
  const values = templateValuesFromForm(formElement);
  const working: TemplateFormState = {
    ...form,
    secret: values.secret ?? form.secret,
    budget: values.budget ?? form.budget,
    resetDay: values.resetDay ?? form.resetDay,
    url: values.url ?? form.url,
    path: values.path ?? form.path,
    limitPath: values.limitPath ?? form.limitPath,
    resetAtPath: values.resetAtPath ?? form.resetAtPath,
  };
  const template = templateById(working.templateId);
  const parsed = parseTemplateForm(working);
  const editingId = state.editingId;
  if (!parsed.ok) {
    state.template = { ...working, error: parsed.message };
    render();
    const field = document.getElementById(`field-${parsed.field}`);
    field?.focus({ preventScroll: true });
    return;
  }
  state.template = { ...working, busy: true, error: null };
  render();
  const id = editingId ?? `${parsed.body.provider_id}-${Date.now().toString(36)}`;
  try {
    await api.vault.save(id, parsed.body, true);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showGate(null);
      return;
    }
    state.template = {
      ...working,
      busy: false,
      error: error instanceof ApiError ? error.message : 'Could not save.',
    };
    render();
    return;
  }
  state.editingId = null;
  state.template = null;
  state.view = 'dashboard';
  settingsLoaded = false;
  render();
  announce(template ? `${template.title} saved.` : 'Saved.');
  await loadDashboard();
}

async function deleteEntry(id: string): Promise<void> {
  const entry = state.settings.entries.find((item) => item.id === id);
  const name = entry?.label ?? 'this provider';
  if (!window.confirm(`Remove ${name}?`)) return;
  try {
    await api.vault.remove(id);
  } catch (error) {
    state.settings = {
      ...state.settings,
      entryError: error instanceof ApiError ? error.message : 'Could not remove.',
    };
    render();
    return;
  }
  await reloadSettings();
}

async function newCode(): Promise<void> {
  if (state.settings.creatingToken) return;
  state.settings = { ...state.settings, creatingToken: true, tokenError: null };
  render();
  const name = `Mac ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  let created: CreatedDeviceToken;
  try {
    created = await api.tokens.create(name);
  } catch (error) {
    state.settings = {
      ...state.settings,
      creatingToken: false,
      tokenError: error instanceof ApiError ? error.message : 'Could not create code.',
    };
    render();
    return;
  }
  state.settings = { ...state.settings, creatingToken: false };
  state.secret = { token: created.token, copied: false };
  lastFocus = document.querySelector('[data-action="new-code"]');
  await reloadSettings();
  render();
}

async function revokeToken(id: string): Promise<void> {
  const token = state.settings.tokens.find((item) => item.id === id);
  if (!window.confirm(`Revoke ${token?.name ?? 'this code'}?`)) return;
  try {
    await api.tokens.remove(id);
  } catch (error) {
    state.settings = {
      ...state.settings,
      entryError: error instanceof ApiError ? error.message : 'Could not revoke.',
    };
    render();
    return;
  }
  await reloadSettings();
}

async function generateMacCode(): Promise<void> {
  const connect = state.connect;
  if (!connect || connect.busy) return;
  state.connect = { ...connect, busy: true, error: null };
  render();
  const name = `Mac ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  try {
    const created = await api.tokens.create(name);
    state.connect = { ...connect, busy: false, token: created.token, copied: false };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      showGate(null);
      return;
    }
    state.connect = {
      ...connect,
      busy: false,
      error: error instanceof ApiError ? error.message : 'Could not create code.',
    };
  }
  settingsLoaded = false;
  render();
}

async function copyMacCode(token: string): Promise<void> {
  const copied = await writeClipboard(token);
  if (state.connect) state.connect = { ...state.connect, copied };
  render();
  announce(copied ? 'Copied.' : 'Select and copy the code manually.');
}

async function copyEndpoint(url: string): Promise<void> {
  const copied = await writeClipboard(url);
  announce(copied ? 'Copied.' : 'Select and copy the URL manually.');
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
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
    announce('Select and copy the code manually.');
    return;
  }
  if (state.secret) state.secret = { ...state.secret, copied: true };
  render();
  announce('Copied.');
}

async function signOut(): Promise<void> {
  try {
    await api.logout();
  } catch {
    /* treat as signed out */
  }
  settingsLoaded = false;
  state.settings = defaultSettingsState();
  state.view = 'dashboard';
  showGate(null);
}

/* ---------- events ---------- */

function toggleTheme(): void {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  writeTheme(storage, state.theme);
  render();
}

function toggleDetails(providerId: string): void {
  const next = new Set(state.openDetails);
  if (next.has(providerId)) next.delete(providerId);
  else next.add(providerId);
  state.openDetails = next;
  render();
  const card = document.querySelector<HTMLElement>(
    `[data-action="toggle-details"][data-provider="${CSS.escape(providerId)}"]`,
  );
  card?.focus({ preventScroll: true });
}

document.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
  if (!target) return;
  switch (target.dataset.action) {
    case 'toggle-theme':
      toggleTheme();
      break;
    case 'toggle-view':
      if (state.view === 'settings') cancelFlow();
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
      openTemplates();
      break;
    case 'pick-template':
      if (target.dataset.id) startTemplate(target.dataset.id as TemplateId);
      break;
    case 'generate-mac-code':
      void generateMacCode();
      break;
    case 'copy-mac-code':
      if (target.dataset.token) void copyMacCode(target.dataset.token);
      break;
    case 'copy-endpoint':
      if (target.dataset.token) void copyEndpoint(target.dataset.token);
      break;
    case 'close-template':
      cancelFlow();
      break;
    case 'edit-entry':
      if (target.dataset.id) startEditEntry(target.dataset.id);
      break;
    case 'delete-entry':
      if (target.dataset.id) void deleteEntry(target.dataset.id);
      break;
    case 'new-code':
      void newCode();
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
  const formElement = event.target;
  if (!(formElement instanceof HTMLFormElement)) return;
  if (formElement.dataset.form !== 'template') return;
  event.preventDefault();
  void submitTemplate(formElement);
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

/* First paint uses the cache; the network patch arrives after. */
render();
void bootstrap();
registerServiceWorker();
