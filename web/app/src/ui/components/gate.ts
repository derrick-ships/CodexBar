import { html, type Html } from '../../lib/html';
import { icons, logo } from '../../lib/icons';
import { signInUrl } from '../../lib/api';

export function renderGate(error: string | null): Html {
  return html`
    <main class="gate" id="main">
      <div class="card gate-card" role="region" aria-labelledby="gate-title">
        <span class="brand" id="gate-title">${logo(34)}CodexBar</span>
        <p class="gate-lede">
          Provider limits, credits, and reset windows for every AI subscription you run.
        </p>
        <p class="gate-note">Restricted to <strong>derrick-ships</strong></p>
        ${error ? html`<p class="form-error" role="alert">${icons.warning()}${error}</p>` : null}
        <a
          class="btn btn-primary btn-block"
          href="${signInUrl}"
          aria-label="Sign in with GitHub, restricted to derrick-ships"
        >
          ${icons.github()}Sign in with GitHub
        </a>
        <p class="hint">You will return here after authorizing on GitHub.</p>
      </div>
    </main>
  `;
}
