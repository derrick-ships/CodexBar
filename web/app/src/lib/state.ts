import {
  connectMacFor,
  grokTokenFor,
  oauthFor,
  templateById,
  templateFormFor,
  type ConnectMacState,
  type GrokTokenState,
  type OAuthState,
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
  targetProviderId?: string;
}

export interface ConnectMacScreen {
  kind: 'connect-mac';
  template: ProviderTemplate;
  providerId?: string;
  connect: ConnectMacState;
}

/** Direct mobile OAuth sign-in for plan providers; no Mac involved. */
export interface OAuthScreen {
  kind: 'oauth';
  template: ProviderTemplate;
  signIn: OAuthState;
  editing?: VaultEntry;
  targetProviderId?: string;
}

/** Single-field token entry for Grok Plan. */
export interface GrokTokenScreen {
  kind: 'grok-token';
  template: ProviderTemplate;
  form: GrokTokenState;
  editing?: VaultEntry;
  targetProviderId?: string;
}

export type AppScreen =
  | { kind: 'loading' }
  | { kind: 'gate'; error: string | null }
  | { kind: 'dashboard' }
  | { kind: 'templates' }
  | TemplateFormScreen
  | ConnectMacScreen
  | OAuthScreen
  | GrokTokenScreen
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
  /** Where cancelling an Add/Edit sheet should return ("dashboard" or "settings"). */
  returnScreen: 'dashboard' | 'settings';
  theme: Theme;
  dashboard: DashboardResponse | null;
  dashboardError: string | null;
  dashboardConfirmed: boolean;
  refreshing: boolean;
  settings: SettingsCache;
  /** True once vault entries and device tokens have been fetched for this session. */
  settingsLoaded: boolean;
  offline: boolean;
  newSecret: NewSecret | null;
  /** The tag the dashboard is narrowed to, or null for "All". */
  filterTag: string | null;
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
  | {
      type: 'PICK_TEMPLATE';
      id: TemplateId;
      workerUrl: string;
      editing?: VaultEntry;
      accountName?: string;
      targetProviderId?: string;
      macSyncNotice?: string | null;
    }
  | {
      type: 'EDIT_TEMPLATE';
      template: ProviderTemplate;
      form: TemplateFormState;
      entry: VaultEntry | null;
      targetProviderId?: string;
    }
  | { type: 'OPEN_SETTINGS' }
  | { type: 'CLOSE_FLOW' }
  | { type: 'SET_TEMPLATE_FORM'; form: TemplateFormState }
  | { type: 'SET_CONNECT'; connect: ConnectMacState }
  | { type: 'SET_OAUTH'; signIn: OAuthState }
  | { type: 'SET_GROK_TOKEN'; form: GrokTokenState }
  | { type: 'OPEN_MAC_SYNC'; workerUrl: string }
  | { type: 'SET_SETTINGS'; settings: SettingsCache; loaded?: boolean }
  | { type: 'SET_DASHBOARD_ERROR'; message: string | null }
  | { type: 'SET_SECRET'; secret: NewSecret | null }
  | { type: 'TOGGLE_THEME' }
  | { type: 'SET_FILTER_TAG'; tag: string | null }
  | { type: 'SET_OFFLINE'; offline: boolean }
  | { type: 'UNAUTH_401' }
  | { type: 'SIGN_OUT' };

export function initialAppState(theme: Theme, offline: boolean): AppState {
  return {
    screen: { kind: 'loading' },
    returnScreen: 'dashboard',
    theme,
    dashboard: null,
    dashboardError: null,
    dashboardConfirmed: false,
    refreshing: false,
    settings: emptySettings(),
    settingsLoaded: false,
    offline,
    newSecret: null,
    filterTag: null,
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
    returnScreen: 'dashboard',
    dashboard: null,
    dashboardError: null,
    dashboardConfirmed: false,
    refreshing: false,
    settings: emptySettings(),
    settingsLoaded: false,
    newSecret: null,
    filterTag: null,
  };
}

/** Build the form screen for a template, optionally pre-filled from a vault entry. */
export function formScreen(
  template: ProviderTemplate,
  form: TemplateFormState,
  entry: VaultEntry | null = null,
  targetProviderId?: string,
): TemplateFormScreen {
  return {
    kind: 'template-form',
    template,
    form,
    editing: entry,
    ...(targetProviderId ? { targetProviderId } : {}),
  };
}

/** Build the Connect Mac screen for a plan template. */
export function connectScreen(
  template: ProviderTemplate,
  connect: ConnectMacState,
  providerId?: string,
): ConnectMacScreen {
  return { kind: 'connect-mac', template, connect, ...(providerId ? { providerId } : {}) };
}

/** Determine where closing an overlay sheet should return. */
function flowReturnScreen(state: AppState): 'dashboard' | 'settings' {
  if (state.screen.kind === 'settings') return 'settings';
  if (
    state.screen.kind === 'templates' ||
    state.screen.kind === 'template-form' ||
    state.screen.kind === 'connect-mac' ||
    state.screen.kind === 'oauth' ||
    state.screen.kind === 'grok-token'
  ) {
    return state.returnScreen;
  }
  return 'dashboard';
}

/** Build the direct mobile OAuth screen for a plan provider. */
export function oauthScreen(template: ProviderTemplate): OAuthScreen {
  return { kind: 'oauth', template, signIn: oauthFor(template.id) };
}

/** Build the token-entry screen for Grok Plan. */
export function grokTokenScreen(template: ProviderTemplate): GrokTokenScreen {
  return { kind: 'grok-token', template, form: grokTokenFor(template.id) };
}

/** The pure transition function. No DOM, no storage, no timers. */
export function reduceState(state: AppState, event: AppEvent): AppState {
  switch (event.type) {
    case 'BOOT':
      return {
        ...state,
        theme: event.theme,
        dashboard: event.cached,
        dashboardConfirmed: false,
        screen: event.cached ? { kind: 'dashboard' } : { kind: 'loading' },
      };

    case 'LOADED':
      if (state.screen.kind === 'gate') return state;
      return {
        ...state,
        dashboard: event.dashboard,
        dashboardConfirmed: !state.offline,
        dashboardError: null,
        screen: state.screen.kind === 'loading' || state.screen.kind === 'error' ? { kind: 'dashboard' } : state.screen,
      };

    case 'LOAD_FAILED':
      return {
        ...state,
        dashboardError: event.message,
        dashboardConfirmed: false,
        screen: state.dashboard ? state.screen : { kind: 'error', message: event.message },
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
      return { ...state, returnScreen: flowReturnScreen(state), screen: { kind: 'templates' } };

    case 'PICK_TEMPLATE': {
      const template = templateById(event.id);
      if (!template) return state;
      const returnScreen = flowReturnScreen(state);
      const accountName = event.editing?.label.split(' · ').slice(1).join(' · ') ?? event.accountName ?? '';
      const macSyncNotice = event.macSyncNotice ?? null;
      /* Mac-only plans (Antigravity) skip straight to a sync code. */
      if (template.id === 'antigravity') {
        return {
          ...state,
          returnScreen,
          screen: connectScreen(template, connectMacFor(template.id, event.workerUrl), event.targetProviderId),
        };
      }
      /* Only a Mac-plan row signs in. Plan-grouped rows that save a key or a
         typed balance (Gemini, Raycast, Higgsfield Plan) take their own form;
         routing on the group alone would send them down the OAuth path. */
      if (template.kind === 'mac_plan' && template.group === 'plan') {
        /* Plan taps go straight to mobile sign-in: the Mac is never required. */
        if (template.id === 'grok') {
          const screen = grokTokenScreen(template);
          return {
            ...state,
            returnScreen,
            screen: {
              ...screen,
              editing: event.editing,
              ...(event.targetProviderId ? { targetProviderId: event.targetProviderId } : {}),
              form: { ...screen.form, accountName, ...(macSyncNotice ? { macSyncNotice } : {}) },
            },
          };
        }
        const screen = oauthScreen(template);
        return {
          ...state,
          returnScreen,
          screen: {
            ...screen,
            editing: event.editing,
            ...(event.targetProviderId ? { targetProviderId: event.targetProviderId } : {}),
            signIn: { ...screen.signIn, accountName, ...(macSyncNotice ? { macSyncNotice } : {}) },
          },
        };
      }
      const form = templateFormFor(event.id);
      return {
        ...state,
        returnScreen,
        screen: formScreen(
          template,
          { ...form, ...(accountName ? { accountName } : {}), ...(macSyncNotice ? { macSyncNotice } : {}) },
          null,
          event.targetProviderId,
        ),
      };
    }

    case 'EDIT_TEMPLATE':
      return {
        ...state,
        returnScreen: flowReturnScreen(state),
        screen: formScreen(event.template, event.form, event.entry, event.targetProviderId),
      };

    case 'SET_TEMPLATE_FORM':
      if (state.screen.kind !== 'template-form') return state;
      return { ...state, screen: { ...state.screen, form: event.form } };

    case 'SET_CONNECT':
      if (state.screen.kind !== 'connect-mac') return state;
      return { ...state, screen: { ...state.screen, connect: event.connect } };

    case 'SET_OAUTH':
      if (state.screen.kind !== 'oauth') return state;
      return { ...state, screen: { ...state.screen, signIn: event.signIn } };

    case 'SET_GROK_TOKEN':
      if (state.screen.kind !== 'grok-token') return state;
      return { ...state, screen: { ...state.screen, form: event.form } };

    case 'OPEN_MAC_SYNC': {
      /* Open Design's cookie form and Gemini's key form carry the same Mac
         fallback a plan sheet has; other API forms ignore the unrendered link. */
      const template =
        state.screen.kind === 'oauth' || state.screen.kind === 'grok-token' || state.screen.kind === 'connect-mac'
          ? state.screen.template
          : state.screen.kind === 'template-form' &&
              (state.screen.template.id === 'opendesign' || state.screen.template.id === 'gemini')
            ? state.screen.template
            : null;
      if (!template) return state;
      return { ...state, screen: connectScreen(template, connectMacFor(template.id, event.workerUrl)) };
    }

    case 'OPEN_SETTINGS':
      return { ...state, returnScreen: 'dashboard', screen: { kind: 'settings' } };

    case 'CLOSE_FLOW':
      if (state.screen.kind === 'settings') {
        return { ...state, returnScreen: 'dashboard', screen: { kind: 'dashboard' } };
      }
      return { ...state, returnScreen: 'dashboard', screen: { kind: state.returnScreen } };

    case 'SET_SETTINGS':
      return { ...state, settings: event.settings, settingsLoaded: event.loaded ?? state.settingsLoaded };

    case 'SET_DASHBOARD_ERROR':
      return { ...state, dashboardError: event.message };

    case 'SET_SECRET':
      return { ...state, newSecret: event.secret };

    case 'TOGGLE_THEME':
      return { ...state, theme: state.theme === 'dark' ? 'light' : 'dark' };

    case 'SET_FILTER_TAG':
      return { ...state, filterTag: event.tag };

    case 'SET_OFFLINE':
      return { ...state, offline: event.offline, dashboardConfirmed: state.dashboardConfirmed && !event.offline };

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
    screen.kind === 'oauth' ||
    screen.kind === 'grok-token' ||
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
