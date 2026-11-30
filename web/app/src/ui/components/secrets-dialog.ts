import { html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';

export function renderSecretDialog(token: string, copied: boolean): Html {
  return html`
    <div class="modal-inner">
      <div class="modal-head">
        <div>
          <h2 class="modal-title" id="secret-title">Device token created</h2>
          <p class="hint">Copy this now. It is shown only once.</p>
        </div>
        <button
          type="button"
          class="icon-btn modal-close"
          data-action="close-secret"
          aria-label="Close dialog"
        >
          ${icons.close()}
        </button>
      </div>
      <div class="secret-box">
        <code class="secret-value" id="secret-value">${token}</code>
        <button type="button" class="btn btn-secondary btn-block" data-action="copy-token" data-token="${token}">
          ${copied ? icons.check() : icons.copy()}${copied ? 'Copied' : 'Copy token'}
        </button>
      </div>
      <p class="hint">
        Paste it into the Mac CodexBar device sync settings. Sync calls authenticate with
        <code>Authorization: Bearer &lt;token&gt;</code>.
      </p>
      <div class="form-actions">
        <button type="button" class="btn btn-primary" data-action="close-secret">Done</button>
      </div>
    </div>
  `;
}
