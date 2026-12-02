import { html, type Html } from '../../lib/html';
import { icons, logo } from '../../lib/icons';
import type { Theme } from '../../lib/types';

export type TopbarView = 'dashboard' | 'templates' | 'settings';

export interface TopbarState {
  theme: Theme;
  view: TopbarView;
  refreshing?: boolean;
}

export function renderTopbar(state: TopbarState): Html {
  const nextTheme = state.theme === 'dark' ? 'light' : 'dark';
  const refreshing = state.refreshing === true;
  return html`
    <header class="topbar">
      <span class="brand">${logo(28)}<span class="brand-name">UsageBox</span></span>
      <div class="topbar-actions">
        <button
          type="button"
          class="icon-btn"
          data-action="add-entry"
          aria-label="Add provider"
          title="Add provider"
        >
          ${icons.plus()}
        </button>
        <button
          type="button"
          class="icon-btn refresh-button"
          data-phase="${refreshing ? 'checking' : 'idle'}"
          data-action="refresh"
          aria-label="${refreshing ? 'Checking accounts' : 'Refresh'}"
          title="${refreshing ? 'Checking accounts' : 'Refresh'}"
          aria-disabled="${refreshing}"
          aria-busy="${refreshing}"
        >
          <span class="refresh-idle">${icons.refresh()}</span>
          <span class="refresh-checking">${logo(22)}</span>
          <span class="refresh-done">${icons.check()}</span>
        </button>
        <button
          type="button"
          class="icon-btn"
          data-action="toggle-theme"
          aria-label="Switch to ${nextTheme} theme"
          title="Switch to ${nextTheme} theme"
          aria-pressed="${state.theme === 'dark' ? 'true' : 'false'}"
        >
          ${state.theme === 'dark' ? icons.sun() : icons.moon()}
        </button>
        <button
          type="button"
          class="icon-btn"
          data-action="toggle-view"
          aria-label="${state.view === 'settings' ? 'Close menu' : 'Open menu'}"
          title="${state.view === 'settings' ? 'Close menu' : 'Open menu'}"
          aria-pressed="${state.view === 'settings' ? 'true' : 'false'}"
        >
          ${state.view === 'settings' ? icons.close() : icons.settings()}
        </button>
      </div>
    </header>
  `;
}
