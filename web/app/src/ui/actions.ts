import { isCategoryId, type CategoryId } from '../lib/dashboard-layout';
import { pickTemplateId, type TemplateId } from './components/templates';

/** The slice of an element a tap needs: its own dataset and its nearest action owner. */
export interface ActionTarget {
  dataset: Record<string, string | undefined>;
  closest(selector: string): ActionTarget | null;
}

/**
 * Everything a click can do, injected by the shell. The router owns only the
 * `data-action` dispatch rules, so a row tap is testable without a DOM.
 */
export interface ClickHandlers {
  toggleTheme(): void;
  toggleView(): void;
  refresh(): void;
  reload(): void;
  toggleDetails(providerId: string): void;
  selectView(viewId: string): void;
  deleteView(viewId: string): void;
  toggleAutoHide(): void;
  toggleOrganize(): void;
  toggleCategoryFilter(category: CategoryId): void;
  toggleHideCategory(category: CategoryId): void;
  toggleHideBrand(brand: string): void;
  toggleHideModel(model: string): void;
  toggleHideAccount(providerId: string): void;
  clearHidden(): void;
  undoHide(): void;
  /** Narrow the dashboard to one saved tag, or null for every account. */
  filterTag(tag: string | null): void;
  addEntry(): void;
  pickTemplate(id: TemplateId): void;
  oauthStart(): void;
  copyOauthLink(url: string): void;
  openMacSync(): void;
  closeSheet(): void;
  generateMacCode(): void;
  copyMacCode(token: string): void;
  copyEndpoint(token: string): void;
  editEntry(id: string): void;
  deleteEntry(id: string): void;
  /** Re-open the credential form for a dashboard card's provider. */
  updateCredentials(providerId: string): void;
  /** Remove a provider (vault entry and/or dashboard snapshot) from a card. */
  removeProvider(providerId: string): void;
  newCode(): void;
  revokeToken(id: string): void;
  copyToken(token: string): void;
  closeSecret(): void;
  logout(): void;
}

const ACTION_SELECTOR = '[data-action]';

/**
 * Route one click to its handler. Returns false when the tap landed outside any
 * `data-action` element, or on an action with its required data missing.
 */
export function handleClick(target: ActionTarget | null, handlers: ClickHandlers): boolean {
  if (!target || typeof target.closest !== 'function') return false;
  const element = target.closest(ACTION_SELECTOR);
  const action = element?.dataset.action;
  if (!element || !action) return false;

  switch (action) {
    case 'toggle-theme':
      handlers.toggleTheme();
      return true;
    case 'toggle-view':
      handlers.toggleView();
      return true;
    case 'refresh':
      handlers.refresh();
      return true;
    case 'reload':
      handlers.reload();
      return true;
    case 'toggle-details': {
      const provider = element.dataset.provider;
      if (!provider) return false;
      handlers.toggleDetails(provider);
      return true;
    }
    case 'select-view': {
      const viewId = element.dataset.viewId;
      if (!viewId) return false;
      handlers.selectView(viewId);
      return true;
    }
    case 'delete-view': {
      const viewId = element.dataset.viewId;
      if (!viewId) return false;
      handlers.deleteView(viewId);
      return true;
    }
    case 'toggle-auto-hide':
      handlers.toggleAutoHide();
      return true;
    case 'toggle-organize':
      handlers.toggleOrganize();
      return true;
    case 'toggle-category-filter': {
      const category = element.dataset.category;
      if (!isCategoryId(category)) return false;
      handlers.toggleCategoryFilter(category);
      return true;
    }
    case 'toggle-hide-category': {
      const category = element.dataset.category;
      if (!isCategoryId(category)) return false;
      handlers.toggleHideCategory(category);
      return true;
    }
    case 'toggle-hide-brand': {
      const brand = element.dataset.brand;
      if (!brand) return false;
      handlers.toggleHideBrand(brand);
      return true;
    }
    case 'toggle-hide-model': {
      const model = element.dataset.model;
      if (!model) return false;
      handlers.toggleHideModel(model);
      return true;
    }
    case 'toggle-hide-account': {
      const provider = element.dataset.provider;
      if (!provider) return false;
      handlers.toggleHideAccount(provider);
      return true;
    }
    case 'clear-hidden':
      handlers.clearHidden();
      return true;
    case 'undo-hide':
      handlers.undoHide();
      return true;
    case 'filter-tag': {
      /* An empty data-tag is the "All" chip, which is a value, not a failure. */
      handlers.filterTag(element.dataset.tag || null);
      return true;
    }
    case 'add-entry':
      handlers.addEntry();
      return true;
    case 'pick-template': {
      /* A stale or malformed data-id must never fall through to a blank screen. */
      const id = pickTemplateId(element.dataset.id);
      if (!id) return false;
      handlers.pickTemplate(id);
      return true;
    }
    case 'oauth-start':
      handlers.oauthStart();
      return true;
    case 'copy-oauth-link': {
      const url = element.dataset.url;
      if (!url) return false;
      handlers.copyOauthLink(url);
      return true;
    }
    case 'open-mac-sync':
      handlers.openMacSync();
      return true;
    case 'close-sheet':
    case 'close-template':
      handlers.closeSheet();
      return true;
    case 'generate-mac-code':
      handlers.generateMacCode();
      return true;
    case 'copy-mac-code': {
      const token = element.dataset.token;
      if (!token) return false;
      handlers.copyMacCode(token);
      return true;
    }
    case 'copy-endpoint': {
      const token = element.dataset.token;
      if (!token) return false;
      handlers.copyEndpoint(token);
      return true;
    }
    case 'edit-entry': {
      const id = element.dataset.id;
      if (!id) return false;
      handlers.editEntry(id);
      return true;
    }
    case 'delete-entry': {
      const id = element.dataset.id;
      if (!id) return false;
      handlers.deleteEntry(id);
      return true;
    }
    case 'update-credentials': {
      const provider = element.dataset.provider;
      if (!provider) return false;
      handlers.updateCredentials(provider);
      return true;
    }
    case 'remove-provider': {
      const provider = element.dataset.provider;
      if (!provider) return false;
      handlers.removeProvider(provider);
      return true;
    }
    case 'new-code':
      handlers.newCode();
      return true;
    case 'revoke-token': {
      const id = element.dataset.id;
      if (!id) return false;
      handlers.revokeToken(id);
      return true;
    }
    case 'copy-token': {
      const token = element.dataset.token;
      if (!token) return false;
      handlers.copyToken(token);
      return true;
    }
    case 'close-secret':
      handlers.closeSecret();
      return true;
    case 'logout':
      handlers.logout();
      return true;
    default:
      return false;
  }
}
