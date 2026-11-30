import {
  connectMacFor,
  templateById,
  templateFormFor,
  type ConnectMacState,
  type ProviderTemplate,
  type TemplateFormState,
  type TemplateId,
} from '../ui/components/templates';
import type { DashboardResponse, Theme, VaultEntry } from './types';

/**
 * SM-A: the app shell as one explicit discriminated union.
 *
 * The old shape was `phase x view x nullable template/connect`, which let the
 * renderer fall through to the dashboard whenever a sheet's payload was null.
 * Here every screen renders from data it must own, so an unreachable screen is
 * unrepresentable rather than merely unlikely.
 */
export interface TemplateFormScreen {
  kind: 'template-form';
  /** The template is part of the screen, never a nullable sibling. */
  template: ProviderTemplate;
  form: TemplateFormState;
  editing: VaultEntry | null;
}

export interface ConnectMacScreen {
  kind: 'connect-mac';
  template: ProviderTemplate;
  providerId?: string;
  connect: ConnectMacState;
}

export type AppScreen =
  | { kind: 'gate'; error: string | null }
  | { kind: 'dashboard' }
  | { kind: 'templates' }
  | TemplateFormScreen
  | ConnectMacScreen
  | { kind: 'settings' }
  | { kind: 'error'; message: string };

export interface AppToken {
  id: string;
  name: string;
  last_seen_at: string | null;
  created_at: string;
}

/** Vault and device-token data shown in settings, flat so any event can replace it wholesale. */
export interface SettingsCache {
  entries: VaultEntry[];
  tokens: AppToken[];
  loadingEntries: boolean;
  loadingTokens: boolean;
  creatingToken: boolean;
  tokenError: string | null;
  entryError: string | null;
}

export interface NewSecret {
  token: string;
  copied: boolean;
}

export interface AppState {
  screen: AppScreen;
  theme: Theme;
  dashboard: DashboardResponse | null;
  dashboardError: string | null;
  refreshing: boolean;
  settings: SettingsCache;
  /** True once vault entries and device tokens have been fetched for this session. */
  settingsLoaded: boolean;
  offline: boolean;
  newSecret: NewSecret | null;
}

export type AppEvent =
  | { type: 'BOOT'; cached: DashboardResponse | null; theme: Theme }
  | { type: 'LOADED'; dashboard: DashboardResponse }
  | { type: 'LOAD_FAILED'; message: string }
  | { type: 'APP_ERROR'; message: string }
  | { type: 'REFRESH_STARTED' }
  | { type: 'REFRESH_FINISHED' }
  | { type: 'REFRESH_FAILED'; message: string }
  | { type: 'OPEN_TEMPLATES' }
  | { type: 'PICK_TEMPLATE'; id: TemplateId; workerUrl: string }
  | { type: 'EDIT_TEMPLATE'; template: ProviderTemplate; form: TemplateFormState; entry: VaultEntry | null }
  | { type: 'OPEN_SETTINGS' }
  | { type: 'CLOSE_FLOW' }
  | { type: 'SET_TEMPLATE_FORM'; form: TemplateFormState }
  | { type: 'SET_CONNECT'; connect: ConnectMacState }
  | { type: 'SET_SETTINGS'; settings: SettingsCache; loaded?: boolean }
  | { type: 'SET_DASHBOARD_ERROR'; message: string | null }
  | { type: 'SET_SECRET'; secret: NewSecret | null }
  | { type: 'TOGGLE_THEME' }
  | { type: 'SET_OFFLINE'; offline: boolean }
  | { type: 'UNAUTH_401' }
  | { type: 'SIGN_OUT' };

export function initialAppState(theme: Theme, offline: boolean): AppState {
  return {
    screen: { kind: 'gate', error: null },
    theme,
    dashboard: null,
    dashboardError: null,
    refreshing: false,
    settings: emptySettings(),
    settingsLoaded: false,
    offline,
    newSecret: null,
  };
}

export function emptySettings(): SettingsCache {
  return {
    entries: [],
    tokens: [],
    loadingEntries: false,
    loadingTokens: false,
    creatingToken: false,
    tokenError: null,
    entryError: null,
  };
}

/** The signed-out reset: no screen, data, or cached list from the old session survives. */
function signedOut(state: AppState): AppState {
  return {
    ...state,
    screen: { kind: 'gate', error: null },
    dashboard: null,
    dashboardError: null,
    refreshing: false,
    settings: emptySettings(),
    settingsLoaded: false,
    newSecret: null,
  };
}

/** Build the form screen for a template, optionally pre-filled from a vault entry. */
export function formScreen(
  template: ProviderTemplate,
  form: TemplateFormState,
  entry: VaultEntry | null = null,
): TemplateFormScreen {
  return { kind: 'template-form', template, form, editing: entry };
}

/** Build the Connect Mac screen for a plan template. */
export function connectScreen(template: ProviderTemplate, connect: ConnectMacState): ConnectMacScreen {
  return { kind: 'connect-mac', template, connect };
}

/** The pure transition function. No DOM, no storage, no timers. */
export function reduceState(state: AppState, event: AppEvent): AppState {
  switch (event.type) {
    case 'BOOT':
      return {
        ...state,
        theme: event.theme,
        dashboard: event.cached,
        screen: event.cached ? { kind: 'dashboard' } : { kind: 'gate', error: null },
      };

    case 'LOADED':
      return {
        ...state,
        dashboard: event.dashboard,
        dashboardError: null,
        screen: { kind: 'dashboard' },
      };

    case 'LOAD_FAILED':
      return {
        ...state,
        dashboardError: event.message,
        screen: state.dashboard ? { kind: 'dashboard' } : { kind: 'error', message: event.message },
      };

    case 'APP_ERROR':
      return { ...state, dashboardError: event.message, screen: { kind: 'error', message: event.message } };

    case 'REFRESH_STARTED':
      return { ...state, refreshing: true };

    case 'REFRESH_FINISHED':
      return { ...state, refreshing: false };

    case 'REFRESH_FAILED':
      return { ...state, refreshing: false, dashboardError: event.message };

    case 'OPEN_TEMPLATES':
      /* The + button always lands on the full grid, with or without providers. */
      return { ...state, screen: { kind: 'templates' } };

    case 'PICK_TEMPLATE': {
      const template = templateById(event.id);
      if (!template) return state;
      if (template.group === 'plan') {
        return { ...state, screen: connectScreen(template, connectMacFor(event.id, event.workerUrl)) };
      }
      return { ...state, screen: formScreen(template, templateFormFor(event.id)) };
    }

    case 'EDIT_TEMPLATE':
      return { ...state, screen: formScreen(event.template, event.form, event.entry) };

    case 'SET_TEMPLATE_FORM':
      if (state.screen.kind !== 'template-form') return state;
      return { ...state, screen: { ...state.screen, form: event.form } };

    case 'SET_CONNECT':
      if (state.screen.kind !== 'connect-mac') return state;
      return { ...state, screen: { ...state.screen, connect: event.connect } };

    case 'OPEN_SETTINGS':
      return { ...state, screen: { kind: 'settings' } };

    case 'CLOSE_FLOW':
      return { ...state, screen: { kind: 'dashboard' } };

    case 'SET_SETTINGS':
      return { ...state, settings: event.settings, settingsLoaded: event.loaded ?? state.settingsLoaded };

    case 'SET_DASHBOARD_ERROR':
      return { ...state, dashboardError: event.message };

    case 'SET_SECRET':
      return { ...state, newSecret: event.secret };

    case 'TOGGLE_THEME':
      return { ...state, theme: state.theme === 'dark' ? 'light' : 'dark' };

    case 'SET_OFFLINE':
      return { ...state, offline: event.offline };

    case 'UNAUTH_401':
    case 'SIGN_OUT':
      return signedOut(state);

    default:
      return state;
  }
}

/** Screens that paint the provider shell (topbar plus body). */
export function isSignedInScreen(screen: AppScreen): boolean {
  return (
    screen.kind === 'dashboard' ||
    screen.kind === 'templates' ||
    screen.kind === 'template-form' ||
    screen.kind === 'connect-mac' ||
    screen.kind === 'settings'
  );
}

/** Settings-pane data: the cached lists plus the loading flags the renderer reads. */
export function settingsForRender(state: AppState): {
  entries: VaultEntry[];
  tokens: AppToken[];
  loadingEntries: boolean;
  loadingTokens: boolean;
  creatingToken: boolean;
  tokenError: string | null;
  entryError: string | null;
  login: string | null;
} {
  return { ...state.settings, login: null };
}
