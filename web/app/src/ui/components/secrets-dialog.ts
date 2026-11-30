import { html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';

export function renderSecretDialog(token: string, copied: boolean): Html {
  return html`
    <div class="modal-inner">
      <div class="modal-head">
        <h2 class="modal-title" id="secret-title">Sync code</h2>
        <button
          type="button"
          class="icon-btn modal-close"
          data-action="close-secret"
          aria-label="Close"
        >
          ${icons.close()}
        </button>
      </div>
      <div class="secret-box">
        <code class="secret-value" id="secret-value">${token}</code>
        <button
          type="button"
          class="btn btn-primary btn-block"
          data-action="copy-token"
          data-token="${token}"
        >
          ${copied ? icons.check() : icons.copy()}${copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  `;
}
