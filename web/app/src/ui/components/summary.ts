import { attrValue, html, type Html } from '../../lib/html';
import { money, percent, resetLine, updatedAgo } from '../../lib/format';
import type { DashboardSummary, Snapshot } from '../../lib/types';
import { providerKey, providerMark } from '../../lib/providers';
import { cardAccountName, cardBrand, limitLabel, manualProvenance } from './provider-card';

export interface SummaryContext {
  snapshots?: readonly Snapshot[];
  offline?: boolean;
  /** The dashboard has not been confirmed by the current request. */
  cached?: boolean;
}

interface SummaryReading {
  title: string;
  /** The one figure that answers "what can I use now". */
  value: string;
  /** The measured account the figure belongs to, when one qualifies. */
  target?: Snapshot;
  /** The native control that reveals the target, when there is one. */
  action?: Html;
  detail?: Html;
  facts?: string[];
}

function accounts(count: number): string {
  return `${count} ${count === 1 ? 'account' : 'accounts'}`;
}

/**
 * Quota rows whose percent is a real, current measurement — nothing inferred.
 * A manually reported plan is excluded outright: its figure is typed, so it
 * can neither be the headline nor describe itself as measured quota.
 */
function measuredQuotas(quotas: readonly Snapshot[], now: number): Array<Snapshot & { remaining_percent: number }> {
  return quotas.filter((row): row is Snapshot & { remaining_percent: number } =>
    !manualProvenance(row) &&
    row.status === 'ok' && row.last_success_at !== null &&
    row.remaining_percent !== null && Number.isFinite(row.remaining_percent) &&
    row.remaining_percent >= 0 && row.remaining_percent <= 100 &&
    (!row.reset_at || Date.parse(row.reset_at) > now));
}

/** Equal percentages prefer the window that reopens soonest. */
function bySoonest(a: Snapshot, b: Snapshot): number {
  return (a.reset_at ? Date.parse(a.reset_at) : Number.MAX_SAFE_INTEGER) -
    (b.reset_at ? Date.parse(b.reset_at) : Number.MAX_SAFE_INTEGER);
}

function quotaSummary(quotas: readonly Snapshot[], now: number): SummaryReading {
  const measured = measuredQuotas(quotas, now);
  const first = [...measured].filter(row => row.remaining_percent > 0).sort((a, b) => b.remaining_percent - a.remaining_percent || bySoonest(a, b))[0];
  const ready = measured.filter(row => row.remaining_percent > 0).length;
  const exhausted = measured.length - ready;
  const unconfirmed = quotas.length - measured.length;
  const facts: string[] = [];
  if (ready && exhausted) facts.push(`${accounts(exhausted)} out of quota`);
  if (measured.length && unconfirmed) facts.push(`${accounts(unconfirmed)} with unconfirmed quota`);
  if (!first) {
    /* No plan has room: say how many were measured, so the count survives
       even though there is nothing to promote. */
    return {
      title: 'Plans',
      value: exhausted ? 'All plans exhausted' : 'Quota unconfirmed',
      facts: exhausted ? [`${accounts(exhausted)} out of quota`, ...facts] : facts,
    };
  }

  /* Every row here is a plan reading, so the window name it carries is the
     window the percent measures. A named window beats a bare "Remaining". */
  const window = limitLabel(first);
  const reset = resetLine(first.reset_at, now);
  const reading = `${percent(first.remaining_percent)} left`;
  const parts = [
    window && window !== 'Remaining' ? window : null,
    reading,
    reset && reset !== 'Resets now' ? reset : null,
  ].filter(Boolean);
  return {
    title: 'Best quota now',
    value: cardAccountName(first),
    target: first,
    /* The headline itself is the way to it: a real button, so a keyboard or
       screen-reader user activates the same control a tap does. The group name
       rides along in the label because the action lives outside the card. */
    action: html`<button type="button" class="summary-action" data-action="reveal-account"
      data-provider="${first.provider_id}"
      aria-label="Show ${cardAccountName(first)}">Show account</button>`,
    detail: html`<p class="summary-detail">${parts.join(' · ')}</p>`,
    facts,
  };
}

export function renderSummary(summary: DashboardSummary, context: SummaryContext = {}): Html {
  const now = Date.now();
  const saved = Boolean(context.offline || context.cached);
  const reporting = `${summary.active_providers} reporting`;
  const verifiedUsd = (summary.verified_usd_accounts ?? 0) > 0 ? money(summary.total_remaining_usd) : null;
  const quotas = context.snapshots?.filter(row => row.measurement_kind === 'quota') ?? [];
  const cash = verifiedUsd ? `${verifiedUsd} verified USD balance` : null;
  let reading: SummaryReading;
  if (saved) {
    reading = { title: 'Saved readings', value: 'Availability unconfirmed' };
    if (verifiedUsd) reading.facts = [`${verifiedUsd} last known USD balance`];
  } else if (measuredQuotas(quotas, now).length) {
    /* A plan is measured, so the plan answer leads — usable or exhausted. */
    reading = quotaSummary(quotas, now);
    if (cash) reading.facts = [...(reading.facts ?? []), cash];
  } else if (verifiedUsd) {
    /* With no measured plan at all, cash is the only real answer on the card. */
    reading = { title: 'Verified USD balance', value: verifiedUsd };
  } else if (quotas.length) {
    reading = { title: 'Quota unavailable', value: 'No current plan reading' };
  } else {
    reading = { title: 'Account readings', value: reporting };
  }

  const successfulSyncs = [summary.last_cloud_refresh_at, summary.last_mac_sync_at]
    .filter((date): date is string => date !== null && Number.isFinite(Date.parse(date)));
  const lastSync = successfulSyncs.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const syncLabel = context.offline ? 'Offline' : lastSync ? updatedAgo(lastSync, now) : 'No sync yet';
  /* One name for the whole strip, assembled from the pieces already on
     screen: "Best quota now ChatGPT Personal". A hidden restatement would be
     read twice, so the label points at the visible text instead. */
  const headlineId = reading.target ? 'summary-label summary-value' : 'summary-label';
  /* Nothing to point at when the target is not among the accounts on screen. */
  const action = reading.target && context.snapshots?.some(row => row.provider_id === reading.target!.provider_id)
    ? reading.action
    : null;

  return html`
    <section class="card summary" aria-labelledby="${headlineId}">
      <div class="summary-head">
        <span class="summary-kicker">
          ${reading.target ? html`<span class="summary-brand" aria-hidden="true"
            style="--accent:${cardBrand(reading.target).accent}">${providerMark(providerKey(reading.target.provider_id), 18)}</span>` : null}
          <h2 class="summary-label" id="summary-label">${reading.title}</h2>
        </span>
        <p class="summary-meta" data-sync="${context.offline ? 'offline' : saved ? 'cached' : 'live'}">
          ${!saved && reading.value !== reporting ? html`<span>${reporting}</span> ` : null}<span data-sync-age>${syncLabel}</span>
        </p>
      </div>
      <p class="summary-value" id="summary-value"${attrValue('data-target', reading.target?.provider_id)}>${reading.value}</p>
      ${action}
      ${reading.detail}
      ${reading.facts?.length ? html`<p class="summary-secondary">${reading.facts.join(' · ')}</p>` : null}
    </section>
  `;
}
