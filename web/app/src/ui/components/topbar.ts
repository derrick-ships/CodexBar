import { html, type Html } from '../../lib/html';
import { icons, logo } from '../../lib/icons';
import type { Theme } from '../../lib/types';

export interface TopbarState {
  theme: Theme;
  view: 'dashboard' | 'settings';
}

export function renderTopbar(state: TopbarState): Html {
  const nextTheme = state.theme === 'dark' ? 'light' : 'dark';
  return html`
    <header class="topbar">
      <span class="brand">${logo(26)}CodexBar</span>
      <div class="topbar-actions">
        <button
          type="button"
          class="icon-btn"
          data-action="toggle-theme"
          aria-label="Switch to ${nextTheme} theme"
          aria-pressed="${state.theme === 'dark' ? 'true' : 'false'}"
          title="Switch to ${nextTheme} theme"
        >
          ${state.theme === 'dark' ? icons.sun() : icons.moon()}
        </button>
        <button
          type="button"
          class="icon-btn"
          data-action="toggle-view"
          aria-label="${state.view === 'settings' ? 'Close settings' : 'Open settings'}"
          aria-pressed="${state.view === 'settings' ? 'true' : 'false'}"
          title="${state.view === 'settings' ? 'Close settings' : 'Open settings'}"
        >
          ${state.view === 'settings' ? icons.close() : icons.settings()}
        </button>
      </div>
    </header>
  `;
}
