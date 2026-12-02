import { html, type Html } from '../../lib/html';
import { money, percent, resetLine, updatedAgo } from '../../lib/format';
import type { DashboardSummary, Snapshot } from '../../lib/types';
import { cardAccountName, limitLabel } from './provider-card';

export interface SummaryContext {
  snapshots?: readonly Snapshot[];
  offline?: boolean;
  /** The dashboard has not been confirmed by the current request. */
  cached?: boolean;
}

interface SummaryReading {
  title: string;
  value: string;
  detail?: Html;
  facts?: string[];
}

function accounts(count: number): string {
  return `${count} ${count === 1 ? 'account' : 'accounts'}`;
}

function quotaSummary(quotas: readonly Snapshot[], now: number): SummaryReading {
  const measured = quotas.filter((row): row is Snapshot & {remaining_percent: number} =>
    row.status === 'ok' && row.last_success_at !== null &&
    row.remaining_percent !== null && Number.isFinite(row.remaining_percent) &&
    row.remaining_percent >= 0 && row.remaining_percent <= 100 &&
    (!row.reset_at || Date.parse(row.reset_at) > now));
  // Rank only comparable quota percentages. For equal readings, prefer the sooner reset.
  measured.sort((a, b) => b.remaining_percent - a.remaining_percent ||
    (a.reset_at ? Date.parse(a.reset_at) : Number.MAX_SAFE_INTEGER) -
    (b.reset_at ? Date.parse(b.reset_at) : Number.MAX_SAFE_INTEGER));
  const first = measured[0];
  const ready = measured.filter(row => row.remaining_percent > 0).length;
  const exhausted = measured.length - ready;
  const unconfirmed = quotas.length - measured.length;
  const facts: string[] = [];
  if (ready && exhausted) facts.push(`${accounts(exhausted)} out of quota`);
  if (measured.length && unconfirmed) facts.push(`${accounts(unconfirmed)} with unconfirmed quota`);
  if (!first) return { title: 'Quota availability', value: 'Quota unconfirmed' };

  const window = limitLabel(first);
  const remaining = `${percent(first.remaining_percent)} left`;
  const windowReading = [window === 'Remaining' ? null : window, remaining, resetLine(first.reset_at, now)]
    .filter(Boolean).join(' · ');
  return {
    title: 'Quota availability',
    value: ready ? `${accounts(ready)} ${ready === 1 ? 'has' : 'have'} quota` : `${accounts(exhausted)} out of quota`,
    detail: html`<p class="summary-detail"><strong>${cardAccountName(first)}</strong> <span>${windowReading}</span></p>`,
    facts,
  };
}

export function renderSummary(summary: DashboardSummary, context: SummaryContext = {}): Html {
  const now = Date.now();
  const saved = Boolean(context.offline || context.cached);
  const reporting = `${summary.active_providers} reporting`;
  const verifiedUsd = (summary.verified_usd_accounts ?? 0) > 0 ? money(summary.total_remaining_usd) : null;
  const quotas = context.snapshots?.filter(row => row.measurement_kind === 'quota') ?? [];
  let reading: SummaryReading;
  if (saved) {
    reading = { title: 'Saved readings', value: 'Availability unconfirmed' };
    if (verifiedUsd) reading.facts = [`${verifiedUsd} last known USD balance`];
  } else if (quotas.length) {
    reading = quotaSummary(quotas, now);
    if (verifiedUsd) reading.facts = [...(reading.facts ?? []), `${verifiedUsd} verified USD balance`];
  } else if (verifiedUsd) {
    reading = { title: 'Verified USD balance', value: verifiedUsd };
  } else {
    reading = { title: 'Account readings', value: reporting };
  }

  const successfulSyncs = [summary.last_cloud_refresh_at, summary.last_mac_sync_at]
    .filter((date): date is string => date !== null && Number.isFinite(Date.parse(date)));
  const lastSync = successfulSyncs.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const syncLabel = context.offline ? 'Offline' : lastSync ? updatedAgo(lastSync, now) : 'No sync yet';

  return html`
    <section class="card summary" aria-labelledby="summary-title">
      <div class="summary-head">
        <h2 class="summary-label" id="summary-title">${reading.title}</h2>
        <p class="summary-meta" data-sync="${context.offline ? 'offline' : saved ? 'cached' : 'live'}">
          ${!saved && reading.value !== reporting ? html`<span>${reporting}</span><span aria-hidden="true">·</span>` : null}
          <span data-sync-age>${syncLabel}</span>
        </p>
      </div>
      <p class="summary-value">${reading.value}</p>
      ${reading.detail}
      ${reading.facts?.length ? html`<p class="summary-secondary">${reading.facts.join(' · ')}</p>` : null}
    </section>
  `;
}
