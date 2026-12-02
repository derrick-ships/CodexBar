import { html } from '../../lib/html';
import { icons } from '../../lib/icons';

const copyLabels = {
  'copy-token': 'Sync code',
  'copy-mac-code': 'Mac code',
  'copy-endpoint': 'Worker URL',
  'copy-oauth-link': 'Sign-in link',
} as const;
type CopyAction = keyof typeof copyLabels;

export function renderCopyStatus(action: CopyAction) {
  return html`<p id="${action}-status" class="sr-only" role="status" aria-atomic="true"></p>`;
}

/** Feedback belongs to the control that initiated the copy, including inside a modal. */
export async function copyWithFeedback(action: CopyAction, value: string): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
  const status = document.getElementById(action + '-status');
  if (!button || !status || button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  let copied = false;
  try {
    await navigator.clipboard.writeText(value);
    copied = true;
  } catch {
    // Browsers can refuse access even when the Clipboard API is present.
  }
  if (!button.isConnected || !status.isConnected) return;
  button.removeAttribute('aria-busy');

  const label = copyLabels[action];
  const fieldId = action + '-manual';
  const existing = document.getElementById(fieldId);
  const iconOnly = action === 'copy-endpoint';
  button.dataset.copyState = copied ? 'copied' : 'manual';
  if (copied) {
    existing?.remove();
    button.innerHTML = icons.check().value + (iconOnly ? '' : 'Copied');
    status.className = iconOnly ? 'hint' : 'sr-only';
    status.textContent = label + ' copied.';
    return;
  }

  button.innerHTML = icons.copy().value + (iconOnly ? '' : action === 'copy-oauth-link' ? 'Copy sign-in link' : 'Copy');
  status.className = 'hint';
  status.textContent = 'Clipboard unavailable. Use Copy on the field below.';
  const field = existing instanceof HTMLInputElement ? existing : document.createElement('input');
  field.id = fieldId;
  field.className = 'input';
  field.readOnly = true;
  field.setAttribute('aria-label', label);
  field.setAttribute('aria-describedby', status.id);
  field.value = value;
  if (!existing) status.after(field);
  // If the user already tabbed away, keep focus where they moved it.
  if (document.activeElement === button || document.activeElement === document.body) {
    field.focus({ preventScroll: true });
    field.select();
  }
}
