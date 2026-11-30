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
import type { CreatedDeviceToken, Theme, VaultEntry } from './lib/types';
import {
  initialAppState,
  reduceState,
  settingsForRender,
  type AppEvent,
  type AppScreen,
  type AppState,
  type NewSecret,
  type SettingsCache,
} from './lib/state';
import { renderTopbar, type TopbarView } from './ui/components/topbar';
import { renderGate } from './ui/components/gate';
import { renderProviderList } from './ui/components/provider-card';
import { renderSummary } from './ui/components/summary';
import { renderSettings } from './ui/components/settings';
import { renderSecretDialog } from './ui/components/secrets-dialog';
import {
  parseTemplateForm,
  renderConnectMac,
  renderEmptyDashboard,
  renderTemplateForm,
  renderTemplatesScreen,
  TEMPLATES,
  templateById,
  templateFormFor,
  type TemplateFormState,
  type TemplateId,
} from './ui/components/templates';

export type { AppEvent, AppScreen, AppState } from './lib/state';

const POLL_INTERVAL_MS = 30_000;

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
const offlineAtBoot = typeof navigator !== 'undefined' ? !navigator.onLine : false;

let state: AppState = initialAppState(initialTheme(), offlineAtBoot);
state = reduceState(state, { type: 'BOOT', cached, theme: state.theme });

let pollTimer: number | undefined;
let lastFocus: Element | null = null;

document.documentElement.dataset.theme = state.theme;

/* ---------- rendering ---------- */

function renderDashboard(): Html {
  const data = state.dashboard;
  if (!data || data.snapshots.length === 0) {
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
      ${renderProviderList(data.snapshots, openDetails())}
    </main>
  `;
}

/** Which provider cards are expanded. Kept out of the union: it is view chrome, not a screen. */
let expandedProviders = new Set<string>();
function openDetails(): Set<string> {
  return expandedProviders;
}

function renderBody(screen: AppScreen): Html {
  switch (screen.kind) {
    case 'settings':
      return renderSettings(settingsForRender(state));
    case 'connect-mac':
      return html`<main class="sheet" id="main">${renderConnectMac(screen.connect)}</main>`;
    case 'template-form':
      return html`<main class="sheet" id="main">${renderTemplateForm(screen.form)}</main>`;
    case 'templates':
      return renderTemplatesScreen();
    case 'error':
      return html`
        <main class="gate" id="main">
          <h1 class="gate-title">UsageBox</h1>
          <p class="form-error" role="alert">${screen.message}</p>
          <button type="button" class="btn btn-primary btn-block btn-xl" data-action="reload">
            Try again
          </button>
        </main>
      `;
    case 'dashboard':
      return renderDashboard();
    case 'gate':
      return renderGate(screen.error);
    default:
      return renderDashboard();
  }
}

function topbarView(screen: AppScreen): TopbarView {
  if (screen.kind === 'settings') return 'settings';
  if (screen.kind === 'templates') return 'templates';
  return 'dashboard';
}

function render(): void {
  document.documentElement.dataset.theme = state.theme;
  const screen = state.screen;

  if (screen.kind === 'gate') {
    root.innerHTML = html`<div class="app">${renderGate(screen.error)}</div>`.value;
    return;
  }

  if (screen.kind === 'error') {
    root.innerHTML = html`<div class="app">${renderBody(screen)}</div>`.value;
    return;
  }

  root.innerHTML = html`
    <div class="app">
      <a class="skip-link" href="#main">Skip to content</a>
      ${state.offline ? html`<p class="offline-banner" role="status">Offline</p>` : null}
      ${renderTopbar({ theme: state.theme, view: topbarView(screen), refreshing: state.refreshing })}
      <div id="live-region" class="sr-only" aria-live="polite" role="status"></div>
      ${renderBody(screen)}
    </div>
    ${state.newSecret ? renderModal(state.newSecret) : null}
  `.value;

  if (state.newSecret) openModal();
  restoreFocus();
}

function renderModal(secret: NewSecret): Html {
  return html`
    <dialog class="modal" id="secret-modal" aria-labelledby="secret-title">
      ${renderSecretDialog(secret.token, secret.copied)}
    </dialog>
  `;
}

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

/** Every state change flows through here: one reducer, then one render. */
function dispatch(event: AppEvent): void {
  state = reduceState(state, event);
  if (event.type === 'UNAUTH_401' || event.type === 'SIGN_OUT') {
    expandedProviders.clear();
    clearDashboardCache(storage);
    stopPolling();
  }
  if (event.type === 'TOGGLE_THEME') writeTheme(storage, state.theme);
  render();
}

/* ---------- data flow ---------- */

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

async function loadDashboard(): Promise<void> {
  try {
    const data = await api.dashboard();
    writeDashboardCache(storage, data);
    dispatch({ type: 'LOADED', dashboard: data });
    startPolling();
  } catch (error) {
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    if (state.dashboard) {
      dispatch({
        type: 'LOAD_FAILED',
        message: error instanceof ApiError ? error.message : 'Could not refresh.',
      });
      startPolling();
      return;
    }
    dispatch({
      type: 'LOAD_FAILED',
      message: error instanceof ApiError ? error.message : 'Could not load.',
    });
  }
}

async function bootstrap(): Promise<void> {
  // The cached dashboard is already painted; this is the only boot request.
  await loadDashboard();
}

function startPolling(): void {
  stopPolling();
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible' && state.screen.kind === 'dashboard') {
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
  dispatch({ type: 'REFRESH_STARTED' });
  try {
    await api.refresh();
  } catch (error) {
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    dispatch({
      type: 'REFRESH_FAILED',
      message: error instanceof ApiError ? error.message : 'Refresh failed.',
    });
    return;
  }
  dispatch({ type: 'REFRESH_FINISHED' });
  await loadDashboard();
  announce('Refreshed.');
}

/* ---------- settings ---------- */

async function ensureSettingsLoaded(): Promise<void> {
  if (state.settingsLoaded) return;
  state = {
    ...state,
    settings: { ...state.settings, loadingEntries: true, loadingTokens: true },
    settingsLoaded: true,
  };
  render();
  const [entries, tokens] = await Promise.allSettled([api.vault.list(), api.tokens.list()]);
  const settings: SettingsCache = {
    ...state.settings,
    loadingEntries: false,
    loadingTokens: false,
    entries: entries.status === 'fulfilled' ? entries.value : [],
    tokens: tokens.status === 'fulfilled' ? tokens.value : [],
    entryError: entries.status === 'rejected' ? 'Could not load providers.' : null,
  };
  dispatch({ type: 'SET_SETTINGS', settings, loaded: true });
}

async function reloadSettings(): Promise<void> {
  state = { ...state, settingsLoaded: false };
  await ensureSettingsLoaded();
}

function openSettings(): void {
  dispatch({ type: 'OPEN_SETTINGS' });
  void ensureSettingsLoaded();
}

/** The top-bar + is a doorway to the full grid from any shell screen. */
function openTemplates(): void {
  dispatch({ type: 'OPEN_TEMPLATES' });
  const first = document.querySelector<HTMLElement>('.template-card');
  first?.focus({ preventScroll: true });
}

function workerUrl(): string {
  if (typeof location === 'undefined') return '';
  return `${location.origin}/api`;
}

function startTemplate(id: TemplateId): void {
  dispatch({ type: 'PICK_TEMPLATE', id, workerUrl: workerUrl() });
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
  const templateId = templateIdForEntry(entry);
  const template = templateById(templateId);
  if (!template) return;
  const form = templateFormFor(templateId, true);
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
  dispatch({ type: 'EDIT_TEMPLATE', template, form, entry });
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
  if (state.screen.kind !== 'template-form') return;
  const screen = state.screen;
  const form = screen.form;
  if (form.busy) return;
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
  const parsed = parseTemplateForm(working);
  if (!parsed.ok) {
    dispatch({ type: 'SET_TEMPLATE_FORM', form: { ...working, error: parsed.message } });
    const field = document.getElementById(`field-${parsed.field}`);
    field?.focus({ preventScroll: true });
    return;
  }
  dispatch({ type: 'SET_TEMPLATE_FORM', form: { ...working, busy: true, error: null } });
  const id = screen.editing?.id ?? `${parsed.body.provider_id}-${Date.now().toString(36)}`;
  try {
    await api.vault.save(id, parsed.body, true);
  } catch (error) {
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    dispatch({
      type: 'SET_TEMPLATE_FORM',
      form: { ...working, busy: false, error: error instanceof ApiError ? error.message : 'Could not save.' },
    });
    return;
  }
  dispatch({ type: 'CLOSE_FLOW' });
  state = { ...state, settingsLoaded: false };
  announce(`${screen.template.title} saved.`);
  await loadDashboard();
}

async function deleteEntry(id: string): Promise<void> {
  const entry = state.settings.entries.find((item) => item.id === id);
  const name = entry?.label ?? 'this provider';
  if (!window.confirm(`Remove ${name}?`)) return;
  try {
    await api.vault.remove(id);
  } catch (error) {
    dispatch({
      type: 'SET_SETTINGS',
      settings: {
        ...state.settings,
        entryError: error instanceof ApiError ? error.message : 'Could not remove.',
      },
    });
    return;
  }
  await reloadSettings();
}

async function newCode(): Promise<void> {
  if (state.settings.creatingToken) return;
  dispatch({ type: 'SET_SETTINGS', settings: { ...state.settings, creatingToken: true, tokenError: null } });
  const name = `Mac ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  let created: CreatedDeviceToken;
  try {
    created = await api.tokens.create(name);
  } catch (error) {
    dispatch({
      type: 'SET_SETTINGS',
      settings: {
        ...state.settings,
        creatingToken: false,
        tokenError: error instanceof ApiError ? error.message : 'Could not create code.',
      },
    });
    return;
  }
  dispatch({ type: 'SET_SETTINGS', settings: { ...state.settings, creatingToken: false } });
  lastFocus = document.querySelector('[data-action="new-code"]');
  dispatch({ type: 'SET_SECRET', secret: { token: created.token, copied: false } });
  await reloadSettings();
}

async function revokeToken(id: string): Promise<void> {
  const token = state.settings.tokens.find((item) => item.id === id);
  if (!window.confirm(`Revoke ${token?.name ?? 'this code'}?`)) return;
  try {
    await api.tokens.remove(id);
  } catch (error) {
    dispatch({
      type: 'SET_SETTINGS',
      settings: {
        ...state.settings,
        entryError: error instanceof ApiError ? error.message : 'Could not revoke.',
      },
    });
    return;
  }
  await reloadSettings();
}

async function generateMacCode(): Promise<void> {
  if (state.screen.kind !== 'connect-mac') return;
  const connect = state.screen.connect;
  if (connect.busy) return;
  dispatch({ type: 'SET_CONNECT', connect: { ...connect, busy: true, error: null } });
  const name = `Mac ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  try {
    const created = await api.tokens.create(name);
    dispatch({ type: 'SET_CONNECT', connect: { ...connect, busy: false, token: created.token, copied: false } });
  } catch (error) {
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    dispatch({
      type: 'SET_CONNECT',
      connect: {
        ...connect,
        busy: false,
        error: error instanceof ApiError ? error.message : 'Could not create code.',
      },
    });
  }
  state = { ...state, settingsLoaded: false };
}

async function copyMacCode(token: string): Promise<void> {
  const copied = await writeClipboard(token);
  if (state.screen.kind === 'connect-mac') {
    dispatch({ type: 'SET_CONNECT', connect: { ...state.screen.connect, copied } });
  }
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
  const secret = state.newSecret;
  if (secret) dispatch({ type: 'SET_SECRET', secret: { ...secret, copied: true } });
  announce('Copied.');
}

async function signOut(): Promise<void> {
  try {
    await api.logout();
  } catch {
    /* treat as signed out */
  }
  dispatch({ type: 'SIGN_OUT' });
}

/* ---------- events ---------- */

function toggleTheme(): void {
  dispatch({ type: 'TOGGLE_THEME' });
}

function toggleDetails(providerId: string): void {
  const next = new Set(expandedProviders);
  if (next.has(providerId)) next.delete(providerId);
  else next.add(providerId);
  expandedProviders = next;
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
      if (state.screen.kind === 'settings') dispatch({ type: 'CLOSE_FLOW' });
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
      dispatch({ type: 'CLOSE_FLOW' });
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
      dispatch({ type: 'SET_SECRET', secret: null });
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
  if (document.visibilityState === 'visible' && state.screen.kind === 'dashboard') {
    void loadDashboard();
  }
});

window.addEventListener('online', () => {
  dispatch({ type: 'SET_OFFLINE', offline: false });
  if (state.screen.kind === 'dashboard') void loadDashboard();
});

window.addEventListener('offline', () => {
  dispatch({ type: 'SET_OFFLINE', offline: true });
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
