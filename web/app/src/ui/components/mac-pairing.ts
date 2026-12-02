import { html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { renderCopyStatus } from './copy-feedback';

export function renderMacInstructions(): Html {
  return html`<p>On your Mac, open <strong>CodexBar Settings → iCloud Sync → Cloudflare PWA</strong>.
    Turn on <strong>Push usage to a Cloudflare dashboard</strong>.</p>`;
}

export function renderWorkerUrl(workerUrl: string): Html {
  return html`<div class="field">
    <span class="field-label" id="worker-url-label">Worker URL</span>
    <div class="endpoint-row" aria-labelledby="worker-url-label">
      <code class="endpoint-value" id="worker-url">${workerUrl}</code>
      <button type="button" class="icon-btn" data-action="copy-endpoint"
        data-token="${workerUrl}" aria-label="Copy Worker URL">${icons.copy()}</button>
    </div>
    ${renderCopyStatus('copy-endpoint')}
  </div>`;
}

export function renderMacCode(token: string, copied: boolean, action: 'copy-token' | 'copy-mac-code'): Html {
  return html`<div class="secret-box">
    <span class="field-label">Device sync token</span>
    <code class="secret-value" id="${action === 'copy-token' ? 'secret-value' : 'mac-code'}">${token}</code>
    <button type="button" class="btn ${action === 'copy-token' ? 'btn-primary' : 'btn-secondary'} btn-block" data-action="${action}" data-token="${token}">
      ${copied ? icons.check() : icons.copy()}${copied ? 'Copied' : 'Copy code'}
    </button>
    ${renderCopyStatus(action)}
  </div>
  <p>Copy the code before closing. Paste both values into the matching fields, then select <strong>Sync Now</strong>.
    Check <strong>Connect Mac</strong> in the UsageBox menu for the last contact time.</p>`;
}
