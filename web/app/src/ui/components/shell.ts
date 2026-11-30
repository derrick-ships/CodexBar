import { attr, html, type Html } from '../../lib/html';

export interface ScaffoldParts {
  /** Offline banner, topbar and anything else pinned above the body. */
  header: Html;
  /** Dashboard, or the signed-in screen body when no sheet is open. */
  body: Html;
  /** Bottom sheet painted over the shell, or null. */
  overlay?: Html | null;
  /** True while the overlay is open: the shell behind it must not take taps. */
  inert?: boolean;
}

/**
 * The one app frame. An open sheet is a sibling of `.app`, never a child:
 * otherwise the `inert` shell makes every sheet row untappable on iOS.
 */
export function renderScaffold(parts: ScaffoldParts): Html {
  return html`
    <div class="app" ${attr(parts.inert === true && 'aria-hidden="true" inert')}>
      <a class="skip-link" href="#main">Skip to content</a>
      ${parts.header}
      <div id="live-region" class="sr-only" aria-live="polite" role="status"></div>
      ${parts.body}
    </div>
    ${parts.overlay ?? null}
  `;
}
