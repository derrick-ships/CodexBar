import type { DashboardLayout } from '../../lib/dashboard-layout';
import {
  tagKey,
  usedTags,
  type ResolvedDashboardView,
} from '../../lib/dashboard-views';
import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { accountSlug, brandFor, providerDisplayName } from '../../lib/providers';
import type { Snapshot } from '../../lib/types';

function hiddenAccountLabel(row: Snapshot): string {
  const parts = providerDisplayName(row.provider_id, row.display_name).split(/ (?:·|—) (.*)/s, 2);
  const base = parts[0]?.trim() || brandFor(row.provider_id).name;
  const tag = parts[1]?.trim() || accountSlug(row.provider_id);
  return tag ? `${base} ${tag}` : base;
}

export function renderTagFilter(layout: DashboardLayout, selected: string | null): Html {
  const tags = usedTags(layout);
  if (!tags.length) return html``;
  /* A group of two-state chips: selecting one shades it and pressing the
     selected chip returns to All, so only one tag is ever active. Pressed
     state folds case, so a chip and its filter never disagree over casing. */
  const active = selected === null ? null : tagKey(selected);
  return html`<div class="tag-filter" role="group" aria-label="Filter accounts by tag">
    ${tags.map((tag) => html`<button type="button" class="tag-chip" data-action="filter-tag" data-tag="${tag}"
      aria-pressed="${active !== null && tagKey(tag) === active ? 'true' : 'false'}">${tag}</button>`)}
    ${selected ? html`<button type="button" class="tag-chip tag-chip-all" data-action="filter-tag" data-tag=""
      aria-pressed="false">All</button>` : null}
  </div>`;
}

export function renderOrganizePanel(
  view: ResolvedDashboardView,
  layout: DashboardLayout,
  viewError: string | null = null,
): Html {
  const customViews = layout.views ?? [];
  const hasManualHides = view.manualHiddenCount > 0 || view.manualHidden.length > 0;
  return html`
    <div id="organize-panel" class="card organize-panel">
      ${view.availableCategories.length ? html`
        <div class="organize-section">
          <h3 class="organize-title">Filter by category</h3>
          <div class="organize-chips" role="group" aria-label="Filter by category">
            ${view.availableCategories.map((cat) => html`
              <button
                type="button"
                class="organize-chip"
                data-action="toggle-category-filter"
                data-category="${cat.id}"
                aria-pressed="${cat.filtered ? 'true' : 'false'}"
              >${cat.label} (${cat.count})</button>
            `)}
          </div>
        </div>
      ` : null}

      <div class="organize-section">
        <h3 class="organize-title">Saved views</h3>
        <form data-form="save-view" class="organize-view-form" novalidate>
          <label class="organize-view-field">
            <span class="sr-only">Save current filters as view</span>
            <input
              class="input"
              type="text"
              name="viewName"
              maxlength="40"
              autocomplete="off"
              placeholder="Save current filters as view"
              ${attr(viewError && 'aria-invalid="true" aria-describedby="save-view-error"')}
            >
          </label>
          <button class="btn btn-secondary btn-sm">Save view</button>
        </form>
        ${viewError ? html`<p class="form-error" id="save-view-error" role="alert">${icons.warning()}${viewError}</p>` : null}
        ${customViews.length ? html`
          <div class="organize-chips" role="group" aria-label="Delete saved views">
            ${customViews.map((item) => html`
              <button
                type="button"
                class="organize-chip organize-chip-danger"
                data-action="delete-view"
                data-view-id="${item.id}"
                aria-label="Delete view ${item.name}"
              >Delete ${item.name}</button>
            `)}
          </div>
        ` : null}
      </div>

      ${view.availableModels.length ? html`
        <div class="organize-section">
          <h3 class="organize-title">Hide or show models</h3>
          <div class="organize-chips" role="group" aria-label="Hide or show models">
            ${view.availableModels.map((model) => html`
              <button
                type="button"
                class="organize-chip"
                data-action="toggle-hide-model"
                data-model="${model.key}"
                aria-pressed="${model.hidden ? 'true' : 'false'}"
                aria-label="${model.hidden ? 'Show' : 'Hide'} model ${model.label}"
              >${model.label}${model.hidden ? ' · Hidden' : ''}</button>
            `)}
          </div>
        </div>
      ` : null}

      ${view.availableBrands.length ? html`
        <div class="organize-section">
          <h3 class="organize-title">Hide or show brands</h3>
          <div class="organize-chips" role="group" aria-label="Hide or show brands">
            ${view.availableBrands.map((brand) => html`
              <button
                type="button"
                class="organize-chip"
                data-action="toggle-hide-brand"
                data-brand="${brand.id}"
                aria-pressed="${brand.hidden ? 'true' : 'false'}"
                aria-label="${brand.hidden ? 'Show' : 'Hide'} brand ${brand.name}"
              >${brand.name}${brand.hidden ? ' · Hidden' : ''}</button>
            `)}
          </div>
        </div>
      ` : null}

      ${view.availableCategories.length ? html`
        <div class="organize-section">
          <h3 class="organize-title">Hide or show categories</h3>
          <div class="organize-chips" role="group" aria-label="Hide or show categories">
            ${view.availableCategories.map((cat) => html`
              <button
                type="button"
                class="organize-chip"
                data-action="toggle-hide-category"
                data-category="${cat.id}"
                aria-pressed="${cat.hidden ? 'true' : 'false'}"
                aria-label="${cat.hidden ? 'Show' : 'Hide'} category ${cat.label}"
              >${cat.label}${cat.hidden ? ' · Hidden' : ''}</button>
            `)}
          </div>
        </div>
      ` : null}

      ${hasManualHides ? html`
        <div class="organize-section">
          <h3 class="organize-title">Hidden accounts</h3>
          <div class="organize-chips" role="group" aria-label="Show hidden accounts">
            ${layout.hidden.map((accountId) => {
              const row = view.manualHidden.find((item) => item.provider_id === accountId);
              const label = row ? hiddenAccountLabel(row) : accountId;
              return html`
                <button
                  type="button"
                  class="organize-chip"
                  data-action="toggle-hide-account"
                  data-provider="${accountId}"
                  aria-label="Show ${label}"
                >Show ${label}</button>
              `;
            })}
            <button type="button" class="btn btn-secondary btn-sm" data-action="clear-hidden">Show all hidden</button>
          </div>
        </div>
      ` : null}
    </div>
  `;
}

export function renderViewBar(
  view: ResolvedDashboardView,
  layout: DashboardLayout,
  organizeOpen = false,
  viewError: string | null = null,
): Html {
  const hiddenExhaustedTotal = view.exhaustedHidden.length + view.exhaustedPoolsHiddenCount;
  const autoHideLabel =
    view.autoHideExhausted && hiddenExhaustedTotal > 0 ? `Hide exhausted (${hiddenExhaustedTotal})` : 'Hide exhausted';
  const organizeLabel = view.manualHiddenCount > 0 ? `Organize (${view.manualHiddenCount} hidden)` : 'Organize';

  return html`
    <section class="view-bar" aria-label="Views and filters">
      <div class="view-bar-row">
        <div class="view-chips" role="group" aria-label="Views">
          ${view.allViewChips.map((chip) => html`
            <button
              type="button"
              class="view-chip"
              data-action="select-view"
              data-view-id="${chip.id}"
              aria-pressed="${chip.id === view.activeViewId ? 'true' : 'false'}"
            >${chip.name}</button>
          `)}
        </div>
        <div class="view-controls">
          <button
            type="button"
            class="view-chip view-chip-toggle"
            data-action="toggle-auto-hide"
            aria-pressed="${view.autoHideExhausted ? 'true' : 'false'}"
          >${autoHideLabel}</button>
          <button
            type="button"
            class="view-chip view-chip-organize"
            data-action="toggle-organize"
            aria-expanded="${organizeOpen ? 'true' : 'false'}"
            aria-controls="organize-panel"
          >${organizeLabel}</button>
        </div>
      </div>
      ${organizeOpen ? renderOrganizePanel(view, layout, viewError) : null}
    </section>
  `;
}

export interface UndoBanner {
  message: string;
  label?: string;
}

export function renderUndoToast(banner: UndoBanner): Html {
  return html`
    <div class="undo-toast" role="status">
      <span class="undo-toast-text">${banner.message}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-action="undo-hide">${banner.label ?? 'Undo'}</button>
    </div>
  `;
}

export function renderEmptyViewState(
  view: ResolvedDashboardView,
  layout: DashboardLayout,
  organizeOpen = false,
): Html {
  if (view.exhaustedHidden.length > 0 && view.visible.length === 0) {
    const count = view.exhaustedHidden.length;
    return html`
      <section class="card view-empty" aria-labelledby="exhausted-empty-title">
        <h2 id="exhausted-empty-title">All matching accounts are exhausted</h2>
        <p class="hint">${count} ${count === 1 ? 'account is' : 'accounts are'} hidden until usage resets.</p>
        <div class="view-empty-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-auto-hide">Show exhausted</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="select-view" data-view-id="all">Switch to All</button>
        </div>
      </section>
    `;
  }

  if (view.filterTag) {
    return html`
      <div class="tag-empty view-empty">
        <p class="hint">No shown account is tagged ${view.filterTag}.</p>
        ${renderTagFilter(layout, view.filterTag)}
      </div>
    `;
  }

  if (view.filterCategories.length > 0) {
    return html`
      <section class="card view-empty" aria-labelledby="view-empty-title">
        <h2 id="view-empty-title">No accounts match this view</h2>
        <p class="hint">Choose another view or adjust hidden items.</p>
        <div class="view-empty-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="select-view" data-view-id="available">Show Available</button>
          ${view.manualHiddenCount > 0 ? html`<button type="button" class="btn btn-secondary btn-sm" data-action="clear-hidden">Show all hidden</button>` : null}
        </div>
      </section>
    `;
  }

  return html`
    <section class="card view-empty" aria-labelledby="all-hidden-title">
      <h2 id="all-hidden-title">All accounts are hidden</h2>
      <p class="hint">Hidden accounts stay connected and keep syncing.</p>
      <div class="view-empty-actions">
        ${view.manualHiddenCount > 0 ? html`<button type="button" class="btn btn-secondary btn-sm" data-action="clear-hidden">Show all hidden</button>` : null}
        <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-organize"${attr(organizeOpen ? ' aria-expanded="true"' : ' aria-expanded="false"')} aria-controls="organize-panel">Organize</button>
        <a class="btn btn-secondary btn-sm" href="#dashboard-layout" data-layout-link>Manage dashboard layout</a>
      </div>
    </section>
  `;
}
