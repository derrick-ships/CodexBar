import { validEmail, type AccountEmails } from '../../lib/account-emails';
import { providerGroups, readDashboardLayout, type DashboardLayout, type ProviderGroup } from '../../lib/dashboard-layout';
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
import type { Snapshot } from '../../lib/types';
import { renderEmptyDashboard } from './templates';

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

function prettifyKey(key: string): string {
  const spaced = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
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

function clampPercent(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

export function remainingPercent(snapshot: Snapshot): number | null {
  const explicit = clampPercent(snapshot.remaining_percent);
  if (explicit !== null) return explicit;
  if (snapshot.remaining_usd !== null && snapshot.limit_usd !== null && snapshot.limit_usd > 0) {
    return clampPercent((100 * snapshot.remaining_usd) / snapshot.limit_usd);
  }
  return null;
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
  if (snapshot.measurement_kind === 'credits' && typeof details?.remaining_credits === 'number') {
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
  const windowName = detailString(parsedDetails(snapshot), 'window');
  if (snapshot.measurement_kind === 'configured') return snapshot.limit_usd !== null ? 'Configured budget' : 'Configuration';
  if (snapshot.measurement_kind === 'budget_headroom') return snapshot.remaining_usd !== null ? 'Budget remaining' : 'Spending';
  if (snapshot.measurement_kind === 'balance') return 'Balance';
  /* Money above the bar: name the money, never a quota window it does not show. */
  if (snapshot.remaining_usd !== null || snapshot.limit_usd !== null) {
    return snapshot.remaining_usd !== null && pct !== null && !retained ? `${percent(pct)} left` : 'Remaining';
  }
  if (windowName) return windowName;
  return limitLabel(snapshot);
}

function parsedDetails(snapshot: Snapshot): Record<string, unknown> | null {
  if (!snapshot.details_json) return null;
  try {
    const parsed: unknown = JSON.parse(snapshot.details_json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function detailString(details: Record<string, unknown> | null, key: string): string | null {
  const value = details?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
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
  const label = snapshot.primary_label?.trim();
  if (snapshot.measurement_kind === 'quota' && label && !label.includes('%')) return label;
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
 * The two recovery actions on a card: re-enter this provider's credential, or
 * remove it outright. They carry their own `data-action`, so a tap routes to
 * the credential/remove handler and never bubbles into the expand toggle.
 */
export function renderCardActions(providerId: string, accountName = cardAccountName({ provider_id: providerId, display_name: '' })): Html {
  const label = credentialActionLabel(providerId);
  return html`
    <div class="card-actions">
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

/**
 * Provenance for a manually reported plan: no request was made, so nothing on
 * the card may present the figure as a fresh measurement. `reported_at` is the
 * user's own edit time when the worker kept it; legacy rows may carry none.
 */
export function manualProvenance(snapshot: Snapshot): { reportedAt: string | null } | null {
  const details = parsedDetails(snapshot);
  if (details?.manual !== true && details?.source !== 'manual') return null;
  const reportedAt = detailString(details, 'reported_at');
  return { reportedAt: reportedAt && Number.isFinite(Date.parse(reportedAt)) ? reportedAt : null };
}

export interface QuotaWindow {
  id: string | null;
  label: string;
  remaining_percent: number | null;
  reset_at: string | null;
  disabled: boolean;
}

export interface QuotaPool {
  name: string;
  accent: string | null;
  windows: QuotaWindow[];
}

function snapshotObservedAt(snapshot: Snapshot): string | null | undefined {
  // Legacy errors record when the fetch failed, which cannot date a retained value.
  return snapshot.last_success_at === undefined && snapshot.status !== 'error'
    ? snapshot.updated_at
    : snapshot.last_success_at;
}

const POOL_WINDOW_META: Record<string, { order: number; label: string }> = {
  '5h': { order: 0, label: '5-hour' },
  session: { order: 0, label: '5-hour' },
  weekly: { order: 1, label: 'Weekly' },
  monthly: { order: 2, label: 'Monthly' },
};

/**
 * Grouped quota pools (for example Antigravity's Gemini vs Claude/GPT limits)
 * parsed from `details_json.groups`. Only activates when multiple pools or
 * windows are reported so single-window plans keep the compact single bar.
 */
export function quotaPools(snapshot: Snapshot): QuotaPool[] {
  if (snapshot.measurement_kind !== 'quota' && (snapshot.remaining_usd !== null || snapshot.limit_usd !== null)) {
    return [];
  }
  const rawGroups = parsedDetails(snapshot)?.groups;
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) return [];

  const grouped = new Map<string, Array<QuotaWindow & { order: number }>>();
  for (const item of rawGroups) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const groupName = typeof rec.group === 'string' ? rec.group.trim() : '';
    if (!groupName) continue;
    const disabled = rec.disabled === true;
    const remaining = disabled
      ? null
      : clampPercent(typeof rec.remaining_percent === 'number' && Number.isFinite(rec.remaining_percent) ? rec.remaining_percent : null);
    if (!disabled && remaining === null) continue;
    const rawReset = typeof rec.reset_at === 'string' ? rec.reset_at.trim() : '';
    const resetMs = rawReset ? Date.parse(rawReset) : NaN;
    const reset_at = Number.isFinite(resetMs) && resetMs > 0 ? rawReset : null;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : null;
    const rawWindow = typeof rec.window === 'string' ? rec.window.trim() : '';
    const meta = POOL_WINDOW_META[rawWindow.toLowerCase()];
    const list = grouped.get(groupName) ?? [];
    list.push({
      id,
      label: meta?.label ?? prettifyKey(rawWindow || 'Quota'),
      remaining_percent: remaining,
      reset_at,
      disabled,
      order: meta?.order ?? 3,
    });
    if (!grouped.has(groupName)) grouped.set(groupName, list);
  }

  const pools: QuotaPool[] = [];
  let totalWindows = 0;
  for (const [name, list] of grouped) {
    const windows = [...list]
      .sort((a, b) => a.order - b.order)
      .map(({ order: _order, ...win }) => win);
    totalWindows += windows.length;
    const accent =
      windows.some((win) => win.id?.startsWith('gemini-')) || /gemini|google/i.test(name)
        ? '#4285F4'
        : windows.some((win) => win.id?.startsWith('3p-')) || /claude|anthropic/i.test(name)
          ? '#D97757'
          : null;
    pools.push({ name, accent, windows });
  }
  return pools.length >= 2 || totalWindows >= 2 ? pools : [];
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
): Html {
  const brand = cardBrand(snapshot);
  const key = providerKey(snapshot.provider_id);
  const name = baseCardName(snapshot);
  const tag = accountTag(snapshot);
  const accountName = cardAccountName(snapshot);
  const retained = offline || snapshot.status !== 'ok';
  const hasReading = snapshot.last_success_at !== null;
  const pct = hasReading ? remainingPercent(snapshot) : null;
  const pools = hasReading ? quotaPools(snapshot) : [];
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
  if (retry) {
    footItems.push(html`<span class="foot-item" data-card-retry>${retry}</span>`);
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

        ${
          pools.length
            ? html`<span class="quota-pools">
                ${pools.map((pool) => html`
                  <span class="quota-pool"${attrValue('style', pool.accent ? `--pool-accent:${pool.accent}` : null)}>
                    <span class="quota-pool-head">${pool.name}</span>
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
                            aria-label="${accountName} ${pool.name} ${win.label.toLowerCase()}"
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
          !pools.length && pct !== null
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
      ${snapshot.status === 'error' ? html`<div class="card-actions error-actions">${renderCardActions(snapshot.provider_id, accountName)}</div>` : null}
      <div class="details" id="${panelId}" ${attr(!openDetails && 'hidden')}>
         ${openDetails ? html`<dl>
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
                  ${detailRows(snapshot.details_json)
                    .filter((row) => !pools.length || (row.key !== 'Groups' && row.key !== 'Account email'))
                    .map((row) => html`<dt>${row.key}</dt><dd>${row.value}</dd>`)}
                  ${
                    hero && hero !== metric
                      ? html`<dt>Remaining</dt><dd>${hero}</dd>`
                      : null
                  }
                </dl>
                ${snapshot.status === 'error' ? null : renderCardActions(snapshot.provider_id, accountName)}` : null}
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
): Html {
  const position = activeAccountIndex(group, active, layout.accounts);
  const row = group.accounts[position];
  const grouped = group.accounts.length > 1;
  const name = baseCardName(row);
  const total = group.accounts.length;
  return html`<div role="listitem" class="dashboard-provider" data-group-id="${group.id}"
    data-active-account="${row.provider_id}"${attr(grouped && 'data-grouped')}>
    ${renderProviderCard(row, index, open.has(row.provider_id), offline, layout.tags[row.provider_id], grouped, emails[row.provider_id] ?? null)}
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
 * The identity of a tag for comparison: case and surrounding space folded, so
 * "Client A" and "client a" are the same chip and the same filter.
 */
export function tagKey(tag: string): string {
  return tag.trim().toLowerCase();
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

/** Tags actually in use, de-duplicated case-insensitively, sorted for scanning. */
export function usedTags(layout: DashboardLayout): string[] {
  const seen = new Map<string, string>();
  for (const tags of Object.values(layout.tags)) {
    for (const tag of tags) {
      const key = tagKey(tag);
      if (!seen.has(key)) seen.set(key, tag.trim());
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function renderTagFilter(layout: DashboardLayout, selected: string | null): Html {
  const tags = usedTags(layout);
  if (!tags.length) return html``;
  /* A group of two-state chips: selecting one shades it and pressing the
     selected chip returns to All, so only one tag is ever active. Pressed
     state folds case, so a chip and its filter never disagree over casing. */
  const active = selected === null ? null : tagKey(selected);
  return html`<div class="tag-filter" role="group" aria-label="Filter accounts by tag">
    ${tags.map(tag => html`<button type="button" class="tag-chip" data-action="filter-tag" data-tag="${tag}"
      aria-pressed="${active !== null && tagKey(tag) === active ? 'true' : 'false'}">${tag}</button>`)}
    ${selected ? html`<button type="button" class="tag-chip tag-chip-all" data-action="filter-tag" data-tag=""
      aria-pressed="false">All</button>` : null}
  </div>`;
}

/**
 * The dashboard's tag row and card list, for a full render and for the
 * in-place refresh after a chip is pressed. Each part pairs a selector with
 * the markup that replaces it, so the update never restates the whole screen.
 */
export function dashboardFilterParts(
  snapshots: Snapshot[], open: Set<string>, offline: boolean,
  layout: DashboardLayout, active: ReadonlyMap<string, string>, filter: string | null,
  emails: AccountEmails = {},
): { selector: string; value: string }[] {
  if (snapshots.length === 0) return [];
  const parts: { selector: string; value: string }[] = [];
  const row = renderTagFilter(layout, filter);
  if (row.value) parts.push({ selector: '.tag-filter', value: row.value });
  parts.push({
    selector: '.grid[role="list"]',
    value: renderProviderList(snapshots, open, offline, layout, active, filter, emails).value,
  });
  return parts;
}

export function renderProviderList(
  snapshots: Snapshot[], open: Set<string>, offline = false,
  layout = readDashboardLayout(null), active: ReadonlyMap<string, string> = new Map(),
  filter: string | null = null, emails: AccountEmails = {},
): Html {
  if (snapshots.length === 0) return renderEmptyDashboard();
  const groups = groupsForTag(providerGroups(snapshots, layout), filter, layout);
  if (groups.length === 0) {
    return html`<div class="grid" role="list">
      <div class="tag-empty" role="listitem">
        <p class="hint">No shown account is tagged ${filter}.</p>
        ${renderTagFilter(layout, filter)}
      </div>
    </div>`;
  }
  return html`<div class="grid" role="list">
    ${groups.map((group, index) => renderProviderGroup(group, index, open, offline, layout, active, emails))}
  </div>`;
}
