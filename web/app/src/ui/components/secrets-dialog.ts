import { html, type Html } from '../../lib/html';
import { renderMacCode, renderMacInstructions, renderWorkerUrl } from './mac-pairing';
import { icons } from '../../lib/icons';

export function renderSecretDialog(token: string, copied: boolean, workerUrl = ''): Html {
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
      ${renderMacInstructions()}
      ${workerUrl ? renderWorkerUrl(workerUrl) : null}
      ${renderMacCode(token, copied, 'copy-token')}
    </div>
  `;
}
