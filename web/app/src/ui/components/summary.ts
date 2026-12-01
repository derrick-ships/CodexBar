import { html, type Html } from '../../lib/html';
import { money, updatedAgo } from '../../lib/format';
import type { DashboardSummary } from '../../lib/types';

export interface SummaryContext {
  /** Offline when the browser has no network; sync reads stale then. */
  offline?: boolean;
}

/**
 * One compact band: the total remaining USD, the live provider count, and the
 * sync state as text (last-sync age, or "Offline") that carries the color, so
 * nobody reads a bare dot. No helper copy.
 */
export function renderSummary(summary: DashboardSummary, context: SummaryContext = {}): Html {
  const active = summary.active_providers;
  const successfulSyncs = [summary.last_cloud_refresh_at, summary.last_mac_sync_at]
    .filter((date): date is string => date !== null && Number.isFinite(Date.parse(date)));
  const lastSync = successfulSyncs.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const sync = context.offline ? 'offline' : 'live';
  const syncLabel = context.offline ? 'Offline' : updatedAgo(lastSync).replace(/^Updated /, '');

  return html`
    <section class="card summary" aria-labelledby="summary-title">
      <div class="summary-head">
        <h2 class="summary-label" id="summary-title">Verified USD balance</h2>
        <p class="summary-meta" data-sync="${sync}">
          <span>${active} active</span>
          <span aria-hidden="true">·</span>
          <span>${syncLabel}</span>
        </p>
      </div>
      <p class="summary-value">${summary.verified_usd_accounts ? money(summary.total_remaining_usd) : 'No verified balance'}</p>
    </section>
  `;
}
