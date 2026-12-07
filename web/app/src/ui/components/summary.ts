import { money, updatedAgo } from '../../lib/format';
import { html, type Html } from '../../lib/html';
import { isPoolExhausted, manualProvenance, quotaPools } from '../../lib/snapshot-usage';
import type { DashboardSummary, Snapshot } from '../../lib/types';

export interface SummaryContext {
  snapshots?: readonly Snapshot[];
  offline?: boolean;
  /** The dashboard has not been confirmed by the current request. */
  cached?: boolean;
  /** Fresh cached readings are shown while background revalidation runs. */
  updating?: boolean;
  /** Active view label when rendered inside the organized dashboard shell. */
  viewName?: string;
  /** Accounts currently auto-hidden because their quota/balance ran out. */
  exhaustedHiddenCount?: number;
  /** Manually hidden accounts (account, brand, category, or model hides). */
  manualHiddenCount?: number;
  /** Multi-pool models currently hidden on visible cards due to exhaustion. */
  exhaustedPoolsHiddenCount?: number;
}

interface SummaryReading {
  title: string;
  value: string;
  action?: Html;
  facts?: string[];
}

function accounts(count: number): string {
  return `${count} ${count === 1 ? 'account' : 'accounts'}`;
}

interface MeasuredQuotas {
  measured: Snapshot[];
  ready: number;
  exhausted: number;
  unconfirmed: number;
}

/**
 * Quota rows whose reading is a live, current measurement — never manual,
 * error, stale, malformed, or already past reset. Never ranks by percentage
 * or credits so no account is promoted merely for having unused credits.
 */
function measureQuotas(quotas: readonly Snapshot[], now: number): MeasuredQuotas {
  const measured: Snapshot[] = [];
  let ready = 0;

  for (const row of quotas) {
    if (manualProvenance(row) || row.status !== 'ok' || row.last_success_at === null) continue;
    const pools = quotaPools(row);
    if (pools.length > 0) {
      measured.push(row);
      if (pools.some((pool) => !isPoolExhausted(pool, now))) ready += 1;
      continue;
    }
    if (
      row.remaining_percent === null ||
      !Number.isFinite(row.remaining_percent) ||
      row.remaining_percent < 0 ||
      row.remaining_percent > 100
    ) {
      continue;
    }
    if (row.reset_at && Date.parse(row.reset_at) <= now) continue;
    measured.push(row);
    if (row.remaining_percent > 0) ready += 1;
  }

  return {
    measured,
    ready,
    exhausted: measured.length - ready,
    unconfirmed: quotas.length - measured.length,
  };
}

export function renderSummary(summary: DashboardSummary, context: SummaryContext = {}): Html {
  const now = Date.now();
  const saved = Boolean(context.offline || context.cached);
  const reporting = `${summary.active_providers} reporting`;
  const verifiedUsd = (summary.verified_usd_accounts ?? 0) > 0 ? money(summary.total_remaining_usd) : null;
  const snapshots = context.snapshots ?? [];
  const quotas = snapshots.filter((row) => row.measurement_kind === 'quota');
  const cash = verifiedUsd ? `${verifiedUsd} verified USD balance` : null;
  const exhaustedHidden = context.exhaustedHiddenCount ?? 0;
  const exhaustedPoolsHidden = context.exhaustedPoolsHiddenCount ?? 0;
  const manualHidden = context.manualHiddenCount ?? 0;

  let reading: SummaryReading;
  if (saved) {
    reading = { title: 'Saved readings', value: 'Availability unconfirmed' };
    if (verifiedUsd) reading.facts = [`${verifiedUsd} last known USD balance`];
  } else {
    const { measured, ready, exhausted, unconfirmed } = measureQuotas(quotas, now);
    const facts: string[] = [];

    if (context.viewName) {
      if (ready > 0 && measured.length > 0) {
        facts.push(`${ready} ${ready === 1 ? 'account' : 'accounts'} ready`);
      }
      if (exhaustedHidden > 0) {
        facts.push(`${exhaustedHidden} exhausted hidden until reset`);
      }
      if (exhaustedPoolsHidden > 0) {
        facts.push(`${exhaustedPoolsHidden} exhausted ${exhaustedPoolsHidden === 1 ? 'model' : 'models'} hidden`);
      }
      if (exhausted > 0) {
        facts.push(`${accounts(exhausted)} out of quota`);
      }
      if (manualHidden > 0) {
        facts.push(`${manualHidden} hidden`);
      }
      if (measured.length > 0 && unconfirmed > 0) {
        facts.push(`${accounts(unconfirmed)} with unconfirmed quota`);
      }
      if (cash) facts.push(cash);

      let value = accounts(snapshots.length);
      if (snapshots.length === 0 && exhaustedHidden > 0) value = 'All matching exhausted';
      else if (snapshots.length === 0) value = 'No accounts in view';
      else if (measured.length > 0 && ready === 0 && exhausted > 0 && snapshots.length === quotas.length) {
        value = 'All accounts exhausted';
      }

      reading = { title: context.viewName, value, facts };
    } else if (measured.length > 0) {
      if (exhaustedHidden > 0) facts.push(`${exhaustedHidden} exhausted hidden until reset`);
      if (exhausted > 0) facts.push(`${accounts(exhausted)} out of quota`);
      if (unconfirmed > 0) facts.push(`${accounts(unconfirmed)} with unconfirmed quota`);
      if (cash) facts.push(cash);
      reading = ready > 0
        ? {
            title: 'Quota overview',
            value: `${ready} of ${measured.length} ${measured.length === 1 ? 'account' : 'accounts'} ready`,
            facts,
          }
        : {
            title: 'Plans',
            value: 'All plans exhausted',
            facts,
          };
    } else if (verifiedUsd) {
      reading = { title: 'Verified USD balance', value: verifiedUsd };
    } else if (quotas.length > 0) {
      reading = { title: 'Quota unavailable', value: 'No current plan reading' };
    } else {
      reading = { title: 'Account readings', value: reporting };
    }
  }

  const successfulSyncs = [summary.last_cloud_refresh_at, summary.last_mac_sync_at]
    .filter((date): date is string => date !== null && Number.isFinite(Date.parse(date)));
  const lastSync = successfulSyncs.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const updating = Boolean(!saved && context.updating);
  const syncLabel = context.offline
    ? 'Offline'
    : updating
      ? 'Updating...'
      : lastSync
        ? updatedAgo(lastSync, now)
        : 'No sync yet';
  const syncState = context.offline ? 'offline' : saved ? 'cached' : updating ? 'updating' : 'live';

  return html`
    <section class="card summary" aria-labelledby="summary-label summary-value">
      <div class="summary-head">
        <span class="summary-kicker">
          <h1 class="summary-label" id="summary-label">${reading.title}</h1>
        </span>
        <p class="summary-meta" data-sync="${syncState}">
          ${!saved && reading.value !== reporting ? html`<span>${reporting}</span> ` : null}<span data-sync-age>${syncLabel}</span>
        </p>
      </div>
      <p class="summary-value" id="summary-value">${reading.value}</p>
      ${reading.action}
      ${reading.facts?.length ? html`<p class="summary-secondary">${reading.facts.join(' · ')}</p>` : null}
    </section>
  `;
}
