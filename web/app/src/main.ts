import './ui/styles.css';
import { api, ApiError } from './lib/api';
import { escapeHtml, html, raw, type Html } from './lib/html';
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
  accountEntryId,
  accountLabel,
  parseTemplateForm,
  pasteLabel,
  renderConnectMac,
  renderEmptyDashboard,
  renderGrokToken,
  renderOAuth,
  renderTemplateForm,
  renderTemplateList,
  renderTemplatesScreen,
  TEMPLATES,
  templateById,
  templateForProvider,
  templateFormFor,
  templateFormSheetTitle,
  templateRoute,
  type TemplateFormState,
  type TemplateId,
} from './ui/components/templates';
import { renderSheetFrame } from './ui/components/sheet';
import { renderScaffold } from './ui/components/shell';
import { handleClick, type ClickHandlers } from './ui/actions';
import { baseProviderId, providerKey, providerMark } from './lib/providers';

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

/** `background` paints the inert dashboard behind an open sheet, so it owns no #main id. */
function renderDashboard(background = false): Html {
  const data = state.dashboard;
  const mainId = background ? '' : ' id="main"';
  if (!data || data.snapshots.length === 0) {
    return html`
      <main${raw(mainId)} class="stack empty-deck">
        ${state.dashboardError
          ? html`<p class="form-error" role="alert">${escapeHtml(state.dashboardError)}</p>`
          : null}
        ${renderEmptyDashboard()}
      </main>
    `;
  }
  return html`
    <main${raw(mainId)} class="stack">
      ${state.dashboardError
        ? html`<p class="form-error" role="alert">${escapeHtml(state.dashboardError)}</p>`
        : null}
      ${renderSummary(data.summary, { offline: state.offline })}
      ${renderProviderList(data.snapshots, openDetails())}
    </main>
  `;
}

/** Which provider cards are expanded. Kept out of the union: it is view chrome, not a screen. */
let expandedProviders = new Set<string>();
function openDetails(): Set<string> {
  return expandedProviders;
}

/**
 * The Add account filter. View chrome, not screen data: it lives here so a
 * keystroke can repaint the list without breaking the reducer's focus rules.
 */
let templateFilter = '';

/** Live-filter the Add account list without re-rendering the focused input. */
function setTemplateFilter(query: string): void {
  templateFilter = query;
  const list = document.querySelector<HTMLElement>('[data-template-list]');
  if (!list) return;
  list.innerHTML = renderTemplateList(query).value;
}

/** Keep the search box scroll position steady while a sheet is open. */
function focusTemplateFilter(): void {
  const input = document.getElementById('template-filter');
  if (input instanceof HTMLInputElement) input.focus({ preventScroll: true });
}

function renderBody(screen: AppScreen): Html {
  switch (screen.kind) {
    case 'settings':
      return renderSettings(settingsForRender(state));
    case 'connect-mac':
      return renderSheetFrame(
        { title: screen.template.title, badge: providerMark(screen.template.key, 20), brand: screen.template.key },
        renderConnectMac(screen.connect),
      );
    case 'oauth':
      return renderSheetFrame(
        { title: screen.template.title, badge: providerMark(screen.template.key, 20), brand: screen.template.key },
        renderOAuth(screen.signIn),
      );
    case 'grok-token':
      return renderSheetFrame(
        { title: screen.template.title, badge: providerMark(screen.template.key, 20), brand: screen.template.key },
        renderGrokToken(screen.form),
      );
    case 'template-form':
      return renderSheetFrame(
        { title: templateFormSheetTitle(screen.form), badge: providerMark(screen.template.key, 20), brand: screen.template.key },
        html`${renderTemplateForm(screen.form)}`,
      );
    case 'templates':
      return renderTemplatesScreen(templateFilter);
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

  const sheet = isSheetScreen(screen);
  /* The sheet is a sibling of `.app`: inside the inert shell it could not be tapped. */
  root.innerHTML = renderScaffold({
    inert: sheet,
    header: html`
      ${state.offline ? html`<p class="offline-banner" role="status">Offline</p>` : null}
      ${renderTopbar({ theme: state.theme, view: topbarView(screen), refreshing: state.refreshing })}
    `,
    body: sheet ? renderDashboard(true) : renderBody(screen),
    overlay: sheet ? renderBody(screen) : null,
  }).value;
  if (state.newSecret) root.insertAdjacentHTML('beforeend', renderModal(state.newSecret).value);

  if (state.newSecret) openModal();
  if (sheet && lastFocus === null) focusSheet();
  restoreFocus();
  if (sheet && screen.kind === 'templates') focusTemplateFilter();
}

/** Screens that paint over the dashboard in a bottom sheet. */
function isSheetScreen(screen: AppScreen): boolean {
  return (
    screen.kind === 'templates' ||
    screen.kind === 'template-form' ||
    screen.kind === 'connect-mac' ||
    screen.kind === 'oauth' ||
    screen.kind === 'grok-token'
  );
}

/** Move focus into the sheet so the first control is one swipe away. */
function focusSheet(): void {
  if (document.activeElement && document.activeElement !== document.body) return;
  const target = document.querySelector<HTMLElement>('.sheet-panel [data-action="close-sheet"]');
  target?.focus({ preventScroll: true });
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
  templateFilter = '';
  dispatch({ type: 'OPEN_TEMPLATES' });
  const first = document.querySelector<HTMLElement>('.template-card');
  first?.focus({ preventScroll: true });
}

function workerUrl(): string {
  if (typeof location === 'undefined') return '';
  return `${location.origin}/api`;
}

function startTemplate(id: TemplateId): void {
  const route = templateRoute(id);
  dispatch({ type: 'PICK_TEMPLATE', id, workerUrl: workerUrl() });
  if (state.screen.kind === 'connect-mac') {
    /* Antigravity is Mac-only: land straight on the code it needs. */
    focusFirstField();
    return;
  }
  /* The OAuth sheet must already hold its link before the user taps, see prefetchAuthorize(). */
  if (route.view === 'oauth' && state.screen.kind === 'oauth') {
    void prefetchAuthorize();
    return;
  }
  focusFirstField();
}

/** Template id for an existing vault entry, matched by provider first. */
function templateIdForEntry(entry: VaultEntry): TemplateId {
  if (entry.kind === 'custom_endpoint') return 'custom';
  if (entry.kind === 'openai_budget') return 'openai';
  const match = templateForProvider(entry.provider_id);
  return match ? match.id : 'refuseless';
}

/** The account name carried by an entry label ("OpenAI API · Work" -> "Work"). */
function entryAccountName(entry: VaultEntry): string {
  const dot = entry.label.indexOf(' · ');
  return dot === -1 ? '' : entry.label.slice(dot + 3).trim();
}

function startEditEntry(id: string): void {
  const entry = state.settings.entries.find((item) => item.id === id);
  if (!entry) return;
  const templateId = templateIdForEntry(entry);
  const template = templateById(templateId);
  if (!template) return;
  const form = templateFormFor(templateId, true);
  /* Keep a keyed account's own name so an update never renames it. */
  form.accountName = entryAccountName(entry);
  /* Exa and Higgsfield carry extra config no other lookup surfaces. */
  if (typeof entry.apiKeyId === 'string') form.apiKeyId = entry.apiKeyId;
  if (typeof entry.creditBalance === 'number') form.creditBalance = String(entry.creditBalance);
  /* Any entry carrying a budget (OpenAI, or Anthropic's optional budget) pre-fills it. */
  if (entry.monthlyBudgetUSD !== undefined) form.budget = String(entry.monthlyBudgetUSD);
  if (entry.resetDayOfMonth !== undefined) form.resetDay = String(entry.resetDayOfMonth);
  if (entry.kind === 'custom_endpoint') {
    form.url = entry.url ?? '';
    form.path = entry.remainingPath ?? '';
    form.limitPath = entry.limitPath ?? '';
    form.resetAtPath = entry.resetAtPath ?? '';
  }
  dispatch({ type: 'EDIT_TEMPLATE', template, form, entry });
  focusFirstField();
}

/** Every vault id already in use, so a new account never overwrites a sibling. */
function existingEntryIds(): string[] {
  return state.settings.entries.map((entry) => entry.id);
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
    accountName: values.accountName ?? form.accountName,
    secret: values.secret ?? form.secret,
    apiKeyId: values.apiKeyId ?? form.apiKeyId,
    creditBalance: values.creditBalance ?? form.creditBalance,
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
  /* An update keeps its exact id; a new account gets a fresh base or base:slug. */
  const id = screen.editing
    ? screen.editing.id
    : accountEntryId(parsed.body.provider_id, working.accountName, existingEntryIds());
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
  announce(`${accountLabel(screen.template.title, working.accountName)} saved.`);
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
  /* The worker deletes the orphaned snapshot too; reload the dashboard so the
     removed card disappears from the grid before the next poll. */
  if (entry) expandedProviders.delete(entry.provider_id);
  await Promise.all([reloadSettings(), loadDashboard()]);
}

/** The vault entry backing a dashboard card, if this provider is cloud-configured. */
function entryForProvider(providerId: string): VaultEntry | undefined {
  return (
    state.settings.entries.find((item) => item.provider_id === providerId) ??
    /* A Mac-synced card has no entry under its exact id; match its base id. */
    state.settings.entries.find((item) => baseProviderId(item.provider_id) === baseProviderId(providerId))
  );
}

/** Template id for a provider id that has no vault entry yet (e.g. a Mac-synced card). */
function templateIdForProvider(providerId: string): TemplateId {
  const key = providerKey(providerId);
  /* A base-id match covers `openai:work` and the base provider alike. */
  const exact = templateForProvider(providerId);
  if (exact) return exact.id;
  /* Only API templates take a key form; a plan card without an entry re-runs sign-in. */
  const match = TEMPLATES.find((template) => template.group === 'api' && template.key === key);
  if (match) return match.id;
  const plan = TEMPLATES.find((template) => template.group === 'plan' && template.key === key);
  return plan ? plan.id : 'custom';
}

/**
 * "Update credentials" / "Sign in again" on a card: jump straight into that
 * provider's credential form, pre-filled from its vault entry when one exists.
 * A Mac-only card has nothing to pre-fill, so it opens the template fresh.
 */
async function updateCredentials(providerId: string): Promise<void> {
  if (!state.settingsLoaded) await ensureSettingsLoaded();
  const entry = entryForProvider(providerId);
  if (entry) {
    startEditEntry(entry.id);
    return;
  }
  startTemplate(templateIdForProvider(providerId));
}

/**
 * "Remove" on a card: drop its vault entry (which also clears the orphaned
 * snapshot server-side) and, for a Mac-only card, delete the bare snapshot so
 * the card cannot linger. The dashboard reloads immediately either way.
 */
async function removeProvider(providerId: string): Promise<void> {
  if (!state.settingsLoaded) await ensureSettingsLoaded();
  const entry = entryForProvider(providerId);
  const name = entry?.label ?? providerDisplayName(providerId);
  if (!window.confirm(`Remove ${name}?`)) return;
  try {
    if (entry) await api.vault.remove(entry.id);
    /* A snapshot can outlive its vault entry (Mac sync), so always clear it. */
    await api.snapshots.remove(providerId);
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
  expandedProviders.delete(providerId);
  announce(`${name} removed.`);
  await Promise.all([reloadSettings(), loadDashboard()]);
}

/** The card's own label when no vault entry names the provider. */
function providerDisplayName(providerId: string): string {
  const snapshot = state.dashboard?.snapshots.find((item) => item.provider_id === providerId);
  return snapshot?.display_name?.trim() || providerId;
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

/* ---------- direct mobile sign-in ---------- */

/**
 * Pre-fetch the authorize URL the moment the OAuth sheet opens.
 *
 * iOS Safari cancels any `window.open()` issued after an `await`, so the sheet
 * cannot open the provider at tap time. Fetching up front lets the sheet render
 * the sign-in control as a native `<a href target="_blank">`, which no popup
 * blocker touches.
 */
async function prefetchAuthorize(): Promise<void> {
  if (state.screen.kind !== 'oauth') return;
  const screen = state.screen;
  if (screen.signIn.authorizeUrl) return;
  const providerId = screen.template.providerId;
  dispatch({
    type: 'SET_OAUTH',
    signIn: { ...screen.signIn, busy: true, authorizeError: null, error: null },
  });
  try {
    const { authorize_url } = await api.oauth.start(providerId);
    if (state.screen.kind !== 'oauth' || state.screen.template.providerId !== providerId) return;
    dispatch({
      type: 'SET_OAUTH',
      signIn: { ...state.screen.signIn, authorizeUrl: authorize_url, busy: false, started: true, authorizeError: null },
    });
  } catch (error) {
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    if (state.screen.kind !== 'oauth' || state.screen.template.providerId !== providerId) return;
    dispatch({
      type: 'SET_OAUTH',
      signIn: {
        ...state.screen.signIn,
        busy: false,
        authorizeError: error instanceof ApiError ? error.message : 'Could not start sign-in.',
      },
    });
  }
}

/** The retry button on a failed pre-fetch: drop the error and fetch again. */
function retryAuthorize(): void {
  void prefetchAuthorize();
}

async function copyAuthorizeLink(url: string): Promise<void> {
  const copied = await writeClipboard(url);
  announce(copied ? 'Sign-in link copied.' : 'Select and copy the link manually.');
}

/** Step 2: exchange the pasted callback URL or code, then show the live card. */
async function completeOAuth(input: string): Promise<void> {
  if (state.screen.kind !== 'oauth') return;
  const screen = state.screen;
  const trimmed = input.trim();
  if (screen.signIn.submitting) return;
  if (!trimmed) {
    dispatch({
      type: 'SET_OAUTH',
      signIn: { ...screen.signIn, error: `Enter the ${pasteLabel(screen.template.id).toLowerCase()}.` },
    });
    return;
  }
  dispatch({
    type: 'SET_OAUTH',
    signIn: { ...screen.signIn, input: trimmed, submitting: true, error: null },
  });
  try {
    /* The worker owns OAuth vault ids (one entry per plan provider), so plan
       sign-in stays single-account; key forms and Grok take an account name. */
    await api.oauth.complete(screen.template.providerId, trimmed);
  } catch (error) {
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    dispatch({
      type: 'SET_OAUTH',
      signIn: {
        ...screen.signIn,
        input: trimmed,
        submitting: false,
        error: error instanceof ApiError ? error.message : 'Could not connect.',
      },
    });
    return;
  }
  dispatch({ type: 'CLOSE_FLOW' });
  state = { ...state, settingsLoaded: false };
  announce(`${screen.template.title} connected.`);
  await loadDashboard();
}

/* ---------- Grok token ---------- */

async function submitGrokToken(input: string, accountName: string): Promise<void> {
  if (state.screen.kind !== 'grok-token') return;
  const screen = state.screen;
  const token = input.trim();
  const account = accountName.trim();
  if (screen.form.busy) return;
  if (!token) {
    dispatch({ type: 'SET_GROK_TOKEN', form: { ...screen.form, error: 'Enter a token.' } });
    return;
  }
  dispatch({ type: 'SET_GROK_TOKEN', form: { ...screen.form, accountName: account, token, busy: true, error: null } });
  /* A named or repeat Grok account saves as `grok:slug`; a first unnamed one
     keeps the bare id the worker already reads. */
  const providerId = account
    ? accountEntryId(screen.template.providerId, account, existingEntryIds())
    : screen.template.providerId;
  try {
    await api.vault.save(
      providerId,
      {
        provider_id: providerId,
        label: accountLabel(screen.template.title, account),
        kind: 'api_key',
        config: { secret: token },
      },
      true,
    );
  } catch (error) {
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    dispatch({
      type: 'SET_GROK_TOKEN',
      form: {
        ...screen.form,
        token,
        busy: false,
        error: error instanceof ApiError ? error.message : 'Could not save.',
      },
    });
    return;
  }
  dispatch({ type: 'CLOSE_FLOW' });
  state = { ...state, settingsLoaded: false };
  announce(`${screen.template.title} connected.`);
  await loadDashboard();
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

/** Every click action, bound to this shell's state and API calls. */
const clickHandlers: ClickHandlers = {
  toggleTheme,
  toggleView: () => {
    if (state.screen.kind === 'settings') dispatch({ type: 'CLOSE_FLOW' });
    else openSettings();
  },
  refresh: () => void handleRefresh(),
  reload: () => void bootstrap(),
  toggleDetails: (providerId) => toggleDetails(providerId),
  addEntry: openTemplates,
  pickTemplate: (id) => startTemplate(id),
  oauthStart: () => retryAuthorize(),
  copyOauthLink: (url) => void copyAuthorizeLink(url),
  openMacSync: () => dispatch({ type: 'OPEN_MAC_SYNC', workerUrl: workerUrl() }),
  closeSheet: () => dispatch({ type: 'CLOSE_FLOW' }),
  generateMacCode: () => void generateMacCode(),
  copyMacCode: (token) => void copyMacCode(token),
  copyEndpoint: (token) => void copyEndpoint(token),
  editEntry: (id) => startEditEntry(id),
  deleteEntry: (id) => void deleteEntry(id),
  updateCredentials: (providerId) => void updateCredentials(providerId),
  removeProvider: (providerId) => void removeProvider(providerId),
  newCode: () => void newCode(),
  revokeToken: (id) => void revokeToken(id),
  copyToken: (token) => void copyToken(token),
  closeSecret: () => dispatch({ type: 'SET_SECRET', secret: null }),
  logout: () => void signOut(),
};

document.addEventListener('click', (event) => {
  handleClick(event.target as HTMLElement | null, clickHandlers);
});

document.addEventListener('submit', (event) => {
  const formElement = event.target;
  if (!(formElement instanceof HTMLFormElement)) return;
  const kind = formElement.dataset.form;
  if (kind === 'template') {
    event.preventDefault();
    void submitTemplate(formElement);
    return;
  }
  if (kind === 'oauth') {
    event.preventDefault();
    const data = new FormData(formElement);
    void completeOAuth(String(data.get('input') ?? ''));
    return;
  }
  if (kind === 'grok') {
    event.preventDefault();
    const data = new FormData(formElement);
    void submitGrokToken(String(data.get('token') ?? ''), String(data.get('accountName') ?? ''));
  }
});

/* The Add account filter: live narrowing on each keystroke, no re-render, no
   lost focus. `search` fires on the iOS clear button; `input` covers typing. */
document.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.dataset.filter !== 'templates') return;
  setTemplateFilter(target.value);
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
