import './ui/styles.css';
import { api, ApiError } from './lib/api';
import { html, raw, type Html } from './lib/html';
import {
  browserStorage,
  clearAccountScopedData,
  clearDashboardCache,
  isFreshCachedDashboard,
  readDashboardCache,
  readIdentity,
  readTheme,
  validDashboard,
  writeDashboardCache,
  writeIdentity,
  writeTheme,
} from './lib/cache';
import {
  parseEmailInput,
  readAccountEmails,
  setAccountEmail,
  type AccountEmails,
} from './lib/account-emails';
import type { CreatedDeviceToken, DashboardResponse, RefreshOutcome, Theme, VaultEntry } from './lib/types';
import {
  moveItem,
  parseTags,
  providerGroups,
  readDashboardLayout,
  visibleSummary,
  writeDashboardLayout,
  type CategoryId,
  type DashboardLayout,
} from './lib/dashboard-layout';
import {
  clearAllHidden,
  deleteCustomView,
  resolveDashboardView,
  saveCustomView,
  selectView,
  setAccountMeta,
  setAccountNote,
  setLayoutTagFilter,
  toggleAutoHideExhausted,
  toggleCategoryFilter,
  toggleHideAccount,
  toggleHideBrand,
  toggleHideCategory,
  toggleHideModel,
  validateCustomViewName,
  visiblePoolsForSnapshot,
  type ResolvedDashboardView,
} from './lib/dashboard-views';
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
import {
  createDashboardLoadQueue,
  type DashboardLoadOptions,
} from './lib/dashboard-load';
import { copyWithFeedback } from './ui/components/copy-feedback';
import { renderTopbar, type TopbarView } from './ui/components/topbar';
import { renderGate } from './ui/components/gate';
import {
  accountTag,
  activeAccountIndex,
  cardAccountName,
  cardTimeLabels,
  renderProviderGroup,
  renderProviderList,
  renderTagFilter,
  tagKey,
  usedTags,
} from './ui/components/provider-card';
import { renderEmptyViewState, renderUndoToast, renderViewBar } from './ui/components/dashboard-views';
import { renderSummary } from './ui/components/summary';
import { renderSettings } from './ui/components/settings';
import { renderDashboardLayout } from './ui/components/dashboard-layout';
import { renderSecretDialog } from './ui/components/secrets-dialog';
import {
  accountEntryId,
  accountLabel,
  parseTemplateForm,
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
  type PickerLocation,
  type TemplateFormState,
  type TemplateId,
} from './ui/components/templates';
import { renderSheetFrame } from './ui/components/sheet';
import { renderScaffold } from './ui/components/shell';
import { handleClick, type ClickHandlers } from './ui/actions';
import { accountSlug, providerKey, providerMark } from './lib/providers';

export type { AppEvent, AppScreen, AppState } from './lib/state';

const POLL_INTERVAL_MS = 30_000;

const mount = document.getElementById('app');
if (!mount) throw new Error('Missing #app root');
const root: HTMLElement = mount;

const storage = browserStorage();
let dashboardLayout = readDashboardLayout(storage);
const activeAccounts = new Map<string, string>();

/*
 * The signed-in app user whose browser-local data may be shown. It is read
 * only from the dashboard payload, never guessed from GitHub identity, and it
 * drops to null the instant the session ends, so a second user on this browser
 * sees none of the first one's saved account emails even on colliding ids.
 */
let identity: string | null = readIdentity(storage);
let accountEmails: AccountEmails = readAccountEmails(storage, identity);

/** Adopt the app user a dashboard payload names; another user starts empty. */
function adoptIdentity(user: string | undefined): void {
  const next = typeof user === 'string' && user ? user : null;
  if (next === identity) return;
  identity = next;
  accountEmails = readAccountEmails(storage, identity);
  writeIdentity(storage, identity);
}

/** The saved emails, but only once we know whose they are. */
function shownEmails(): AccountEmails {
  return identity ? accountEmails : {};
}

const prefersDark = (): boolean =>
  typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : true;

function initialTheme(): Theme {
  const stored = readTheme(storage);
  if (stored) return stored;
  return prefersDark() ? 'dark' : 'light';
}

/* Boot from cache on frame 0: the dashboard paints before any network call. */
const cached = readDashboardCache(storage);
/* A cached payload names its app user, so frame 0 can show that user's own
   saved emails without waiting on the network. */
if (cached?.user) adoptIdentity(cached.user);
const offlineAtBoot = typeof navigator !== 'undefined' ? !navigator.onLine : false;

let state: AppState = initialAppState(initialTheme(), offlineAtBoot);
state = reduceState(state, { type: 'BOOT', cached, theme: state.theme });
if (dashboardLayout.filterTag) {
  state = reduceState(state, { type: 'SET_FILTER_TAG', tag: dashboardLayout.filterTag });
}

let pollTimer: number | undefined;
let organizeOpen = false;
let viewFormError: string | null = null;
const openLayoutGroups = new Set<string>();
let layoutFilterQuery = '';
let undoState: { message: string; restore: () => void | Promise<void> } | null = null;
let undoTimer: number | undefined;
let lastDashboardNow = Date.now();
let sheetOpener: string | null = null;
let secretOpener: string | null = null;
let sessionVersion = 0;
let flowVersion = 0;
let settingsRequest = 0;
let settingsFlight: Promise<void> | null = null;

function clearUndo(): void {
  window.clearTimeout(undoTimer);
  undoTimer = undefined;
  undoState = null;
}

function showUndo(message: string, restore: () => void | Promise<void>): void {
  window.clearTimeout(undoTimer);
  undoState = { message, restore };
  undoTimer = window.setTimeout(() => {
    undoState = null;
    if (state.screen.kind === 'dashboard') render();
  }, 12_000);
}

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
          ? html`<p class="form-error" role="alert">${state.dashboardError}</p>`
          : null}
        ${renderEmptyDashboard(pickerQueries['first-account'])}
      </main>
    `;
  }
  const now = Date.now();
  if (!background) lastDashboardNow = now;
  const filter = activeTag();
  const view = resolveDashboardView(data.snapshots, dashboardLayout, now, filter);
  const tagChips = renderTagFilter(dashboardLayout, filter);
  return html`
    <main${raw(mainId)} class="stack">
      ${state.dashboardError
        ? html`<p class="form-error" role="alert">${state.dashboardError}</p>`
        : null}
      ${dashboardSummary(data, view)}
      ${undoState && !background ? renderUndoToast({ message: undoState.message }) : null}
      ${renderViewBar(view, dashboardLayout, organizeOpen, viewFormError)}
      ${view.visible.length > 0 || !view.filterTag ? tagChips : null}
      ${view.visible.length
        ? renderProviderList(data.snapshots, openDetails(), showingSavedReadings(now), dashboardLayout, activeAccounts, filter, shownEmails(), now, organizeOpen)
        : renderEmptyViewState(view, dashboardLayout, organizeOpen)}
    </main>
  `;
}

/** The tag filter only applies while it still matches something the user saved. */
function activeTag(): string | null {
  const tag = state.filterTag;
  if (!tag) return null;
  const key = tagKey(tag);
  const used = usedTags(dashboardLayout);
  return used.find(item => tagKey(item) === key) ?? null;
}

function revalidatingFreshCache(now = Date.now()): boolean {
  return !state.offline && !state.dashboardConfirmed && !state.dashboardError && isFreshCachedDashboard(state.dashboard, now);
}

function showingSavedReadings(now = Date.now()): boolean {
  if (state.offline) return true;
  if (state.dashboardConfirmed) return false;
  return !revalidatingFreshCache(now);
}

function dashboardSummary(data: DashboardResponse, view: ResolvedDashboardView): Html {
  const freshRevalidate = revalidatingFreshCache();
  return renderSummary(visibleSummary(data.summary, data.snapshots, dashboardLayout, view.visible), {
    snapshots: view.visible,
    offline: state.offline,
    cached: !state.dashboardConfirmed && !freshRevalidate,
    updating: freshRevalidate,
    viewName: view.activeViewName,
    exhaustedHiddenCount: view.exhaustedHidden.length,
    manualHiddenCount: view.manualHiddenCount,
    exhaustedPoolsHiddenCount: view.exhaustedPoolsHiddenCount,
  });
}

/** Which provider cards are expanded. Kept out of the union: it is view chrome, not a screen. */
let expandedProviders = new Set<string>();
function openDetails(): Set<string> {
  return expandedProviders;
}

// Both pickers may be mounted at once. Keep each query with its own results.
const pickerQueries: Record<PickerLocation, string> = { 'first-account': '', 'add-account': '' };

function setTemplateFilter(input: HTMLInputElement): void {
  const location = input.dataset.picker;
  if (location !== 'first-account' && location !== 'add-account') return;
  pickerQueries[location] = input.value;
  const list = document.getElementById(`${location}-results`);
  if (list) list.innerHTML = renderTemplateList(input.value, location).value;
}

/** Keep the search box scroll position steady while a sheet is open. */
function focusTemplateFilter(): void {
  const input = document.getElementById('template-filter');
  if (input instanceof HTMLInputElement) input.focus({ preventScroll: true });
}

function layoutSectionMarkup(): Html {
  return renderDashboardLayout(state.dashboard?.snapshots ?? [], dashboardLayout, shownEmails(), {
    openGroups: openLayoutGroups,
    query: layoutFilterQuery,
  });
}

function renderBody(screen: AppScreen, background = false): Html {
  switch (screen.kind) {
    case 'settings':
      return renderSettings(settingsForRender(state), layoutSectionMarkup(), background);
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
      return renderTemplatesScreen(pickerQueries['add-account']);
    case 'loading':
      return html`<main class="gate" id="main"><h1 class="gate-title">UsageBox</h1><p class="hint" role="status">Loading accounts…</p></main>`;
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
  const field = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
  const selection = field ? [field.selectionStart, field.selectionEnd] : null;

  if (screen.kind === 'gate') {
    root.innerHTML = html`<div class="app">${renderGate(screen.error)}</div>`.value;
    return;
  }

  if (screen.kind === 'error' || screen.kind === 'loading') {
    root.innerHTML = html`<div class="app">${renderBody(screen)}</div>`.value;
    return;
  }

  const sheet = isSheetScreen(screen);
  const backdrop =
    sheet && state.returnScreen === 'settings'
      ? renderBody({ kind: 'settings' }, true)
      : sheet
        ? renderDashboard(true)
        : renderBody(screen);
  /* The sheet is a sibling of `.app`: inside the inert shell it could not be tapped. */
  root.innerHTML = renderScaffold({
    inert: sheet,
    header: html`
      ${state.offline ? html`<p class="offline-banner" role="status">Offline</p>` : null}
      ${renderTopbar({ theme: state.theme, view: topbarView(screen), refreshing: state.refreshing })}
    `,
    body: backdrop,
    overlay: sheet ? renderBody(screen) : null,
  }).value;
  if (state.newSecret) root.insertAdjacentHTML('beforeend', renderModal(state.newSecret).value);

  if (state.newSecret) openModal();
  if (sheet) focusSheet();
  if (sheet && screen.kind === 'templates') focusTemplateFilter();
  if (screen.kind === 'settings' && layoutFocusPending) focusLayoutSection();
  if (field?.id && (sheet || field.dataset.picker === 'first-account')) {
    const replacement = document.getElementById(field.id);
    if (replacement instanceof HTMLInputElement && !replacement.closest('[inert]') && replacement.form?.dataset.form === field.form?.dataset.form) {
      replacement.focus({ preventScroll: true });
      if (selection && selection[0] !== null && selection[1] !== null) {
        replacement.setSelectionRange(selection[0], selection[1]);
      }
    }
  }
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

/** The "Manage dashboard layout" dashboard link lands on this section. */
let layoutFocusPending = false;

function focusLayoutSection(): void {
  layoutFocusPending = false;
  const section = root.querySelector<HTMLElement>('#dashboard-layout');
  if (!section) return;
  section.scrollIntoView({ block: 'start' });
  root.querySelector<HTMLElement>('#dashboard-layout-title')?.focus({ preventScroll: true });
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
      ${renderSecretDialog(secret.token, secret.copied, workerUrl())}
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

function focusSelector(element: Element | null): string | null {
  const action = element?.closest<HTMLElement>('[data-action]')?.dataset;
  if (!action?.action) return null;
  return `[data-action="${CSS.escape(action.action)}"]` +
    (action.id ? `[data-id="${CSS.escape(action.id)}"]` : '') +
    (action.provider ? `[data-provider="${CSS.escape(action.provider)}"]` : '');
}

function focusAction(selector: string | null, fallback: string): void {
  const target = selector && root.querySelector<HTMLElement>(selector);
  (target || root.querySelector<HTMLElement>(fallback))?.focus({ preventScroll: true });
}

function announce(message: string): void {
  const region = document.getElementById('live-region');
  if (region) region.textContent = message;
}

/** Every state change flows through here: one reducer, then one render. */
function dispatch(event: AppEvent): void {
  const previousScreen = state.screen.kind;
  const hadSheet = isSheetScreen(state.screen);
  const hadSecret = !!state.newSecret;
  const focusedAction = focusSelector(document.activeElement);
  const previousDashboard = state.dashboard;
  const wasShowingSaved = showingSavedReadings();
  state = reduceState(state, event);
  if (isSheetScreen(state.screen) && !hadSheet) sheetOpener = focusedAction;
  if (['OPEN_TEMPLATES', 'PICK_TEMPLATE', 'EDIT_TEMPLATE', 'OPEN_SETTINGS', 'CLOSE_FLOW', 'OPEN_MAC_SYNC'].includes(event.type)) flowVersion++;
  if (event.type === 'UNAUTH_401' || event.type === 'SIGN_OUT') {
    window.clearTimeout(resetRefreshFeedback);
    clearUndo();
    sessionVersion++;
    settingsRequest++;
    settingsFlight = null;
    dashboardQueue.invalidate();
    flowVersion++;
    organizeOpen = false;
    viewFormError = null;
    openLayoutGroups.clear();
    layoutFilterQuery = '';
    expandedProviders.clear();
    activeAccounts.clear();
    pickerQueries['first-account'] = '';
    pickerQueries['add-account'] = '';
    clearDashboardCache(storage);
    clearAccountScopedData(storage);
    identity = null;
    accountEmails = {};
    stopPolling();
  }
  if (event.type === 'REFRESH_STARTED' || event.type === 'REFRESH_FINISHED' || event.type === 'REFRESH_FAILED') {
    setRefreshPhase(state.refreshing ? 'checking' : 'idle', state.refreshing ? 'Checking accounts' : 'Refresh');
    if (event.type !== 'REFRESH_FAILED') return;
    if (state.screen.kind !== 'dashboard') {
      announce(event.message);
      return;
    }
    if (patchDashboard(previousDashboard, wasShowingSaved)) return;
  }
  if (event.type === 'TOGGLE_THEME') writeTheme(storage, state.theme);
  if (event.type === 'LOADED' || event.type === 'LOAD_FAILED' || event.type === 'SET_DASHBOARD_ERROR') {
    if (previousScreen === state.screen.kind && previousScreen !== 'dashboard' && previousScreen !== 'error') return;
    if (previousScreen === 'dashboard' && state.screen.kind === 'dashboard' && patchDashboard(previousDashboard, wasShowingSaved)) return;
  }
  if (event.type === 'SET_SETTINGS' && state.screen.kind !== 'settings') return;
  render();
  if (hadSheet && !isSheetScreen(state.screen)) {
    focusAction(sheetOpener, '[data-action="add-entry"]');
    sheetOpener = null;
  } else if (hadSecret && !state.newSecret) {
    focusAction(secretOpener, '[data-action="new-code"]');
    secretOpener = null;
  }
}

/** Polls leave the shell and unchanged account controls mounted, preserving focus. */
function patchDashboard(previous: DashboardResponse | null, wasShowingSaved: boolean): boolean {
  const main = root.querySelector<HTMLElement>('main#main');
  const list = main?.querySelector<HTMLElement>(':scope > .grid[role="list"]');
  const data = state.dashboard;
  if (main && data?.snapshots.length === 0 && previous?.snapshots.length === 0 && !state.dashboardError) {
    main.querySelector(':scope > [role="alert"]')?.remove();
    return true;
  }
  /* A poll can re-render the card a gesture started on; never page a stale group. */
  swipeStart = null;
  if (!main || !data?.snapshots.length || !previous) return false;

  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (focused?.closest('.organize-panel, [data-form="card-meta"]')) return true;

  const now = Date.now();
  const filter = activeTag();
  const prevView = resolveDashboardView(previous.snapshots, dashboardLayout, lastDashboardNow, filter);
  const nextView = resolveDashboardView(data.snapshots, dashboardLayout, now, filter);

  if (!list && nextView.visible.length > 0) return false;

  const alert = main.querySelector(':scope > [role="alert"]');
  if (!state.dashboardError) alert?.remove();
  else if (alert) alert.textContent = state.dashboardError;
  else main.insertAdjacentHTML('afterbegin', html`<p role="alert" class="form-error">${state.dashboardError}</p>`.value);

  const summary = main.querySelector('.summary');
  const nextSummary = dashboardSummary(data, nextView).value.trim();
  if (summary && summary.outerHTML !== nextSummary) summary.outerHTML = nextSummary;

  const existingToast = main.querySelector(':scope > .undo-toast');
  if (!undoState) existingToast?.remove();
  else {
    const nextToast = renderUndoToast({ message: undoState.message }).value.trim();
    if (existingToast) existingToast.outerHTML = nextToast;
    else if (summary) summary.insertAdjacentHTML('afterend', nextToast);
    else main.insertAdjacentHTML('afterbegin', nextToast);
  }

  if (!list) return nextView.visible.length === 0 && prevView.visible.length === 0;
  if (nextView.visible.length === 0) return false;

  if (!organizeOpen) {
    const viewBar = main.querySelector('.view-bar');
    const nextViewBar = renderViewBar(nextView, dashboardLayout, false, viewFormError).value.trim();
    if (viewBar && viewBar.outerHTML !== nextViewBar && !viewBar.contains(focused)) {
      viewBar.outerHTML = nextViewBar;
    }
  }

  const focusActionSelector = focusSelector(focused);
  const carouselForm = focused?.closest<HTMLFormElement>('[data-form="account-carousel"]');
  const carouselValue = focused instanceof HTMLButtonElement ? focused.value : '';
  const rows = new Map(Array.from(list.children, item => [item.getAttribute('data-group-id'), item]));
  const saved = showingSavedReadings();
  const oldGroups = new Map(prevView.groups.map(group => [group.id, group]));
  nextView.groups.forEach((group, index) => {
    const old = rows.get(group.id);
    rows.delete(group.id);
    const position = activeAccountIndex(group, activeAccounts, dashboardLayout.accounts);
    const row = group.accounts[position];
    const oldGroup = oldGroups.get(group.id);
    const oldRow = oldGroup?.accounts.find(item => item.provider_id === row.provider_id);
    const prevPools = oldRow ? visiblePoolsForSnapshot(oldRow, dashboardLayout, lastDashboardNow).visible : null;
    const nextPools = visiblePoolsForSnapshot(row, dashboardLayout, now).visible;
    const reused = old && list.children[index] === old && wasShowingSaved === saved &&
      old.getAttribute('data-active-account') === row.provider_id &&
      oldGroup?.accounts.length === group.accounts.length &&
      oldGroup?.accounts.findIndex(item => item.provider_id === row.provider_id) === position &&
      JSON.stringify(oldRow) === JSON.stringify(row) &&
      JSON.stringify(prevPools) === JSON.stringify(nextPools);
    if (reused) {
      const labels = cardTimeLabels(row, saved);
      const reset = old.querySelector('[data-card-reset]');
      const observation = old.querySelector('[data-card-observation]');
      if (reset && reset.textContent !== labels.reset) reset.textContent = labels.reset;
      if (observation && observation.textContent !== labels.observation) observation.textContent = labels.observation;
      return;
    }
    const next = document.createElement('template');
    next.innerHTML = renderProviderGroup(group, index, openDetails(), saved, dashboardLayout, activeAccounts, shownEmails(), now).value;
    old?.remove();
    list.insertBefore(next.content, list.children[index] ?? null);
  });
  rows.forEach(item => item.remove());
  lastDashboardNow = now;
  if (focused && !focused.isConnected && (focusActionSelector || carouselForm)) {
    const selector = carouselForm
      ? `form[data-form="account-carousel"][data-group-id="${CSS.escape(carouselForm.dataset.groupId ?? '')}"] button[value="${CSS.escape(carouselValue)}"]`
      : focusActionSelector;
    focusAction(selector, '[data-action="add-entry"]');
  }
  return true;
}

/* ---------- data flow ---------- */

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/**
 * One dashboard read at a time, however many passive triggers fire (poll,
 * visibility, reconnect). Passive callers join the flight in progress; a caller
 * that just changed the server passes `fresh` so it never adopts a response
 * that predates its write. Every result is applied only while its ticket is
 * still the newest, so a late success, error or 401 from a superseded request
 * is discarded rather than overwriting the change that followed it.
 */
const dashboardQueue = createDashboardLoadQueue();

function loadDashboard(options: DashboardLoadOptions = {}): Promise<boolean> {
  return dashboardQueue.load(async request => {
    try {
      const data = await api.dashboard();
      if (!dashboardQueue.isCurrent(request)) return false;
      if (!validDashboard(data)) throw new Error('Invalid dashboard payload');
      adoptIdentity(data.user);
      writeDashboardCache(storage, data);
      dispatch({ type: 'LOADED', dashboard: data });
      startPolling();
      return true;
    } catch (error) {
      if (!dashboardQueue.isCurrent(request)) return false;
      if (isUnauthorized(error)) {
        dispatch({ type: 'UNAUTH_401' });
        return false;
      }
      dispatch({
        type: 'LOAD_FAILED',
        message: error instanceof ApiError ? error.message : state.dashboard ? 'Could not refresh.' : 'Could not load.',
      });
      if (state.dashboard) startPolling();
      return false;
    }
  }, options);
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

/** Update the control in place so a keyboard user can refresh again from the same spot. */
function setRefreshPhase(phase: 'idle' | 'checking' | 'done', label: string): void {
  const button = root.querySelector<HTMLButtonElement>('[data-action="refresh"]');
  if (!button) return;
  button.dataset.phase = phase;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-disabled', String(phase === 'checking'));
  button.setAttribute('aria-busy', String(phase === 'checking'));
}

let resetRefreshFeedback: number | undefined;

function confirmRefresh(updated: number): void {
  const message = updated === 0 ? 'No new readings' : `${updated} ${updated === 1 ? 'account' : 'accounts'} updated`;
  announce(message + '.');
  setRefreshPhase(updated > 0 ? 'done' : 'idle', message + '. Refresh again');
  const age = root.querySelector<HTMLElement>('#main [data-sync-age]');
  const originalAge = age?.textContent ?? '';
  if (age && !state.offline) age.textContent = message;
  resetRefreshFeedback = window.setTimeout(() => {
    if (age?.isConnected && age.textContent === message) age.textContent = originalAge;
    setRefreshPhase('idle', 'Refresh');
  }, 3600);
}

async function handleRefresh(): Promise<void> {
  if (state.refreshing) return;
  const version = sessionVersion;
  window.clearTimeout(resetRefreshFeedback);
  dispatch({ type: 'REFRESH_STARTED' });
  announce('Checking accounts.');
  let outcome: RefreshOutcome | undefined;
  let failure: string | null = null;
  try {
    outcome = await api.refresh();
    if (outcome && !outcome.ok) failure = `${outcome.updated} updated. ${outcome.providerFailures + outcome.writeFailures} failed. ${outcome.error ?? ''}`.trim();
  } catch (error) {
    if (version !== sessionVersion) return;
    if (isUnauthorized(error)) {
      dispatch({ type: 'UNAUTH_401' });
      return;
    }
    failure = error instanceof ApiError ? error.message : 'Refresh failed.';
  }
  if (version !== sessionVersion) return;
  const loaded = await loadDashboard({ fresh: true });
  if (version !== sessionVersion) return;
  if (failure) {
    dispatch({ type: 'REFRESH_FAILED', message: failure });
  } else {
    dispatch({ type: 'REFRESH_FINISHED' });
    if (loaded && outcome && !isSheetScreen(state.screen) && !state.newSecret) confirmRefresh(outcome.updated);
  }
}

/* ---------- settings ---------- */

async function ensureSettingsLoaded(): Promise<void> {
  if (state.settingsLoaded) return;
  if (settingsFlight) return settingsFlight;
  const request = ++settingsRequest;
  settingsFlight = fetchSettings(request).finally(() => {
    if (request === settingsRequest) settingsFlight = null;
  });
  return settingsFlight;
}

async function fetchSettings(request: number): Promise<void> {
  state = {
    ...state,
    settings: { ...state.settings, loadingEntries: true, loadingTokens: true },
    settingsLoaded: false,
  };
  if (state.screen.kind === 'settings') render();
  const [entries, tokens] = await Promise.allSettled([api.vault.list(), api.tokens.list()]);
  if (request !== settingsRequest) return;
  if ([entries, tokens].some(result => result.status === 'rejected' && isUnauthorized(result.reason))) {
    dispatch({ type: 'UNAUTH_401' });
    return;
  }
  const settings: SettingsCache = {
    ...state.settings,
    loadingEntries: false,
    loadingTokens: false,
    entries: entries.status === 'fulfilled' ? entries.value : [],
    tokens: tokens.status === 'fulfilled' ? tokens.value : [],
    entryError: entries.status === 'rejected' ? 'Could not load providers.' : null,
    tokenError: tokens.status === 'rejected' ? 'Could not load Mac codes.' : null,
  };
  dispatch({ type: 'SET_SETTINGS', settings, loaded: entries.status === 'fulfilled' && tokens.status === 'fulfilled' });
}

async function reloadSettings(): Promise<void> {
  settingsFlight = null;
  state = { ...state, settingsLoaded: false };
  await ensureSettingsLoaded();
}

function openSettings(): void {
  dispatch({ type: 'OPEN_SETTINGS' });
  if (state.settingsLoaded) void reloadSettings();
  else void ensureSettingsLoaded();
}

/** The top-bar + is a doorway to the full grid from any shell screen. */
function openTemplates(): void {
  pickerQueries['add-account'] = '';
  dispatch({ type: 'OPEN_TEMPLATES' });
  focusTemplateFilter();
}

function workerUrl(): string {
  if (typeof location === 'undefined') return '';
  return location.origin;
}

function startTemplate(id: TemplateId, editing?: VaultEntry): void {
  const route = templateRoute(id);
  dispatch({ type: 'PICK_TEMPLATE', id, workerUrl: workerUrl(), editing });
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
  if (templateRoute(templateId).view !== 'template-form') {
    startTemplate(templateId, entry);
    return;
  }
  const form = templateFormFor(templateId, true);
  /* The manual plan's allotment is in credits, not USD, so it survives the
     generic budget reset below and is restored from `monthlyBudget`. */
  const manualPlan = template.kind === 'manual_credits';
  if (entry.kind !== 'openai_budget' && !manualPlan) {
    form.budget = '';
    form.resetDay = '';
  }
  /* Keep a keyed account's own name so an update never renames it. */
  form.accountName = entryAccountName(entry);
  /* Exa and Higgsfield carry extra config no other lookup surfaces. */
  if (typeof entry.apiKeyId === 'string') form.apiKeyId = entry.apiKeyId;
  if (typeof entry.organizationId === 'string') form.organizationId = entry.organizationId;
  if (typeof entry.creditBalance === 'number') form.creditBalance = String(entry.creditBalance);
  /* A manual plan has no live read, so the card's last reported figure is the
     only balance the form can offer; without it an edit would ask the user to
     retype a number the card already shows. */
  const manualReading = manualPlan ? state.dashboard?.snapshots.find(row => row.provider_id === entry.provider_id) : undefined;
  if (manualPlan && form.creditBalance === '' && typeof manualReading?.remaining_usd === 'number') {
    form.creditBalance = String(manualReading.remaining_usd);
  }
  /* A manual plan's renewal date is the user's own; a legacy entry has none. */
  if (manualPlan && typeof entry.renewalAt === 'string' && entry.renewalAt) form.renewalAt = entry.renewalAt.slice(0, 10);
  /* Any entry carrying a budget (OpenAI, or Anthropic's optional budget) pre-fills it. */
  if (entry.monthlyBudgetUSD !== undefined) form.budget = String(entry.monthlyBudgetUSD);
  if (manualPlan && entry.monthlyBudget !== undefined) form.budget = String(entry.monthlyBudget);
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
async function nextAccountId(base: string, name: string): Promise<string> {
  const entries = await api.vault.list();
  return accountEntryId(base, name, entries.flatMap(entry => [entry.id, entry.provider_id]));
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
  const version = flowVersion;
  const form = screen.form;
  if (form.busy) return;
  const values = templateValuesFromForm(formElement);
  const working: TemplateFormState = {
    ...form,
    accountName: values.accountName ?? form.accountName,
    secret: values.secret ?? form.secret,
    apiKeyId: values.apiKeyId ?? form.apiKeyId,
    organizationId: values.organizationId ?? form.organizationId,
    creditBalance: values.creditBalance ?? form.creditBalance,
    renewalAt: values.renewalAt ?? form.renewalAt,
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
    const details = field?.closest('details');
    if (details) details.open = true;
    field?.focus({ preventScroll: true });
    return;
  }
  dispatch({ type: 'SET_TEMPLATE_FORM', form: { ...working, busy: true, error: null } });
  /* An update keeps its exact id; a Mac-only upgrade targets its snapshot id; a new account gets a fresh id. */
  try {
    const id = screen.targetProviderId && !screen.editing
      ? screen.targetProviderId
      : (screen.editing?.id ?? await nextAccountId(parsed.body.provider_id, working.accountName));
    if (version !== flowVersion) return;
    const config = parsed.body.config;
    if (screen.editing) {
      /* A manual plan's allotment is typed into this form, not carried over:
         restoring the old figure would silently undo a cleared field. Every
         other entry keeps its stored budget when its form has no budget input. */
      if (screen.template.kind !== 'manual_credits' && screen.editing.monthlyBudget !== undefined) {
        config.monthlyBudget = screen.editing.monthlyBudget;
      }
      if (screen.editing.currency) config.currency = screen.editing.currency;
      if (!['openai', 'claudeplatform', 'exa', 'gemini'].includes(screen.template.id)) {
        if (screen.editing.monthlyBudgetUSD !== undefined) config.monthlyBudgetUSD = screen.editing.monthlyBudgetUSD;
        if (screen.editing.resetDayOfMonth !== undefined) config.resetDayOfMonth = screen.editing.resetDayOfMonth;
      }
    }
    if (screen.editing?.kind === 'custom_endpoint') {
      config.authHeader = screen.editing.authHeader ?? '';
      config.authPrefix = screen.editing.authPrefix ?? '';
    }
    await api.vault.save(id, { ...parsed.body, provider_id: screen.editing?.provider_id ?? id }, screen.editing ? 'update' : 'create');
    if (version !== flowVersion) return;
  } catch (error) {
    if (version !== flowVersion) return;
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
  if (state.screen.kind === 'settings') await Promise.all([reloadSettings(), loadDashboard({ fresh: true })]);
  else await loadDashboard({ fresh: true });
}

async function deleteEntry(id: string): Promise<void> {
  const version = sessionVersion;
  const entry = state.settings.entries.find((item) => item.id === id);
  const name = entry?.label ?? 'this provider';
  if (!window.confirm(`Remove ${name}?\n\nThis deletes the saved cloud credential and its reading from UsageBox. This cannot be undone.`)) return;
  try {
    await api.vault.remove(id);
    if (version !== sessionVersion) return;
  } catch (error) {
    if (version !== sessionVersion) return;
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
  await Promise.all([reloadSettings(), loadDashboard({ fresh: true })]);
}

/** The vault entry backing a dashboard card, if this provider is cloud-configured. */
function entryForProvider(providerId: string): VaultEntry | undefined {
  return state.settings.entries.find(item => item.provider_id === providerId);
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
 * provider's credential form, pre-filled from its vault entry when one exists,
 * or pre-filled with the Mac-synced account identity and notice otherwise.
 */
async function updateCredentials(providerId: string): Promise<void> {
  const version = flowVersion;
  if (!state.settingsLoaded) await ensureSettingsLoaded();
  if (version !== flowVersion) return;
  if (!state.settingsLoaded && state.settings.entryError) {
    dispatch({ type: 'SET_DASHBOARD_ERROR', message: state.settings.entryError });
    return;
  }
  const entry = entryForProvider(providerId);
  if (entry) {
    startEditEntry(entry.id);
    return;
  }
  const templateId = templateIdForProvider(providerId);
  const snap = state.dashboard?.snapshots.find((item) => item.provider_id === providerId);
  const displayName = providerDisplayName(providerId);
  const existingName = snap ? (accountTag(snap) ?? '') : (accountSlug(providerId) ?? '');
  const macSyncNotice = `${displayName} currently syncs from your Mac. Saving adds a cloud credential for this account.`;
  const route = templateRoute(templateId);
  if (route.view !== 'template-form') {
    pickerQueries['add-account'] = '';
    dispatch({
      type: 'PICK_TEMPLATE',
      id: templateId,
      workerUrl: workerUrl(),
      accountName: existingName,
      targetProviderId: providerId,
      macSyncNotice,
    });
    if (state.screen.kind === 'connect-mac') {
      focusFirstField();
      return;
    }
    if (route.view === 'oauth' && state.screen.kind === 'oauth') {
      void prefetchAuthorize();
      return;
    }
    focusFirstField();
    return;
  }
  const template = templateById(templateId);
  if (!template) return;
  const form = templateFormFor(templateId);
  form.accountName = existingName;
  form.macSyncNotice = macSyncNotice;
  dispatch({ type: 'EDIT_TEMPLATE', template, form, entry: null, targetProviderId: providerId });
  focusFirstField();
}

/**
 * "Remove" on a card: drop its vault entry (clearing orphaned snapshots) or,
 * for a Mac-only card, delete the snapshot AND hide the account in layout
 * so future Mac syncs do not silently bring it back (with 1-click undo).
 */
async function removeProvider(providerId: string): Promise<void> {
  const version = flowVersion;
  if (!state.settingsLoaded) await ensureSettingsLoaded();
  if (version !== flowVersion) return;
  if (!state.settingsLoaded && state.settings.entryError) {
    dispatch({ type: 'SET_DASHBOARD_ERROR', message: state.settings.entryError });
    return;
  }
  const entry = entryForProvider(providerId);
  const snap = state.dashboard?.snapshots.find((item) => item.provider_id === providerId);
  const name = entry?.label ?? providerDisplayName(providerId);
  const confirmMessage = entry
    ? snap?.source === 'mac'
      ? `Remove ${name}?\n\nThis deletes the saved cloud credential and current reading from UsageBox. Future Mac syncs may keep updating unless hidden or stopped on your Mac. This cannot be undone.`
      : `Remove ${name}?\n\nThis deletes the saved cloud credential and its reading from UsageBox. This cannot be undone.`
    : `Remove ${name}?\n\nThis clears the current reading and hides this account on this browser so future Mac syncs do not bring it back. You can restore it anytime in Organize or Settings.`;
  if (!window.confirm(confirmMessage)) return;
  try {
    if (entry) await api.vault.remove(entry.id);
    else await api.snapshots.remove(providerId);
    if (version !== flowVersion) return;
  } catch (error) {
    if (version === flowVersion) dispatch({ type: 'SET_DASHBOARD_ERROR', message: error instanceof ApiError ? error.message : 'Could not remove.' });
    return;
  }
  expandedProviders.delete(providerId);
  if (!entry) {
    const prevLayout = dashboardLayout;
    if (!dashboardLayout.hidden.includes(providerId)) {
      dashboardLayout = { ...dashboardLayout, hidden: [...dashboardLayout.hidden, providerId] };
      writeDashboardLayout(storage, dashboardLayout);
    }
    showUndo(`${name} removed and hidden.`, async () => {
      dashboardLayout = { ...dashboardLayout, hidden: prevLayout.hidden.filter((id) => id !== providerId) };
      writeDashboardLayout(storage, dashboardLayout);
      announce(`${name} restored.`);
      render();
      await loadDashboard({ fresh: true });
    });
    announce(`${name} removed and hidden.`);
  } else {
    announce(`${name} removed.`);
  }
  await Promise.all([reloadSettings(), loadDashboard({ fresh: true })]);
}

/** The card's own label when no vault entry names the provider. */
function providerDisplayName(providerId: string): string {
  const snapshot = state.dashboard?.snapshots.find((item) => item.provider_id === providerId);
  return snapshot?.display_name?.trim() || providerId;
}

async function newCode(): Promise<void> {
  if (state.settings.creatingToken) return;
  const version = sessionVersion;
  dispatch({ type: 'SET_SETTINGS', settings: { ...state.settings, creatingToken: true, tokenError: null } });
  const name = `Mac ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  let created: CreatedDeviceToken;
  try {
    created = await api.tokens.create(name);
    if (version !== sessionVersion) return;
  } catch (error) {
    if (version !== sessionVersion) return;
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
  const pendingMac = { id: created.id, name: created.name, created_at: created.created_at, last_seen_at: null };
  dispatch({
    type: 'SET_SETTINGS',
    settings: { ...state.settings, creatingToken: false, tokens: [...state.settings.tokens, pendingMac] },
  });
  secretOpener = '[data-action="new-code"]';
  dispatch({ type: 'SET_SECRET', secret: { token: created.token, copied: false } });
}

async function revokeToken(id: string): Promise<void> {
  const version = sessionVersion;
  const token = state.settings.tokens.find((item) => item.id === id);
  if (!window.confirm(`Revoke ${token?.name ?? 'this code'}?\n\nAny Mac using this sync code will immediately stop syncing to UsageBox. This cannot be undone.`)) return;
  try {
    await api.tokens.remove(id);
    if (version !== sessionVersion) return;
  } catch (error) {
    if (version !== sessionVersion) return;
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
  const version = flowVersion;
  dispatch({
    type: 'SET_OAUTH',
    signIn: { ...screen.signIn, busy: true, authorizeError: null, error: null },
  });
  try {
    const { authorize_url } = await api.oauth.start(providerId);
    if (version !== flowVersion || state.screen.kind !== 'oauth' || state.screen.template.providerId !== providerId) return;
    dispatch({
      type: 'SET_OAUTH',
      signIn: { ...state.screen.signIn, authorizeUrl: authorize_url, busy: false, started: true, authorizeError: null },
    });
  } catch (error) {
    if (version !== flowVersion) return;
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

/** Step 2: exchange the pasted callback URL or code, then show the live card. */
async function completeOAuth(input: string, accountName: string): Promise<void> {
  if (state.screen.kind !== 'oauth') return;
  const screen = state.screen;
  const version = flowVersion;
  const trimmed = input.trim();
  if (screen.signIn.submitting) return;
  if (!trimmed) {
    const emptyError = screen.template.id === 'claude' ? 'Paste the code or setup token.' : 'Paste the callback URL.';
    dispatch({
      type: 'SET_OAUTH',
      signIn: { ...screen.signIn, error: emptyError },
    });
    document.getElementById('field-oauth-input')?.focus({ preventScroll: true });
    return;
  }
  dispatch({
    type: 'SET_OAUTH',
    signIn: { ...screen.signIn, input: trimmed, submitting: true, error: null },
  });
  try {
    const id = screen.targetProviderId && !screen.editing
      ? screen.targetProviderId
      : (screen.editing?.id ?? await nextAccountId(screen.template.providerId, accountName));
    if (version !== flowVersion) return;
    await api.oauth.complete(screen.template.providerId, trimmed, {
      id, mode: screen.editing ? 'update' : 'create',
      slug: accountSlug(id) ?? undefined, label: accountLabel(screen.template.title, accountName),
    });
    if (version !== flowVersion) return;
  } catch (error) {
    if (version !== flowVersion) return;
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
  if (state.screen.kind === 'settings') await Promise.all([reloadSettings(), loadDashboard({ fresh: true })]);
  else await loadDashboard({ fresh: true });
}

/* ---------- Grok token ---------- */

async function submitGrokToken(input: string, accountName: string): Promise<void> {
  if (state.screen.kind !== 'grok-token') return;
  const screen = state.screen;
  const version = flowVersion;
  const token = input.trim();
  const account = accountName.trim();
  if (screen.form.busy) return;
  if (!token) {
    dispatch({ type: 'SET_GROK_TOKEN', form: { ...screen.form, error: 'Enter a token.' } });
    document.getElementById('field-grok-token')?.focus({ preventScroll: true });
    return;
  }
  dispatch({ type: 'SET_GROK_TOKEN', form: { ...screen.form, accountName: account, token, busy: true, error: null } });
  try {
    const id = screen.targetProviderId && !screen.editing
      ? screen.targetProviderId
      : (screen.editing?.id ?? await nextAccountId(screen.template.providerId, account));
    if (version !== flowVersion) return;
    await api.vault.save(id, {
      provider_id: screen.editing?.provider_id ?? id, label: accountLabel(screen.template.title, account),
      kind: 'api_key', config: { secret: token },
    }, screen.editing ? 'update' : 'create');
    if (version !== flowVersion) return;
  } catch (error) {
    if (version !== flowVersion) return;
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
  if (state.screen.kind === 'settings') await Promise.all([reloadSettings(), loadDashboard({ fresh: true })]);
  else await loadDashboard({ fresh: true });
}

async function generateMacCode(): Promise<void> {
  if (state.screen.kind !== 'connect-mac') return;
  const version = flowVersion;
  const connect = state.screen.connect;
  if (connect.busy || connect.token) return;
  dispatch({ type: 'SET_CONNECT', connect: { ...connect, busy: true, error: null } });
  const name = `Mac ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  try {
    const created = await api.tokens.create(name);
    if (version !== flowVersion) return;
    dispatch({ type: 'SET_CONNECT', connect: { ...connect, busy: false, token: created.token, copied: false } });
    focusAction(null, '[data-action="copy-mac-code"]');
  } catch (error) {
    if (version !== flowVersion) return;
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

async function signOut(): Promise<void> {
  try {
    await api.logout();
  } catch (error) {
    if (!isUnauthorized(error)) {
      dispatch({ type: 'SET_SETTINGS', settings: { ...state.settings, entryError: 'Sign-out failed. Check your connection and try again.' } });
      return;
    }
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

function commitLayout(next: DashboardLayout, message: string, focusSelectorAfter?: string): void {
  dashboardLayout = next;
  const saved = writeDashboardLayout(storage, next);
  const nextTag = next.filterTag ?? null;
  if (state.filterTag !== nextTag) {
    state = reduceState(state, { type: 'SET_FILTER_TAG', tag: nextTag });
  }
  render();
  if (focusSelectorAfter) {
    root.querySelector<HTMLElement>(focusSelectorAfter)?.focus({ preventScroll: true });
  }
  announce(saved ? message : `${message} Browser storage is unavailable.`);
}

function onSelectView(viewId: string): void {
  if (state.screen.kind !== 'dashboard') return;
  viewFormError = null;
  const next = selectView(dashboardLayout, viewId);
  const label = resolveDashboardView(state.dashboard?.snapshots ?? [], next, Date.now(), next.filterTag ?? null).activeViewName;
  commitLayout(next, `Showing ${label}.`, `[data-action="select-view"][data-view-id="${CSS.escape(next.activeViewId ?? viewId)}"]`);
}

function onDeleteView(viewId: string): void {
  if (state.screen.kind !== 'dashboard') return;
  viewFormError = null;
  commitLayout(deleteCustomView(dashboardLayout, viewId), 'Saved view deleted.', '[data-action="toggle-organize"]');
}

function onToggleAutoHide(): void {
  if (state.screen.kind !== 'dashboard') return;
  const next = toggleAutoHideExhausted(dashboardLayout);
  const hiding = next.autoHideExhausted !== false;
  commitLayout(
    next,
    hiding ? 'Hiding exhausted usage until reset.' : 'Showing exhausted accounts.',
    '[data-action="toggle-auto-hide"]',
  );
}

function onToggleOrganize(): void {
  if (state.screen.kind !== 'dashboard') return;
  organizeOpen = !organizeOpen;
  if (!organizeOpen) viewFormError = null;
  render();
  root.querySelector<HTMLElement>('[data-action="toggle-organize"]')?.focus({ preventScroll: true });
  announce(organizeOpen ? 'Organize controls opened.' : 'Organize controls closed.');
}

function onToggleCategoryFilter(category: CategoryId): void {
  if (state.screen.kind !== 'dashboard') return;
  commitLayout(
    toggleCategoryFilter(dashboardLayout, category),
    'Category filter updated.',
    `[data-action="toggle-category-filter"][data-category="${CSS.escape(category)}"]`,
  );
}

function onToggleHideCategory(category: CategoryId): void {
  const previous = dashboardLayout;
  const next = toggleHideCategory(dashboardLayout, category);
  const hiddenNow = (next.hiddenCategories ?? []).includes(category);
  if (state.screen.kind === 'dashboard' && hiddenNow) {
    showUndo('Category hidden.', () => commitLayout(previous, 'Category restored.'));
  }
  commitLayout(
    next,
    'Category visibility updated.',
    state.screen.kind === 'dashboard'
      ? `[data-action="toggle-hide-category"][data-category="${CSS.escape(category)}"]`
      : '#dashboard-layout-title',
  );
}

function onToggleHideBrand(brand: string): void {
  const previous = dashboardLayout;
  const next = toggleHideBrand(dashboardLayout, brand);
  const hiddenNow = (next.hiddenBrands ?? []).length > (previous.hiddenBrands ?? []).length;
  if (state.screen.kind === 'dashboard' && hiddenNow) {
    showUndo('Brand hidden.', () => commitLayout(previous, 'Brand restored.'));
  }
  commitLayout(
    next,
    'Brand visibility updated.',
    state.screen.kind === 'dashboard'
      ? `[data-action="toggle-hide-brand"][data-brand="${CSS.escape(brand)}"]`
      : '#dashboard-layout-title',
  );
}

function onToggleHideModel(model: string): void {
  const previous = dashboardLayout;
  const next = toggleHideModel(dashboardLayout, model);
  const hiddenNow = (next.hiddenModels ?? []).length > (previous.hiddenModels ?? []).length;
  if (state.screen.kind === 'dashboard' && hiddenNow) {
    showUndo('Model hidden.', () => commitLayout(previous, 'Model restored.'));
  }
  commitLayout(
    next,
    'Model visibility updated.',
    state.screen.kind === 'dashboard'
      ? `[data-action="toggle-hide-model"][data-model="${CSS.escape(model)}"]`
      : '#dashboard-layout-title',
  );
}

function onToggleHideAccount(providerId: string): void {
  const previous = dashboardLayout;
  const next = toggleHideAccount(dashboardLayout, providerId);
  const hiddenNow = next.hidden.includes(providerId);
  if (state.screen.kind === 'dashboard' && hiddenNow) {
    const name = providerDisplayName(providerId);
    showUndo(`${name} hidden.`, () => commitLayout(previous, `${name} restored.`));
  }
  commitLayout(
    next,
    'Account visibility updated.',
    state.screen.kind === 'dashboard'
      ? `[data-action="toggle-hide-account"][data-provider="${CSS.escape(providerId)}"]`
      : '#dashboard-layout-title',
  );
}

function onClearHidden(): void {
  clearUndo();
  commitLayout(
    clearAllHidden(dashboardLayout),
    'All hidden items restored.',
    state.screen.kind === 'dashboard' ? '[data-action="toggle-organize"]' : '#dashboard-layout-title',
  );
}

function onUndoHide(): void {
  if (!undoState) return;
  const { restore } = undoState;
  clearUndo();
  void restore();
}

function onSaveCustomView(form: HTMLFormElement): void {
  if (state.screen.kind !== 'dashboard') return;
  const viewName = String(new FormData(form).get('viewName') ?? '');
  const validation = validateCustomViewName(dashboardLayout, viewName);
  if (!validation.ok) {
    viewFormError = validation.message;
    render();
    announce(validation.message);
    root.querySelector<HTMLInputElement>('form[data-form="save-view"] input[name="viewName"]')?.focus({ preventScroll: true });
    return;
  }
  const next = saveCustomView(dashboardLayout, viewName);
  viewFormError = null;
  commitLayout(
    next,
    `Saved view ${next.views?.find(v => v.id === next.activeViewId)?.name ?? ''}.`,
    `[data-action="select-view"][data-view-id="${CSS.escape(next.activeViewId ?? '')}"]`,
  );
}

function onSaveCardMeta(form: HTMLFormElement): void {
  const accountId = form.dataset.accountId;
  if (!accountId) return;
  const data = new FormData(form);
  const next = setAccountMeta(
    dashboardLayout,
    accountId,
    String(data.get('tags') ?? ''),
    String(data.get('note') ?? ''),
  );
  commitLayout(
    next,
    'Tags and note saved.',
    `form[data-form="card-meta"][data-account-id="${CSS.escape(accountId)}"] input[name="note"]`,
  );
}

function stepAccount(groupId: string, direction: -1 | 1, restoreButton = false): void {
  if (state.screen.kind !== 'dashboard') return;
  const now = Date.now();
  const groups = resolveDashboardView(state.dashboard?.snapshots ?? [], dashboardLayout, now, activeTag()).groups;
  const index = groups.findIndex(group => group.id === groupId);
  const group = groups[index];
  if (!group || group.accounts.length < 2) return;
  const position = (activeAccountIndex(group, activeAccounts, dashboardLayout.accounts) + direction + group.accounts.length) % group.accounts.length;
  const account = group.accounts[position];
  activeAccounts.set(groupId, account.provider_id);
  const selector = `.dashboard-provider[data-group-id="${CSS.escape(groupId)}"]`;
  const current = root.querySelector<HTMLElement>(selector);
  if (!current) return;
  const restoreCard = current.contains(document.activeElement);
  current.outerHTML = renderProviderGroup(group, index, openDetails(), showingSavedReadings(), dashboardLayout, activeAccounts, shownEmails(), now).value;
  if (restoreButton) focusAction(`${selector} button[value="${direction}"]`, `${selector} .provider-hit`);
  else if (restoreCard) focusAction(null, `${selector} .provider-hit`);
  announce(`${cardAccountName(account)}, account ${position + 1} of ${group.accounts.length}`);
}

/**
 * Narrow the grid to one saved tag. Pressing the active tag clears it.
 */
function filterTag(tag: string | null): void {
  if (state.screen.kind !== 'dashboard') return;
  /* Pressing the active chip clears it; case and spacing never split a chip. */
  const current = state.filterTag === null ? null : tagKey(state.filterTag);
  const nextTag = tag !== null && current === tagKey(tag) ? null : tag;
  dashboardLayout = setLayoutTagFilter(dashboardLayout, nextTag);
  writeDashboardLayout(storage, dashboardLayout);
  dispatch({ type: 'SET_FILTER_TAG', tag: nextTag });
  render();
  const chips = root.querySelectorAll<HTMLButtonElement>('main#main > .tag-filter .tag-chip');
  const pressed = [...chips].find(chip => chip.getAttribute('aria-pressed') === 'true');
  (nextTag === null && chips.length ? chips[chips.length - 1] : pressed)?.focus({ preventScroll: true });
  announce(nextTag ? `Showing accounts tagged ${nextTag}.` : 'Showing all accounts.');
}

function saveLayout(form: HTMLFormElement, submitter: HTMLElement | null): void {
  if (state.screen.kind !== 'settings') return;
  if (form.dataset.form === 'layout-email') {
    saveAccountEmail(form);
    return;
  }
  const groups = providerGroups(state.dashboard?.snapshots ?? [], dashboardLayout, true);
  const { groupId, accountId } = form.dataset;
  const group = groups.find(item => groupId ? item.id === groupId : item.accounts.some(row => row.provider_id === accountId));
  if (!group) return;
  const operation = form.dataset.form === 'layout-tags'
    ? 'tags'
    : form.dataset.form === 'layout-note'
      ? 'note'
      : submitter instanceof HTMLButtonElement ? submitter.value : '';
  let next = dashboardLayout;
  const ids = group.accounts.map(row => row.provider_id);
  if (operation === 'visibility') {
    const targets = accountId ? [accountId] : ids;
    const show = targets.every(id => dashboardLayout.hidden.includes(id));
    const hidden = new Set(dashboardLayout.hidden);
    for (const id of targets) {
      if (show) hidden.delete(id);
      else hidden.add(id);
    }
    next = { ...dashboardLayout, hidden: [...hidden] };
  } else if (operation === 'tags' && accountId) {
    next = { ...dashboardLayout, tags: { ...dashboardLayout.tags, [accountId]: parseTags(String(new FormData(form).get('tags') ?? '')) } };
  } else if (operation === 'note' && accountId) {
    next = setAccountNote(dashboardLayout, accountId, String(new FormData(form).get('note') ?? ''));
  } else if (operation === 'up' || operation === 'down') {
    const direction = operation === 'up' ? -1 : 1;
    if (accountId) {
      const order = moveItem(ids, accountId, direction);
      if (order === ids) return;
      next = { ...dashboardLayout, accounts: [...dashboardLayout.accounts.filter(id => !ids.includes(id)), ...order] };
    } else if (groupId) {
      const groupIds = groups.map(item => item.id);
      const order = moveItem(groupIds, groupId, direction);
      if (order === groupIds) return;
      next = { ...dashboardLayout, providers: order };
    }
  }
  if (next === dashboardLayout && operation !== 'note') return;
  dashboardLayout = next;
  const saved = writeDashboardLayout(storage, next);
  const attribute = accountId ? 'account-id' : 'group-id';
  const selector = `form[data-form="${CSS.escape(form.dataset.form ?? 'layout')}"][data-${attribute}="${CSS.escape(accountId ?? groupId ?? '')}"]`;
  openLayoutGroups.add(group.id);
  const section = root.querySelector('#dashboard-layout');
  if (section) section.outerHTML = layoutSectionMarkup().value;
  /* Saving tags/notes keeps the caret in the field; every other control lands back on its button. */
  if (operation === 'tags') {
    root.querySelector<HTMLInputElement>(`${selector} input[name="tags"]`)?.focus({ preventScroll: true });
  } else if (operation === 'note') {
    root.querySelector<HTMLInputElement>(`${selector} input[name="note"]`)?.focus({ preventScroll: true });
  } else {
    focusAction(`${selector} button[value="${CSS.escape(operation)}"]:not(:disabled)`, `${selector} button:not(:disabled)`);
  }
  announce(saved ? 'Dashboard layout saved.' : 'Layout updated for this session. Browser storage is unavailable.');
}

/**
 * Save or clear the optional email the user typed for one account. It is
 * stored only in this browser, scoped to the signed-in app user and that
 * account's id, and never inferred: an empty field clears it. Nothing is sent
 * anywhere, so the card is the only place it can appear.
 */
function saveAccountEmail(form: HTMLFormElement): void {
  const accountId = form.dataset.accountId;
  /* No known owner means we cannot tell whose address this would be; refuse. */
  if (!accountId || !identity) {
    announce('Sign in again before saving an account email.');
    return;
  }
  const parsed = parseEmailInput(String(new FormData(form).get('email') ?? ''));
  if (!parsed) {
    announce('Enter a valid email address, or leave it blank to clear it.');
    root.querySelector<HTMLInputElement>(`form[data-form="layout-email"][data-account-id="${CSS.escape(accountId)}"] input[name="email"]`)?.focus({ preventScroll: true });
    return;
  }
  const saved = setAccountEmail(storage, identity, accountId, parsed.email);
  accountEmails = readAccountEmails(storage, identity);
  const group = providerGroups(state.dashboard?.snapshots ?? [], dashboardLayout, true)
    .find(item => item.accounts.some(row => row.provider_id === accountId));
  if (group) openLayoutGroups.add(group.id);
  const section = root.querySelector('#dashboard-layout');
  if (section) section.outerHTML = layoutSectionMarkup().value;
  root.querySelector<HTMLInputElement>(`form[data-form="layout-email"][data-account-id="${CSS.escape(accountId)}"] input[name="email"]`)?.focus({ preventScroll: true });
  if (!saved) announce('Email updated for this session. Browser storage is unavailable.');
  else announce(parsed.email ? 'Account email saved in this browser.' : 'Account email cleared.');
}

/* Account paging gestures. A card that holds several accounts keeps vertical
   scrolling native (touch-action: pan-y), so only a clearly horizontal flick
   pages to the next account. The page buttons remain the keyboard path. */
let swipeStart: { group: string; x: number; y: number } | null = null;
/* Swiping a card must not also trigger the click its touch generates on that
   card face. The suppression is bound to one provider and one browser-timed
   click, so a deliberate next tap on another card or control still works. */
let suppressClick: { group: string; x: number; y: number; until: number } | null = null;
root.addEventListener('touchstart', event => {
  swipeStart = null;
  /* A new touch is a deliberate gesture: drop any leftover swipe guard. */
  suppressClick = null;
  if (event.touches.length !== 1 || !(event.target instanceof Element)) return;
  if (event.target.closest('form, a, input, label, .card-actions, .card-organize')) return;
  /* The card face is itself a button; only its own toggle counts as swipe surface. */
  const button = event.target.closest('button');
  if (button && !button.classList.contains('provider-hit')) return;
  const card = event.target.closest<HTMLElement>('.dashboard-provider[data-grouped]');
  if (!card?.dataset.groupId) return;
  const { clientX: x, clientY: y } = event.touches[0];
  swipeStart = { group: card.dataset.groupId, x, y };
}, { passive: true });

root.addEventListener('touchend', event => {
  const start = swipeStart;
  swipeStart = null;
  if (!start || event.touches.length || event.changedTouches.length !== 1) return;
  const touch = event.changedTouches[0];
  const dx = touch.clientX - start.x;
  const dy = touch.clientY - start.y;
  if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
  /* A completed page flick must not also toggle the card it started on. */
  suppressClick = { group: start.group, x: touch.clientX, y: touch.clientY, until: Date.now() + 600 };
  if (event.cancelable) event.preventDefault();
  stepAccount(start.group, dx < 0 ? 1 : -1);
}, { passive: false });
root.addEventListener('touchcancel', () => { swipeStart = null; });

/** Every click action, bound to this shell's state and API calls. */
const clickHandlers: ClickHandlers = {
  toggleTheme,
  toggleView: () => {
    if (state.screen.kind === 'settings') dispatch({ type: 'CLOSE_FLOW' });
    else openSettings();
  },
  refresh: () => void handleRefresh(),
  reload: async () => {
    if (state.screen.kind !== 'settings') {
      await bootstrap();
      return;
    }
    await reloadSettings();
    if (state.screen.kind === 'settings' && !state.newSecret) {
      if (document.activeElement === document.body) focusAction(null, '[data-action="reload"]');
      if (!state.settings.tokenError) announce('Mac connection checked.');
    }
  },
  toggleDetails: (providerId) => toggleDetails(providerId),
  selectView: (viewId) => onSelectView(viewId),
  deleteView: (viewId) => onDeleteView(viewId),
  toggleAutoHide: () => onToggleAutoHide(),
  toggleOrganize: () => onToggleOrganize(),
  toggleCategoryFilter: (category) => onToggleCategoryFilter(category),
  toggleHideCategory: (category) => onToggleHideCategory(category),
  toggleHideBrand: (brand) => onToggleHideBrand(brand),
  toggleHideModel: (model) => onToggleHideModel(model),
  toggleHideAccount: (providerId) => onToggleHideAccount(providerId),
  clearHidden: () => onClearHidden(),
  undoHide: () => onUndoHide(),
  filterTag: (tag) => filterTag(tag),
  addEntry: openTemplates,
  pickTemplate: (id) => startTemplate(id),
  oauthStart: () => retryAuthorize(),
  copyOauthLink: (url) => void copyWithFeedback('copy-oauth-link', url),
  openMacSync: () => dispatch({ type: 'OPEN_MAC_SYNC', workerUrl: workerUrl() }),
  closeSheet: () => dispatch({ type: 'CLOSE_FLOW' }),
  generateMacCode: () => void generateMacCode(),
  copyMacCode: (token) => void copyWithFeedback('copy-mac-code', token),
  copyEndpoint: (token) => void copyWithFeedback('copy-endpoint', token),
  editEntry: (id) => startEditEntry(id),
  deleteEntry: (id) => void deleteEntry(id),
  updateCredentials: (providerId) => void updateCredentials(providerId),
  removeProvider: (providerId) => void removeProvider(providerId),
  newCode: () => void newCode(),
  revokeToken: (id) => void revokeToken(id),
  copyToken: (token) => void copyWithFeedback('copy-token', token),
  closeSecret: () => dispatch({ type: 'SET_SECRET', secret: null }),
  logout: () => void signOut(),
};

document.addEventListener('click', (event) => {
  if (suppressClick) {
    const guard = suppressClick;
    suppressClick = null;
    /* Only the swipe's own generated click is dropped: same card, pointer
       generated (detail > 0), near the release point, and in time. Anything
       else — another card, a menu, a keyboard click — goes through. */
    const card = event.target instanceof Element ? event.target.closest<HTMLElement>('.dashboard-provider[data-group-id]') : null;
    if (Date.now() < guard.until && event.detail > 0 && card?.dataset.groupId === guard.group &&
        Math.hypot(event.clientX - guard.x, event.clientY - guard.y) <= 40) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }
  if (event.target instanceof Element && event.target.closest('[data-layout-link]')) {
    event.preventDefault();
    layoutFocusPending = true;
    openSettings();
    return;
  }
  handleClick(event.target as HTMLElement | null, clickHandlers);
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !state.newSecret && isSheetScreen(state.screen)) {
    event.preventDefault();
    dispatch({ type: 'CLOSE_FLOW' });
  }
});

document.addEventListener('cancel', event => {
  if (event.target instanceof HTMLDialogElement && event.target.id === 'secret-modal') {
    event.preventDefault();
    dispatch({ type: 'SET_SECRET', secret: null });
  }
}, true);

document.addEventListener('submit', (event) => {
  const formElement = event.target;
  if (!(formElement instanceof HTMLFormElement)) return;
  const kind = formElement.dataset.form;
  if (kind === 'save-view') {
    event.preventDefault();
    onSaveCustomView(formElement);
    return;
  }
  if (kind === 'card-meta') {
    event.preventDefault();
    onSaveCardMeta(formElement);
    return;
  }
  if (kind === 'layout' || kind === 'layout-tags' || kind === 'layout-note' || kind === 'layout-email' || kind === 'account-carousel') {
    event.preventDefault();
    const submitter = (event as SubmitEvent).submitter;
    if (kind === 'account-carousel') {
      if (submitter instanceof HTMLButtonElement && formElement.dataset.groupId) {
        stepAccount(formElement.dataset.groupId, submitter.value === '-1' ? -1 : 1, true);
      }
    } else {
      saveLayout(formElement, submitter);
    }
    return;
  }
  if (kind === 'template') {
    event.preventDefault();
    void submitTemplate(formElement);
    return;
  }
  if (kind === 'oauth') {
    event.preventDefault();
    const data = new FormData(formElement);
    void completeOAuth(String(data.get('input') ?? ''), String(data.get('accountName') ?? ''));
    return;
  }
  if (kind === 'grok') {
    event.preventDefault();
    const data = new FormData(formElement);
    void submitGrokToken(String(data.get('token') ?? ''), String(data.get('accountName') ?? ''));
  }
});

function applyLayoutFilter(rawQuery: string): void {
  const section = root.querySelector<HTMLElement>('#dashboard-layout');
  if (!section) return;
  const normalized = rawQuery.trim().toLowerCase();
  let shown = 0;
  for (const item of section.querySelectorAll<HTMLLIElement>('li[data-layout-group]')) {
    const search = item.dataset.search ?? '';
    const match = !normalized || search.includes(normalized);
    item.hidden = !match;
    if (match) shown++;
    const details = item.querySelector<HTMLDetailsElement>('details[data-layout-details]');
    const groupId = item.dataset.layoutGroup;
    if (details && groupId) {
      details.open = normalized ? match : openLayoutGroups.has(groupId);
    }
  }
  const empty = section.querySelector<HTMLElement>('.layout-filter-empty');
  if (empty) empty.hidden = !normalized || shown > 0;
}

root.addEventListener('toggle', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLDetailsElement)) return;
  const id = target.dataset.layoutDetails;
  if (!id || layoutFilterQuery.trim()) return;
  if (target.open) openLayoutGroups.add(id);
  else openLayoutGroups.delete(id);
}, true);

/* The Add account & Settings layout filters: live narrowing on each keystroke,
   no re-render, no lost focus. `search` fires on the iOS clear button; `input`
   covers typing. */
document.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  const { name, value } = target;
  const screen = state.screen;
  if (target.dataset.filter === 'templates') {
    setTemplateFilter(target);
  } else if (target.dataset.filter === 'layout') {
    layoutFilterQuery = value;
    applyLayoutFilter(value);
  } else if (name === 'viewName' && target.form?.dataset.form === 'save-view' && viewFormError) {
    viewFormError = null;
    target.removeAttribute('aria-invalid');
    target.removeAttribute('aria-describedby');
    document.getElementById('save-view-error')?.remove();
  } else if (screen.kind === 'template-form' && target.form?.dataset.form === 'template') {
    if (['secret','accountName','apiKeyId','creditBalance','renewalAt','budget','resetDay','url','path','limitPath','resetAtPath'].includes(name)) {
      state = { ...state, screen: { ...screen, form: { ...screen.form, [name]: value } } };
    }
  } else if (screen.kind === 'oauth' && (name === 'input' || name === 'accountName')) {
    state = { ...state, screen: { ...screen, signIn: { ...screen.signIn, [name]: value } } };
  } else if (screen.kind === 'grok-token' && (name === 'token' || name === 'accountName')) {
    state = { ...state, screen: { ...screen, form: { ...screen.form, [name]: value } } };
  }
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
