import { validEmail, type AccountEmails } from '../../lib/account-emails';
import {
  readDashboardLayout,
  type DashboardLayout,
  type ProviderGroup,
} from '../../lib/dashboard-layout';
import {
  categoryForProvider,
  categoryLabel,
  resolveDashboardView,
  tagKey,
  usedTags,
  visiblePoolsForSnapshot,
  type HiddenPoolSummary,
} from '../../lib/dashboard-views';
import { attr, attrValue, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import {
  money,
  percent,
  prettyProvider,
  relativeTime,
  resetAbsolute,
  resetDisparity,
  resetLine,
} from '../../lib/format';
import {
  accountSlug,
  brandFor,
  providerDisplayName,
  providerKey,
  providerMark,
  type ProviderBrand,
} from '../../lib/providers';
import {
  brandId,
  detailString,
  manualProvenance,
  modelKey,
  parsedDetails,
  prettifyKey,
  quotaPools,
  remainingPercent,
  type QuotaPool,
  type QuotaWindow,
} from '../../lib/snapshot-usage';
import type { Snapshot } from '../../lib/types';
import { renderEmptyViewState, renderTagFilter } from './dashboard-views';
import { renderEmptyDashboard } from './templates';

export { manualProvenance, quotaPools, remainingPercent, type QuotaPool, type QuotaWindow };
export { renderTagFilter, tagKey, usedTags };

export interface DetailRow {
  key: string;
  value: string;
}

/** Format a details_json payload into readable key/value rows, never throwing. */
export function detailRows(raw: string | null): DetailRow[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [{ key: 'Details', value: raw }];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [{ key: 'Details', value: String(parsed) }];
  }
  return Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
    key: prettifyKey(key),
    value: formatDetailValue(value),
  }));
}

function formatDetailValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

const SUPPRESSED_DETAIL_KEYS = new Set([
  'measurement_kind',
  'rate_limited',
  'retry_at',
  'currency',
  'window',
  'groups',
  'account_email',
  'manual',
  'verified',
  'error',
  'exponent',
  'workspace_id',
  'unit',
]);

const DETAIL_KEY_LABELS: Record<string, string> = {
  used_usd: 'Used',
  limit_usd: 'Limit',
  spent_usd: 'Spent',
  budget_usd: 'Budget',
  balance_usd: 'Balance',
  available_usd: 'Available',
  spent_30d_usd: 'Spent (30d)',
  monthly_budget_usd: 'Monthly budget',
  monthly_limit_usd: 'Monthly limit',
  primary_used: '5-hour used',
  secondary_used: 'Weekly used',
  five_hour: '5-hour',
  weekly: 'Weekly',
  monthly: 'Monthly',
  five_hour_left: '5-hour left',
  seven_day_left: 'Weekly left',
  remaining_credits: 'Remaining credits',
  limit_credits: 'Credit limit',
  monthly_credits: 'Monthly credits',
  monthly_budget: 'Monthly budget',
  character_count: 'Characters used',
  character_limit: 'Character limit',
  remaining_chars: 'Characters left',
  key_spent: 'Key spent',
  keySpent: 'Key spent',
  pending_costs: 'Pending costs',
  cumulative_top_up: 'Total top-ups',
  available_credit: 'Available credit',
  package_balance: 'Package balance',
  package_total: 'Package total',
  package_finished_at: 'Package expires',
  reported_at: 'Reported',
  renewal_at: 'Renews on',
  reset_at: 'Resets',
  resets_at: 'Resets',
  cycle_label: 'Cycle',
};

const USD_DETAIL_KEYS = new Set([
  'used_usd',
  'limit_usd',
  'spent_usd',
  'budget_usd',
  'balance_usd',
  'available_usd',
  'spent_30d_usd',
  'monthly_budget_usd',
  'monthly_limit_usd',
  'spent',
  'balance',
  'reserved',
  'key_spent',
  'keySpent',
  'total_usage',
  'pending_costs',
  'cumulative_top_up',
  'available_credit',
]);

const PERCENT_DETAIL_KEYS = new Set([
  'primary_used',
  'secondary_used',
  'five_hour_left',
  'seven_day_left',
  'remaining_percent',
  'used_percent',
]);

const STRUCTURED_WINDOW_KEYS = new Set(['five_hour', 'weekly', 'monthly']);

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

function formatNumberLocale(value: number): string {
  return Number.isInteger(value)
    ? value.toLocaleString('en-US')
    : value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function formatMoneyForSnapshot(value: number, snapshot: Snapshot): string {
  if (snapshot.currency && snapshot.currency !== 'USD') {
    return `${formatNumberLocale(value)} ${snapshot.currency}`;
  }
  return money(value);
}

function formatStructuredWindowDetail(raw: Record<string, unknown>, unit: string | null): string | null {
  const parts: string[] = [];
  if (raw.disabled === true) parts.push('Disabled');
  const rawPct =
    typeof raw.remaining_percent === 'number' && Number.isFinite(raw.remaining_percent)
      ? raw.remaining_percent
      : typeof raw.percent === 'number' && Number.isFinite(raw.percent)
        ? raw.percent
        : typeof raw.used_percent === 'number' && Number.isFinite(raw.used_percent)
          ? 100 - raw.used_percent
          : null;
  if (rawPct !== null) parts.push(`${percent(rawPct)} left`);
  const used = typeof raw.used === 'number' && Number.isFinite(raw.used) ? raw.used : null;
  const limit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? raw.limit : null;
  if (used !== null && limit !== null) {
    const unitSuffix = unit ? ` ${unit}` : '';
    parts.push(`${formatNumberLocale(used)} / ${formatNumberLocale(limit)}${unitSuffix}`);
  }
  const resetRaw =
    typeof raw.reset_at === 'string' ? raw.reset_at : typeof raw.resets_at === 'string' ? raw.resets_at : null;
  const absReset = resetAbsolute(resetRaw);
  if (absReset) parts.push(`Resets ${absReset}`);
  return parts.length ? parts.join(' · ') : null;
}

function formatHumanDetailValue(key: string, value: unknown, snapshot: Snapshot, unit: string | null): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    if (PERCENT_DETAIL_KEYS.has(key) || key.endsWith('_percent') || key.endsWith('_used')) {
      return percent(value);
    }
    if (
      USD_DETAIL_KEYS.has(key) ||
      key.endsWith('_usd') ||
      (key === 'total_credits' && (snapshot.currency === 'USD' || snapshot.measurement_kind === 'balance'))
    ) {
      return formatMoneyForSnapshot(value, snapshot);
    }
    return formatNumberLocale(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (key.endsWith('_at') || key === 'reset_at' || key === 'resets_at' || ISO_TIMESTAMP_RE.test(trimmed)) {
      return resetAbsolute(trimmed) ?? trimmed;
    }
    return trimmed;
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item) : null))
      .filter((item): item is string => Boolean(item));
    return items.length ? items.join(', ') : null;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (STRUCTURED_WINDOW_KEYS.has(key)) {
      return formatStructuredWindowDetail(rec, unit);
    }
    const entries = Object.entries(rec)
      .map(([subKey, subVal]) => {
        const formatted = formatHumanDetailValue(subKey, subVal, snapshot, unit);
        return formatted ? `${DETAIL_KEY_LABELS[subKey] ?? prettifyKey(subKey)}: ${formatted}` : null;
      })
      .filter((item): item is string => Boolean(item));
    return entries.length ? entries.join(' · ') : null;
  }
  return String(value);
}

/** Format snapshot `details_json` into clean, human-readable rows for card expansion. */
export function cardDetailRows(snapshot: Snapshot): DetailRow[] {
  const details = parsedDetails(snapshot);
  if (!details) return [];
  const unit = detailString(details, 'unit');
  const rows: DetailRow[] = [];
  for (const [key, rawValue] of Object.entries(details)) {
    if (SUPPRESSED_DETAIL_KEYS.has(key)) continue;
    if (key === 'limit_usd' && snapshot.limit_usd !== null) continue;
    const formatted = formatHumanDetailValue(key, rawValue, snapshot, unit);
    if (formatted === null) continue;
    rows.push({
      key: DETAIL_KEY_LABELS[key] ?? prettifyKey(key),
      value: formatted,
    });
  }
  return rows;
}

export function cardBrand(snapshot: Pick<Snapshot, 'provider_id' | 'display_name'>): ProviderBrand {
  return brandFor(snapshot.provider_id);
}

function heroValue(snapshot: Snapshot, pct: number | null): string | null {
  if (snapshot.remaining_usd !== null) return money(snapshot.remaining_usd);
  if (pct !== null) return percent(pct);
  if (snapshot.status === 'error' && !snapshot.last_success_at) return null;
  if (snapshot.primary_label) return snapshot.primary_label;
  return null;
}

/**
 * The big right-hand metric. A dollar balance is always the primary number —
 * a credit card must show "$3.06" even when it also carries a percentage —
 * while plan windows without a balance read "38% left".
 */
function metricValue(snapshot: Snapshot, pct: number | null): string | null {
  if (snapshot.measurement_kind === 'configured' && snapshot.limit_usd !== null) return money(snapshot.limit_usd);
  if (snapshot.remaining_usd !== null) return money(snapshot.remaining_usd);
  const details = parsedDetails(snapshot);
  if (snapshot.measurement_kind === 'balance' && snapshot.currency && snapshot.currency !== 'USD' && typeof details?.balance === 'number') {
    return `${details.balance.toLocaleString('en-US')} ${snapshot.currency}`;
  }
  if (
    pct === null &&
    typeof details?.remaining_credits === 'number' &&
    Number.isFinite(details.remaining_credits) &&
    (snapshot.measurement_kind === 'credits' || snapshot.measurement_kind === 'quota')
  ) {
    return `${details.remaining_credits.toLocaleString('en-US')} credits`;
  }
  if (pct !== null) return `${percent(pct)} left`;
  if (snapshot.status === 'error' && !snapshot.last_success_at) return null;
  return snapshot.primary_label;
}

/**
 * The left-hand label, chosen so it always names the figure beside it. A money
 * metric gets a money label; only a percent metric may carry a plan's window
 * name, because that name describes the quota the percent measures.
 */
function metricLabel(snapshot: Snapshot, pct: number | null, retained: boolean): string {
  const details = parsedDetails(snapshot);
  const windowName = detailString(details, 'window');
  if (snapshot.measurement_kind === 'configured') return snapshot.limit_usd !== null ? 'Configured budget' : 'Configuration';
  if (snapshot.measurement_kind === 'budget_headroom') return snapshot.remaining_usd !== null ? 'Budget remaining' : 'Spending';
  if (snapshot.measurement_kind === 'balance') return 'Balance';
  /* Money above the bar: name the money, never a quota window it does not show. */
  if (snapshot.remaining_usd !== null || snapshot.limit_usd !== null) {
    return snapshot.remaining_usd !== null && pct !== null && !retained ? `${percent(pct)} left` : 'Remaining';
  }
  if (
    snapshot.measurement_kind === 'credits' ||
    (pct === null && typeof details?.remaining_credits === 'number')
  ) {
    return windowName ?? 'Credits';
  }
  if (windowName) return windowName;
  return limitLabel(snapshot);
}

/**
 * The one-line reason a provider is failing, read from `details_json.error`.
 * Shown on the card itself so a broken connection is legible without opening
 * the panel; null unless the snapshot is actually in the error state.
 */
export function cardError(snapshot: Snapshot): string | null {
  if (snapshot.status !== 'error') return null;
  const error = detailString(parsedDetails(snapshot), 'error');
  return error ? error.replace(/\s+/g, ' ') : null;
}

/** Rounded tier pill: the plan name when the server sent one, else source/type. */
export function tierLabel(snapshot: Snapshot): string {
  const details = parsedDetails(snapshot);
  const plan = detailString(details, 'plan') ?? detailString(details, 'tier');
  if (plan) return plan;
  const key = providerKey(snapshot.provider_id);
  if (key === 'codex') return 'ChatGPT';
  if (key === 'claude') return 'Claude';
  if (key === 'grok') return 'SuperGrok';
  if (snapshot.remaining_usd !== null || snapshot.limit_usd !== null) return 'API';
  return snapshot.source === 'mac' ? 'Mac' : 'Cloud';
}

/** The limit name on the left of the bar: the window when known, else the unit. */
export function limitLabel(snapshot: Snapshot): string {
  const details = parsedDetails(snapshot);
  const windowName = detailString(details, 'window');
  if (windowName) return windowName;
  if (snapshot.measurement_kind === 'credits' || typeof details?.remaining_credits === 'number') return 'Credits';
  const label = snapshot.primary_label?.trim();
  if (snapshot.measurement_kind === 'quota' && label && !label.includes('%') && !/\bcredits?\b/i.test(label)) return label;
  if (snapshot.limit_usd !== null) return 'Credits';
  if (snapshot.status === 'error') return 'Status';
  return 'Remaining';
}

/** "Sign in again" for the OAuth plan providers, otherwise "Update credentials". */
export function credentialActionLabel(providerId: string): string {
  const key = providerKey(providerId);
  return key === 'codex' || key === 'claude' ? 'Sign in again' : 'Update credentials';
}

/**
 * The recovery actions on a card: an optional "Retry now" trigger when a
 * scheduled retry time has arrived, re-enter this provider's credential, or
 * remove it outright. They carry their own `data-action`, so a tap routes to
 * the right handler and never bubbles into the expand toggle.
 */
export function renderCardActions(
  providerId: string,
  accountName = cardAccountName({ provider_id: providerId, display_name: '' }),
  retryNow = false,
): Html {
  const label = credentialActionLabel(providerId);
  return html`
    <div class="card-actions">
      ${retryNow ? html`
        <button
          type="button"
          class="btn btn-primary btn-sm card-action"
          data-action="refresh"
          aria-label="Retry ${accountName} now"
        >
          Retry now
        </button>
      ` : null}
      <button
        type="button"
        class="btn btn-secondary btn-sm card-action"
        data-action="update-credentials"
        data-provider="${providerId}"
        aria-label="${label} for ${accountName}"
      >
        ${label}
      </button>
      <button
        type="button"
        class="btn btn-danger btn-sm card-action"
        data-action="remove-provider"
        data-provider="${providerId}"
        aria-label="Remove ${accountName}"
      >
        Remove
      </button>
    </div>
  `;
}

/** Cloud labels use a middle dot. The native Mac sync uses an em dash. */
function accountLabelParts(snapshot: Pick<Snapshot, 'provider_id' | 'display_name'>): string[] {
  return providerDisplayName(snapshot.provider_id, snapshot.display_name).split(/ (?:·|—) (.*)/s, 2);
}

export function accountTag(snapshot: Pick<Snapshot, 'provider_id' | 'display_name'>): string | null {
  const tag = accountLabelParts(snapshot)[1]?.trim();
  if (tag) return tag;
  const slug = accountSlug(snapshot.provider_id);
  return slug ? prettyProvider(slug) : null;
}

/**
 * A card's base name for a multi-account provider: "OpenAI API" for
 * `openai:work` / "OpenAI API · Work", so the tag reads separately from the name.
 */
export function baseCardName(snapshot: Pick<Snapshot, 'provider_id' | 'display_name'>): string {
  return accountLabelParts(snapshot)[0]?.trim() || brandFor(snapshot.provider_id).name;
}

export function cardAccountName(snapshot: Pick<Snapshot, 'provider_id' | 'display_name'>): string {
  return [baseCardName(snapshot), accountTag(snapshot)].filter(Boolean).join(' ');
}

/**
 * Readiness the card face may state without guessing. "usable" comes from a
 * successful reading with quota left; "exhausted" from a real zero; every
 * unmeasured or retained case stays "unknown" rather than borrowing a label.
 */
export type Readiness = 'usable' | 'exhausted' | 'unknown';

export interface ProviderCardOptions {
  note?: string | null;
  visiblePools?: QuotaPool[];
  hiddenPools?: HiddenPoolSummary[];
}

function snapshotObservedAt(snapshot: Snapshot): string | null | undefined {
  // Legacy errors record when the fetch failed, which cannot date a retained value.
  return snapshot.last_success_at === undefined && snapshot.status !== 'error'
    ? snapshot.updated_at
    : snapshot.last_success_at;
}

/** Provider-verified account email embedded by the collector, when valid. */
export function verifiedSnapshotEmail(snapshot: Snapshot): string | null {
  const email = detailString(parsedDetails(snapshot), 'account_email');
  return email && validEmail(email) ? email : null;
}

export function readiness(snapshot: Snapshot, pct: number | null, offline = false): Readiness {
  /* A typed figure is neither a usable nor an exhausted measurement; it stays
     unknown so it can never rank beside a live quota reading. */
  if (manualProvenance(snapshot)) return 'unknown';
  if (offline || snapshot.status !== 'ok' || snapshot.last_success_at === null) return 'unknown';
  const pools = quotaPools(snapshot);
  if (pools.length > 0) {
    return pools.some((pool) => {
      const active = pool.windows.filter((win) => !win.disabled && win.remaining_percent !== null);
      return active.length > 0 && active.every((win) => win.remaining_percent! > 0);
    })
      ? 'usable'
      : 'exhausted';
  }
  if (pct === null) return 'unknown';
  return pct > 0 ? 'usable' : 'exhausted';
}

/**
 * A server-directed "try again at" for a rate-limited or quota-limited reading
 * (`details_json.retry_at`), or null. Unlike the ordinary stale age, this is a
 * scheduled retry the worker will honour, so the card can say when.
 */
export function cardRetryAt(snapshot: Snapshot): string | null {
  const retry = detailString(parsedDetails(snapshot), 'retry_at');
  return retry && Number.isFinite(Date.parse(retry)) ? retry : null;
}

/** Which limit an errored reading hit: throttle vs quota, for the card's words. */
export function cardLimitKind(snapshot: Snapshot): 'throttled' | 'quota' | null {
  if (snapshot.status !== 'error') return null;
  const kind = detailString(parsedDetails(snapshot), 'rate_limited');
  return kind === 'quota' || kind === 'throttled' ? kind : null;
}

/**
 * The observation stamp for a card. A current reading says "measured X ago";
 * a failed or cached one is explicitly historical, because its age is what
 * makes it trustworthy or not.
 */
export function cardObservation(snapshot: Snapshot, offline = false): string {
  const manual = manualProvenance(snapshot);
  const historical = offline || snapshot.status !== 'ok';
  const observedAt = snapshotObservedAt(snapshot);
  /* A manual plan was typed, not measured: "Reported" and its own report time,
     never "Measured" and never the cron's re-read time. */
  if (manual) {
    const age = relativeTime(manual.reportedAt ?? observedAt);
    return age === 'Never' ? 'Reported by you' : `Reported ${age}`;
  }
  const age = relativeTime(observedAt);
  if (age === 'Never') return snapshot.last_success_at !== null ? 'Unverified · age unknown' : 'No reading';
  return historical ? `Last known · ${age}` : `Measured ${age}`;
}

export function cardTimeLabels(snapshot: Snapshot, offline = false) {
  const observation = cardObservation(snapshot, offline);
  const observedAt = snapshotObservedAt(snapshot);
  const historical = offline || snapshot.status !== 'ok';
  // A historical reading cannot count down to now: its reset is relative to
  // the reading, and only the exact moment is offered as a tooltip.
  const reset = historical
    ? resetDisparity(snapshot.reset_at, observedAt) ?? resetLine(snapshot.reset_at) ?? 'No reset'
    : resetLine(snapshot.reset_at) ?? 'No reset';
  return { reset, observation };
}

/**
 * The footer's retry line for a worker-scheduled limit: "Retrying in 9m" while
 * it waits, "Retry now" once the moment arrives, and "Retry scheduled" when the
 * persisted hint is unreadable. Null for any other card, so an ordinary stale
 * reading keeps its plain reset/observation footer.
 */
export function cardRetryLine(snapshot: Snapshot, now = Date.now()): string | null {
  const retryAt = cardRetryAt(snapshot);
  if (!retryAt) return null;
  const delta = Date.parse(retryAt) - now;
  if (delta <= 0) return 'Retry now';
  const minutes = Math.max(1, Math.ceil(delta / 60_000));
  return minutes >= 24 * 60 ? `Retry in ${Math.ceil(minutes / 1440)}d` : `Retrying in ${minutes}m`;
}

/** Only snapshots with a real, current measured window may speak of a limit. */
function hasMeasuredWindow(snapshot: Snapshot, pct: number | null, readinessState: Readiness): boolean {
  return readinessState === 'usable' && pct !== null && snapshot.measurement_kind === 'quota';
}

export function renderProviderCard(
  snapshot: Snapshot, index: number, openDetails: boolean, offline = false,
  tags: readonly string[] = [], grouped = false, email: string | null = null,
  cardOptions?: ProviderCardOptions,
): Html {
  const brand = cardBrand(snapshot);
  const key = providerKey(snapshot.provider_id);
  const name = baseCardName(snapshot);
  const tag = accountTag(snapshot);
  const accountName = cardAccountName(snapshot);
  const retained = offline || snapshot.status !== 'ok';
  const hasReading = snapshot.last_success_at !== null;
  const pct = hasReading ? remainingPercent(snapshot) : null;
  const rawPools = hasReading ? quotaPools(snapshot) : [];
  const pools = cardOptions?.visiblePools ?? rawPools;
  const note = cardOptions?.note?.trim() || null;
  const displayEmail = email ?? verifiedSnapshotEmail(snapshot);
  const observedAt = snapshotObservedAt(snapshot);
  const panelId = `provider-details-${index}`;
  const state = readiness(snapshot, pct, offline);
  const hero = hasReading ? heroValue(snapshot, pct) : null;
  const metric = hasReading ? metricValue(snapshot, pct) : null;
  const amount = metric ? html`<span class="hero metric">${metric}</span>` : null;
  /* The pill earns its place only when it names something the card does not
     already say. "Claude" on a Claude card is repetition, not a tier. */
  const tier = tierLabel(snapshot);
  const tierRedundant = tier.trim().toLowerCase() === name.trim().toLowerCase();
  const { reset, observation } = cardTimeLabels(snapshot, offline);
  const retry = cardRetryLine(snapshot);
  const retryReady = snapshot.status === 'error' && retry === 'Retry now';
  const retryFoot = retry === 'Retry now' ? 'Retry ready' : retry;
  const retryAt = cardRetryAt(snapshot);
  const retryAbsolute = retryAt ? resetAbsolute(retryAt) : null;
  const limitKind = cardLimitKind(snapshot);
  const error = cardError(snapshot);
  const windowed = hasMeasuredWindow(snapshot, pct, state);
  // When the big number is money, its label must be a money label: a plan's
  // window name would caption a dollar figure with a quota it does not describe.
  // A percent metric earns its window label only while there is live quota to
  // spend; an exhausted or retained card states the spend left, not a budget.
  const windowLabel = limitLabel(snapshot);
  const moneyMetric = snapshot.remaining_usd !== null || (snapshot.measurement_kind === 'configured' && snapshot.limit_usd !== null);
  const barLabel = windowed && !moneyMetric && windowLabel !== 'Remaining' ? windowLabel : metricLabel(snapshot, pct, retained);
  const resetTitle = resetAbsolute(snapshot.reset_at);

  const footItems: Html[] = [];
  if (!pools.length) {
    footItems.push(html`<span class="foot-item" data-card-reset${attr(resetTitle && ` title="${resetTitle}"`)}>${reset}</span>`);
  }
  if (retryFoot) {
    footItems.push(html`<span class="foot-item" data-card-retry>${retryFoot}</span>`);
  }
  if (!retained || pools.length) {
    footItems.push(html`<span class="${retained ? 'foot-item reading-age' : 'foot-item'}" data-card-observation>${observation}</span>`);
  }

  return html`
    <article
      class="card provider"
      data-status="${snapshot.status}"
      data-provider="${key}"
      data-readiness="${state}"
      ${attr(retained && 'data-retained')}${attr(offline && 'data-offline')}
      style="--accent:${brand.accent}"
      aria-labelledby="provider-name-${index}"
    >
      <button
        type="button"
        class="provider-hit"
        data-action="toggle-details"
        data-provider="${snapshot.provider_id}"
        aria-expanded="${openDetails ? 'true' : 'false'}"
        aria-controls="${panelId}"
      >
        <span class="provider-head">
          <span class="provider-badge" data-brand="${key}" aria-hidden="true">${providerMark(key, 20)}</span>
          <span class="provider-title" id="provider-name-${index}">
            <span class="provider-name">${name}</span>
            ${tag || grouped ? html`<span class="account-tag">${tag ?? 'Default account'}</span>` : null}
            ${displayEmail ? html`<span class="account-email" data-account-email>${displayEmail}</span>` : null}
          </span>
          ${
            /* Only an unverified status is worth a word; "Live" is the default.
               A scheduled retry reads "Limited" so throttling is told apart
               from an ordinary stale reading of unknown cause. */
            snapshot.status === 'ok'
              ? null
              : html`<span class="status-tag" data-status="${snapshot.status}"${attr(limitKind && ` data-limit="${limitKind}"`)}>${
                  limitKind ? 'Limited' : snapshot.status === 'error' ? 'Error' : 'Stale'}</span>`
          }
          ${tierRedundant ? null : html`<span class="tier-pill">${tier}</span>`}
        </span>

        ${tags.length ? html`<span class="dashboard-tags">
          ${tags.map(item => html`<span>${item}</span>`)}
        </span>` : null}
        ${note ? html`<span class="account-note" data-account-note>${note}</span>` : null}

        ${
          pools.length
            ? html`<span class="quota-pools">
                ${pools.map((pool) => html`
                  <span class="quota-pool"${attrValue('style', pool.accent ? `--pool-accent:${pool.accent}` : null)}>
                    ${pool.name ? html`<span class="quota-pool-head">${pool.name}</span>` : null}
                    ${pool.windows.map((win) => {
                      const winReset = win.reset_at
                        ? (retained ? resetDisparity(win.reset_at, observedAt) ?? resetLine(win.reset_at) : resetLine(win.reset_at))
                        : null;
                      const winResetTitle = resetAbsolute(win.reset_at);
                      const valueText = win.disabled ? 'Disabled' : `${percent(win.remaining_percent)} left`;
                      const pctValue = win.disabled ? 0 : (win.remaining_percent ?? 0);
                      const ariaText = win.disabled
                        ? 'Disabled while weekly limit is exhausted'
                        : `${retained ? 'Previously reported, ' : ''}${percent(win.remaining_percent)} remaining${winReset ? `, ${winReset.toLowerCase()}` : ''}`;
                      const progressLabel = pool.name
                        ? `${accountName} ${pool.name} ${win.label.toLowerCase()}`
                        : `${accountName} ${win.label.toLowerCase()}`;
                      return html`
                        <span class="quota-window"${attr(win.disabled && 'data-disabled')}>
                          <span class="quota-window-row">
                            <span class="quota-window-label">${win.label}</span>
                            <span class="quota-window-meta">
                              ${winReset ? html`<span class="quota-window-reset"${attrValue('title', winResetTitle)}>${winReset}</span>` : null}
                              <span class="quota-window-value">${valueText}</span>
                            </span>
                          </span>
                          <span
                            class="bar bar-pool"
                            role="progressbar"
                            aria-label="${progressLabel}"
                            aria-valuemin="0"
                            aria-valuemax="100"
                            aria-valuenow="${pctValue}"
                            aria-valuetext="${ariaText}"
                          >
                            <span class="bar-fill" style="width:${pctValue}%"></span>
                          </span>
                        </span>
                      `;
                    })}
                  </span>
                `)}
              </span>`
            : html`<span class="limit-row">
                <span class="limit-label">${barLabel}</span>
                ${retained
                  ? html`<span class="retained-metric">
                      <span class="reading-age" data-card-observation>${observation}</span>
                      ${amount}
                    </span>`
                  : amount ?? html`<span class="hero metric hero-muted" aria-hidden="true">—</span>`}
              </span>`
        }

        ${
          error
            ? html`
                <span class="card-error">
                  ${icons.warning()}<span class="card-error-text">${error}</span>
                </span>
              `
            : null
        }

        ${
          !rawPools.length && pct !== null
            ? html`
                <span
                  class="bar"
                  role="progressbar"
                  aria-label="${accountName} ${barLabel.toLowerCase()}"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-valuenow="${pct}"
                  aria-valuetext="${retained ? 'Previously reported, ' : ''}${percent(pct)} remaining"
                >
                  <span class="bar-fill" style="width:${pct}%"></span>
                </span>
              `
            : null
        }

        <span class="card-foot">
          ${footItems.map((item, i) =>
            i === 0 ? item : html`<span class="foot-sep" aria-hidden="true">·</span>${item}`,
          )}
        </span>
      </button>
      ${snapshot.status === 'error' ? html`<div class="card-actions error-actions">${renderCardActions(snapshot.provider_id, accountName, retryReady)}</div>` : null}
      <div class="details" id="${panelId}" ${attr(!openDetails && 'hidden')}>
         ${openDetails ? html`<dl>
                  <dt>Category</dt><dd>${categoryLabel(categoryForProvider(snapshot.provider_id))}</dd>
                  ${
                    cardOptions?.hiddenPools?.length
                      ? html`<dt>Hidden models</dt><dd>${cardOptions.hiddenPools.map(item => {
                          if (item.reason === 'manual') return `${item.name} (hidden)`;
                          const winReset = item.resetAt ? resetLine(item.resetAt) : null;
                          return winReset && winReset !== 'Resets now'
                            ? `${item.name} (${winReset.toLowerCase()})`
                            : `${item.name} (exhausted)`;
                        }).join(', ')}</dd>`
                      : null
                  }
                  ${
                    snapshot.status === 'error'
                      ? html`<dt>Status</dt><dd>${icons.warning()}${limitKind === 'quota' ? 'Quota limit' : limitKind === 'throttled' ? 'Rate limited' : 'Error'}</dd>`
                      : null
                  }
                  ${retryAbsolute ? html`<dt>Next attempt</dt><dd>${retryAbsolute}</dd>` : null}
                  ${
                    hasReading && snapshot.limit_usd !== null
                      ? html`<dt>Limit</dt><dd>${money(snapshot.limit_usd)}</dd>`
                      : null
                  }
                  ${cardDetailRows(snapshot).map((row) => html`<dt>${row.key}</dt><dd>${row.value}</dd>`)}
                  ${
                    hero && hero !== metric
                      ? html`<dt>Remaining</dt><dd>${hero}</dd>`
                      : null
                  }
                </dl>
                <div class="card-organize">
                  <form data-form="card-meta" data-account-id="${snapshot.provider_id}" class="card-meta-form">
                    <label class="card-meta-field">
                      <span>Tags<span class="sr-only"> for ${accountName}</span></span>
                      <input class="input" type="text" name="tags" value="${tags.join(', ')}" maxlength="280" placeholder="Work, Personal" autocomplete="off">
                    </label>
                    <label class="card-meta-field">
                      <span>Note<span class="sr-only"> for ${accountName}</span></span>
                      <input class="input" type="text" name="note" value="${note ?? ''}" maxlength="280" placeholder="Add a short note" autocomplete="off">
                    </label>
                    <button class="btn btn-secondary btn-sm" aria-label="Save tags and note for ${accountName}">Save</button>
                  </form>
                  <div class="card-quick-hide">
                    <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-hide-account"
                      data-provider="${snapshot.provider_id}" aria-label="Hide ${accountName}">Hide account</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-hide-brand"
                      data-brand="${brandId(snapshot.provider_id)}" aria-label="Hide all ${brand.name} accounts">Hide ${brand.name}</button>
                    ${pools.filter(pool => pool.name).map(pool => html`
                      <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-hide-model"
                        data-model="${modelKey(pool.name)}" aria-label="Hide model ${pool.name}">Hide ${pool.name}</button>
                    `)}
                    ${(cardOptions?.hiddenPools ?? []).filter(item => item.reason === 'manual').map(item => html`
                      <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-hide-model"
                        data-model="${item.key}" aria-label="Show model ${item.name}">Show ${item.name}</button>
                    `)}
                  </div>
                </div>
                ${snapshot.status === 'error' ? null : renderCardActions(snapshot.provider_id, accountName, false)}` : null}
      </div>
    </article>
  `;
}

/**
 * Which account a provider card shows. The user's last choice wins; otherwise
 * the first account in the saved order, which is the order they arranged when
 * they moved an account above its default. Only an untouched group falls back
 * to its base account (`apify`, not `apify:work`), and either way a poll that
 * re-sorts the rows never changes which account is on the card.
 */
export function activeAccountIndex(
  group: ProviderGroup, active: ReadonlyMap<string, string>, order: readonly string[] = [],
): number {
  const chosen = group.accounts.findIndex(row => row.provider_id === active.get(group.id));
  if (chosen >= 0) return chosen;
  /* A group the user arranged opens on its first arranged account. */
  if (order.some(id => group.accounts.some(row => row.provider_id === id))) return 0;
  const base = group.accounts.findIndex(row => row.provider_id === group.id);
  return base >= 0 ? base : 0;
}

/**
 * The carousel controls under a grouped card. The tick rail shows every
 * sibling and where the card is; two native buttons step back and forward, so
 * the gesture has a full keyboard path in both directions. The form's label
 * carries "2 of 2" (the visible marks are decorative), and each button names
 * its provider, so two grouped cards never announce the same control.
 */
export function renderProviderGroup(
  group: ProviderGroup, index: number, open: Set<string>, offline: boolean,
  layout: DashboardLayout, active: ReadonlyMap<string, string>, emails: AccountEmails = {},
  now = Date.now(),
): Html {
  const position = activeAccountIndex(group, active, layout.accounts);
  const row = group.accounts[position];
  const grouped = group.accounts.length > 1;
  const name = baseCardName(row);
  const total = group.accounts.length;
  const poolsResult = visiblePoolsForSnapshot(row, layout, now);
  const cardOptions: ProviderCardOptions = {
    note: layout.notes?.[row.provider_id] ?? null,
    ...(poolsResult.hidden.length ? { visiblePools: poolsResult.visible, hiddenPools: poolsResult.hidden } : {}),
  };
  return html`<div role="listitem" class="dashboard-provider" data-group-id="${group.id}"
    data-active-account="${row.provider_id}"${attr(grouped && 'data-grouped')}>
    ${renderProviderCard(row, index, open.has(row.provider_id), offline, layout.tags[row.provider_id], grouped, emails[row.provider_id] ?? null, cardOptions)}
    ${grouped ? html`<form class="account-carousel" data-form="account-carousel" data-group-id="${group.id}"
      aria-label="${name} accounts, ${position + 1} of ${total}">
      <span class="account-ticks" aria-hidden="true" data-position="${position}">
        ${group.accounts.map((_, tick) => html`<span class="account-tick"${attr(tick === position && 'data-current')}></span>`)}
      </span>
      <span class="account-steps">
        <button class="account-step" name="step" value="-1" aria-label="Previous ${name} account">Previous</button>
        <button class="account-step" name="step" value="1" aria-label="Next ${name} account">Next</button>
      </span>
    </form>` : null}
  </div>`;
}

/**
 * Which slides a tag filter shows. A saved tag applies per account, so under an
 * active tag each group keeps only the accounts carrying it — the card on
 * screen is always a matching slide, never a sibling the tag would hide. Group
 * and account order is preserved exactly as arranged; an empty group drops out.
 */
export function groupsForTag<T extends { id: string; accounts: readonly Snapshot[] }>(
  groups: readonly T[], tag: string | null, layout: DashboardLayout,
): T[] {
  if (!tag) return [...groups];
  const key = tagKey(tag);
  return groups.flatMap(group => {
    const accounts = group.accounts.filter(row => (layout.tags[row.provider_id] ?? []).some(item => tagKey(item) === key));
    return accounts.length ? [{ ...group, accounts }] : [];
  });
}

/**
 * The dashboard's tag row and card list, for a full render and for the
 * in-place refresh after a chip is pressed. Each part pairs a selector with
 * the markup that replaces it, so the update never restates the whole screen.
 */
export function dashboardFilterParts(
  snapshots: Snapshot[], open: Set<string>, offline: boolean,
  layout: DashboardLayout, active: ReadonlyMap<string, string>, filter: string | null,
  emails: AccountEmails = {}, organizeOpen = false, now = Date.now(),
): { selector: string; value: string }[] {
  if (snapshots.length === 0) return [];
  const parts: { selector: string; value: string }[] = [];
  const row = renderTagFilter(layout, filter);
  if (row.value) parts.push({ selector: '.tag-filter', value: row.value });
  parts.push({
    selector: '.grid[role="list"]',
    value: renderProviderList(snapshots, open, offline, layout, active, filter, emails, now, organizeOpen).value,
  });
  return parts;
}

export function renderProviderList(
  snapshots: Snapshot[], open: Set<string>, offline = false,
  layout = readDashboardLayout(null), active: ReadonlyMap<string, string> = new Map(),
  filter: string | null = null, emails: AccountEmails = {},
  now = Date.now(), organizeOpen = false,
): Html {
  if (snapshots.length === 0) return renderEmptyDashboard();
  const view = resolveDashboardView(snapshots, layout, now, filter);
  if (view.groups.length === 0) {
    return html`<div class="grid" role="list">
      <div class="tag-empty" role="listitem">
        ${renderEmptyViewState(view, layout, organizeOpen)}
      </div>
    </div>`;
  }
  return html`<div class="grid" role="list">
    ${view.groups.map((group, index) => renderProviderGroup(group, index, open, offline, layout, active, emails, now))}
  </div>`;
}
