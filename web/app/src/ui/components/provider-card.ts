import { providerGroups, readDashboardLayout, type DashboardLayout, type ProviderGroup } from '../../lib/dashboard-layout';
import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { absoluteTime, money, percent, prettyProvider, relativeTime, resetLine, updatedAgo } from '../../lib/format';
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

function statusText(status: Snapshot['status']): string {
  if (status === 'error') return 'Error';
  if (status === 'stale') return 'Stale';
  return 'Live';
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
 * The left-hand label. A named window ("Weekly limit") still wins; otherwise a
 * credit card with a percent names the share left beside the dollar amount, so
 * the card shows both figures at once.
 */
function metricLabel(snapshot: Snapshot, pct: number | null, retained: boolean): string {
  const windowName = detailString(parsedDetails(snapshot), 'window');
  if (snapshot.measurement_kind === 'configured') return snapshot.limit_usd !== null ? 'Configured budget' : 'Configuration';
  if (snapshot.measurement_kind === 'budget_headroom') return snapshot.remaining_usd !== null ? 'Budget remaining' : 'Spending';
  if (snapshot.measurement_kind === 'balance') return 'Balance';
  if (windowName) return windowName;
  if (snapshot.remaining_usd !== null && pct !== null) return retained ? 'Remaining' : `${percent(pct)} left`;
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

export function cardTimeLabels(snapshot: Snapshot, offline = false) {
  const historical = offline || snapshot.status !== 'ok';
  // Legacy errors record when the fetch failed, which cannot date a retained value.
  const observedAt = snapshot.last_success_at === undefined && snapshot.status !== 'error'
    ? snapshot.updated_at : snapshot.last_success_at;
  const age = relativeTime(observedAt);
  let observation = 'No successful reading';
  if (age !== 'Never') observation = historical ? `Last known · ${age}` : updatedAgo(observedAt);
  else if (snapshot.last_success_at !== null) observation = 'Unverified · age unknown';

  let reset = resetLine(snapshot.reset_at) ?? 'No reset';
  if (historical && snapshot.reset_at && Number.isFinite(Date.parse(snapshot.reset_at))) {
    reset = `Scheduled reset · ${absoluteTime(snapshot.reset_at)}`;
  }
  return { reset, observation };
}

export function renderProviderCard(
  snapshot: Snapshot, index: number, openDetails: boolean, offline = false,
  tags: readonly string[] = [], grouped = false,
): Html {
  const brand = cardBrand(snapshot);
  const key = providerKey(snapshot.provider_id);
  const name = baseCardName(snapshot);
  const tag = accountTag(snapshot);
  const accountName = cardAccountName(snapshot);
  const retained = offline || snapshot.status !== 'ok';
  const hasReading = snapshot.last_success_at !== null;
  const pct = hasReading ? remainingPercent(snapshot) : null;
  const panelId = `provider-details-${index}`;
  const hero = hasReading ? heroValue(snapshot, pct) : null;
  const metric = hasReading ? metricValue(snapshot, pct) : null;
  const amount = metric ? html`<span class="hero metric">${metric}</span>` : null;
  const tier = tierLabel(snapshot);
  const limit = metricLabel(snapshot, pct, retained);
  const { reset, observation } = cardTimeLabels(snapshot, offline);
  const error = cardError(snapshot);

  return html`
    <article
      class="card provider"
      data-status="${snapshot.status}"
      data-provider="${key}"
      ${attr(retained && 'data-retained')}${attr(offline && 'data-offline')}
      style="--accent:${brand.accent}"
      aria-labelledby="provider-name-${index}"
    >
      <div class="provider-glow" aria-hidden="true"></div>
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
          </span>
          ${
            snapshot.status === 'ok'
              ? null
              : html`<span class="status-tag" data-status="${snapshot.status}" title="${statusText(
                  snapshot.status,
                )}">${statusText(snapshot.status)}</span>`
          }
          <span class="tier-pill">${tier}</span>
        </span>

        ${tags.length ? html`<span class="dashboard-tags">
          ${tags.map(item => html`<span>${item}</span>`)}
        </span>` : null}
        <span class="limit-row">
          <span class="limit-label">${limit}</span>
          ${retained
            ? html`<span class="retained-metric">
                <span class="reading-age" data-card-observation>${observation}</span>
                ${amount}
              </span>`
            : amount ?? html`<span class="hero metric hero-muted" aria-hidden="true">—</span>`}
        </span>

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
          pct !== null
            ? html`
                <span
                  class="bar"
                  role="progressbar"
                  aria-label="${accountName} remaining"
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
          <span class="foot-item" data-card-reset>${reset}</span>
          ${retained ? null : html`<span class="foot-sep" aria-hidden="true">·</span>
            <span class="foot-item" data-card-observation>${observation}</span>`}
        </span>
      </button>
      ${snapshot.status === 'error' ? html`<div class="card-actions error-actions">${renderCardActions(snapshot.provider_id, accountName)}</div>` : null}
      <div class="details" id="${panelId}" ${attr(!openDetails && 'hidden')}>
         ${openDetails ? html`<dl>
                  ${
                    snapshot.status === 'error'
                      ? html`<dt>Status</dt><dd>${icons.warning()}Error</dd>`
                      : null
                  }
                  ${
                    hasReading && snapshot.limit_usd !== null
                      ? html`<dt>Limit</dt><dd>${money(snapshot.limit_usd)}</dd>`
                      : null
                  }
                  ${detailRows(snapshot.details_json).map(
                    (row) => html`<dt>${row.key}</dt><dd>${row.value}</dd>`,
                  )}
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
 * the provider's base account (`apify`, not `apify:work`) is the stable default,
 * so a card never changes identity just because a poll re-sorted the rows.
 */
export function activeAccountIndex(group: ProviderGroup, active: ReadonlyMap<string, string>): number {
  const chosen = group.accounts.findIndex(row => row.provider_id === active.get(group.id));
  if (chosen >= 0) return chosen;
  const base = group.accounts.findIndex(row => row.provider_id === group.id);
  return Math.max(0, base);
}

export function renderProviderGroup(
  group: ProviderGroup, index: number, open: Set<string>, offline: boolean,
  layout: DashboardLayout, active: ReadonlyMap<string, string>,
): Html {
  const position = activeAccountIndex(group, active);
  const row = group.accounts[position];
  const grouped = group.accounts.length > 1;
  const name = baseCardName(row);
  return html`<div role="listitem" class="dashboard-provider" data-group-id="${group.id}"
    data-active-account="${row.provider_id}"${attr(grouped && 'data-grouped')}>
    ${renderProviderCard(row, index, open.has(row.provider_id), offline, layout.tags[row.provider_id], grouped)}
    ${grouped ? html`<form class="account-carousel" data-form="account-carousel" data-group-id="${group.id}"
      aria-label="${name} accounts, ${position + 1} of ${group.accounts.length}">
      <button class="btn btn-secondary" name="step" value="-1" aria-label="Previous ${name} account">Previous</button>
      <span class="account-position">${position + 1} of ${group.accounts.length}</span>
      <button class="btn btn-secondary" name="step" value="1" aria-label="Next ${name} account">Next</button>
    </form>` : null}
  </div>`;
}

export function renderProviderList(
  snapshots: Snapshot[], open: Set<string>, offline = false,
  layout = readDashboardLayout(null), active: ReadonlyMap<string, string> = new Map(),
): Html {
  if (snapshots.length === 0) return renderEmptyDashboard();
  const groups = providerGroups(snapshots, layout);
  return html`<div class="grid" role="list">
    ${groups.map((group, index) => renderProviderGroup(group, index, open, offline, layout, active))}
  </div>`;
}
