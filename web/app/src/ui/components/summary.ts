import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { absoluteTime, money, relativeTime } from '../../lib/format';
import type { DashboardSummary } from '../../lib/types';

export function renderSummary(
  summary: DashboardSummary,
  refreshing: boolean,
  now = Date.now(),
): Html {
  const mac = summary.last_mac_sync_at;
  const cloud = summary.last_cloud_refresh_at;
  return html`
    <section class="card summary" aria-labelledby="summary-title">
      <h2 class="summary-label" id="summary-title">Total remaining</h2>
      <p class="summary-value">${money(summary.total_remaining_usd)}</p>
      <p class="summary-meta">
        <span class="meta-item">
          <strong>${summary.active_providers}</strong>
          ${summary.active_providers === 1 ? 'active provider' : 'active providers'}
        </span>
        <span class="meta-item" title="Last Mac sync: ${absoluteTime(mac)}">
          ${icons.laptop()}Mac sync ${relativeTime(mac, now)}
        </span>
        <span class="meta-item" title="Last cloud refresh: ${absoluteTime(cloud)}">
          ${icons.cloud()}Cloud ${relativeTime(cloud, now)}
        </span>
      </p>
      <div class="summary-actions">
        <button
          type="button"
          class="btn btn-primary"
          data-action="refresh"
          ${attr(refreshing && 'disabled aria-busy="true"')}
        >
          ${icons.refresh()}${refreshing ? 'Refreshing' : 'Refresh'}
        </button>
        <button type="button" class="btn btn-secondary" data-action="toggle-view">
          ${icons.settings()}Settings
        </button>
      </div>
    </section>
  `;
}
