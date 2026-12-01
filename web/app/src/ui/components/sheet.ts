import { html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import type { ProviderKey } from '../../lib/providers';

export interface SheetChrome {
  title: string;
  /** Provider mark shown beside the centered title; omit for the neutral Add sheet. */
  badge?: Html | null;
  /** Brand key for the badge plate (the Anthropic mark ships its own dark plate). */
  brand?: ProviderKey | null;
  labelledBy?: string;
}

/**
 * The iOS-style bottom sheet frame: Cancel on the left, centered title, and a
 * body that scrolls with the thumb. The dimmed backdrop is a dismiss target.
 */
export function renderSheetFrame(chrome: SheetChrome, body: Html): Html {
  const id = chrome.labelledBy ?? 'sheet-title';
  return html`
    <div class="sheet-layer" data-sheet>
      <div class="sheet-backdrop" data-action="close-sheet" aria-hidden="true"></div>
      <section class="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="${id}">
        <div class="sheet-grabber" aria-hidden="true"></div>
        <header class="sheet-bar">
          <button type="button" class="sheet-cancel" data-action="close-sheet">Cancel</button>
          <span class="sheet-bar-title">
            ${chrome.badge ? html`<span class="provider-badge sheet-bar-badge" data-brand="${chrome.brand ?? ''}" aria-hidden="true">${chrome.badge}</span>` : null}
            <h2 class="sheet-title" id="${id}">${chrome.title}</h2>
          </span>
          <span class="sheet-bar-spacer" aria-hidden="true"></span>
        </header>
        <div class="sheet-body" id="main">${body}</div>
      </section>
    </div>
  `;
}

export interface SheetRow {
  action: string;
  title: string;
  hint: string;
  /**
   * Extra attributes as trusted markup (build them with `html`, not a plain
   * string: a plain string is escaped a second time and `data-id` would reach
   * the DOM as `"codex"` with quotes, so every row tap would no-op).
   */
  attributes?: Html;
  badge: Html;
  brand?: ProviderKey;
  accent: string;
}

/** A plain list row: badge, name, short action, chevron. */
export function renderSheetRow(row: SheetRow): Html {
  return html`
    <button
      type="button"
      class="sheet-row"
      data-action="${row.action}"
      ${row.attributes ?? null}
      style="--accent:${row.accent}"
    >
      <span class="provider-badge" data-brand="${row.brand ?? ''}" aria-hidden="true">${row.badge}</span>
      <span class="sheet-row-title">${row.title}</span>
      <span class="sheet-row-hint">${row.hint}</span>
      <span class="sheet-row-chevron" aria-hidden="true">${icons.chevronRight()}</span>
    </button>
  `;
}

/** A quiet secondary action at the bottom of a sheet. */
export function renderSheetLink(action: string, label: string): Html {
  return html`<button type="button" class="sheet-link" data-action="${action}">${label}</button>`;
}
