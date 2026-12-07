import type { AccountEmails } from '../../lib/account-emails';
import { providerGroups, type DashboardLayout } from '../../lib/dashboard-layout';
import { categoryLabel } from '../../lib/dashboard-views';
import { attr, html, type Html } from '../../lib/html';
import { brandFor } from '../../lib/providers';
import type { Snapshot } from '../../lib/types';
import { accountTag, baseCardName, cardAccountName } from './provider-card';

function orderButtons(name: string, index: number, count: number): Html {
  if (count < 2) return html``;
  return html`
    <button class="btn btn-secondary" name="operation" value="up" aria-label="Move ${name} up"${attr(index === 0 && 'disabled')}>Move up</button>
    <button class="btn btn-secondary" name="operation" value="down" aria-label="Move ${name} down"${attr(index === count - 1 && 'disabled')}>Move down</button>
  `;
}

/**
 * The layout editor, optionally with each account's optional email field.
 * The emails are the signed-in user's own browser-local entries; an unset
 * account starts blank, never with a suggested or inferred address.
 */
export function renderDashboardLayout(snapshots: Snapshot[], layout: DashboardLayout, emails: AccountEmails = {}): Html {
  const groups = providerGroups(snapshots, layout, true);
  const hiddenBrands = layout.hiddenBrands ?? [];
  const hiddenCategories = layout.hiddenCategories ?? [];
  const hiddenModels = layout.hiddenModels ?? [];
  const hasGroupHides = hiddenBrands.length > 0 || hiddenCategories.length > 0 || hiddenModels.length > 0 || layout.hidden.length > 0;
  return html`<section class="section dashboard-layout" id="dashboard-layout" aria-labelledby="dashboard-layout-title">
    <h2 class="section-title" id="dashboard-layout-title" tabindex="-1">Dashboard layout</h2>
    <p class="hint">Customize this browser. Hidden accounts stay connected and keep syncing.</p>
    ${hasGroupHides ? html`
      <div class="layout-hidden-summary">
        <div class="organize-chips" role="group" aria-label="Hidden brands, categories, and models">
          ${hiddenCategories.map(cat => html`
            <button type="button" class="organize-chip" data-action="toggle-hide-category" data-category="${cat}"
              aria-label="Show category ${categoryLabel(cat)}">Show ${categoryLabel(cat)}</button>
          `)}
          ${hiddenBrands.map(brand => html`
            <button type="button" class="organize-chip" data-action="toggle-hide-brand" data-brand="${brand}"
              aria-label="Show brand ${brandFor(brand).name}">Show ${brandFor(brand).name}</button>
          `)}
          ${hiddenModels.map(model => html`
            <button type="button" class="organize-chip" data-action="toggle-hide-model" data-model="${model}"
              aria-label="Show model ${model}">Show ${model}</button>
          `)}
          <button type="button" class="btn btn-secondary btn-sm" data-action="clear-hidden">Show all hidden</button>
        </div>
      </div>
    ` : null}
    ${groups.length ? html`<ul class="layout-providers">
      ${groups.map((group, index) => {
        const name = group.accounts.length === 1 ? baseCardName(group.accounts[0]) : brandFor(group.id).name;
        const allHidden = group.accounts.every(row => layout.hidden.includes(row.provider_id));
        const groupOrder = orderButtons(name, index, groups.length);
        const groupVisibility = group.accounts.length > 1
          ? html`<button class="btn btn-secondary" name="operation" value="visibility"
              aria-label="${allHidden ? 'Show' : 'Hide'} all ${name} accounts">${allHidden ? 'Show all' : 'Hide all'}</button>`
          : null;
        return html`<li class="layout-provider">
          <h3 class="layout-provider-title">${name}</h3>
          ${groupOrder.value || groupVisibility ? html`<form data-form="layout" data-group-id="${group.id}" class="layout-actions">
            ${groupOrder}${groupVisibility}
          </form>` : null}
          <ul class="layout-accounts">
            ${group.accounts.map((row, accountIndex) => {
              const accountName = cardAccountName(row);
              const hidden = layout.hidden.includes(row.provider_id);
              const note = layout.notes?.[row.provider_id] ?? '';
              return html`<li>
                <div class="layout-account">
                  <p class="entry-title">${accountTag(row) ?? (group.accounts.length > 1 ? 'Default account' : accountName)}
                    ${hidden ? html`<span class="hint"> · Hidden</span>` : null}
                  </p>
                  <form data-form="layout" data-account-id="${row.provider_id}" class="layout-actions">
                    <button class="btn btn-secondary" name="operation" value="visibility"
                      aria-label="${hidden ? 'Show' : 'Hide'} ${accountName}">${hidden ? 'Show' : 'Hide'}</button>
                    ${orderButtons(accountName, accountIndex, group.accounts.length)}
                  </form>
                  <form data-form="layout-tags" data-account-id="${row.provider_id}" class="layout-tag-form">
                    <label class="layout-tag-field">
                      <span>Tags<span class="sr-only"> for ${accountName}</span></span>
                      <input class="input" type="text" name="tags" value="${(layout.tags[row.provider_id] ?? []).join(', ')}"
                        maxlength="280" placeholder="Separate tags with commas">
                    </label>
                    <button class="btn btn-secondary" aria-label="Save tags for ${accountName}">Save tags</button>
                  </form>
                  <form data-form="layout-note" data-account-id="${row.provider_id}" class="layout-tag-form">
                    <label class="layout-tag-field">
                      <span>Note<span class="sr-only"> for ${accountName}</span></span>
                      <input class="input" type="text" name="note" value="${note}"
                        maxlength="280" placeholder="Add a short note">
                    </label>
                    <button class="btn btn-secondary" aria-label="Save note for ${accountName}">Save note</button>
                  </form>
                  <form data-form="layout-email" data-account-id="${row.provider_id}" class="layout-tag-form">
                    <label class="layout-tag-field">
                      <span>Email<span class="sr-only"> for ${accountName}</span></span>
                      <input class="input" type="email" name="email" autocomplete="off" spellcheck="false"
                        value="${emails[row.provider_id] ?? ''}" maxlength="254" placeholder="Optional, this browser only">
                    </label>
                    <button class="btn btn-secondary" aria-label="Save email for ${accountName}">Save email</button>
                  </form>
                </div>
              </li>`;
            })}
          </ul>
        </li>`;
      })}
    </ul>` : html`<p class="hint">Accounts appear here after their first reading.</p>`}
  </section>`;
}
