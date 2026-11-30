import { html, type Html } from '../../lib/html';
import { icons, logo } from '../../lib/icons';
import { signInUrl } from '../../lib/api';

export function renderGate(error: string | null): Html {
  return html`
    <main class="gate" id="main">
      <div class="gate-brand">${logo(72)}</div>
      <h1 class="gate-title">UsageBox</h1>
      ${error ? html`<p class="form-error" role="alert">${icons.warning()}${error}</p>` : null}
      <a class="btn btn-primary btn-block btn-xl" href="${signInUrl}" aria-label="Continue with GitHub">
        ${icons.github()}Continue with GitHub
      </a>
    </main>
  `;
}
