import { html, type Html } from '../../lib/html';
import { money } from '../../lib/format';
import type { DashboardSummary } from '../../lib/types';

export function renderSummary(summary: DashboardSummary): Html {
  return html`
    <section class="card summary" aria-labelledby="summary-title">
      <h2 class="summary-label" id="summary-title">Remaining</h2>
      <p class="summary-value">${money(summary.total_remaining_usd)}</p>
    </section>
  `;
}
