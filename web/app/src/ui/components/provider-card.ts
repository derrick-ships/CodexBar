import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { money, percent, prettyProvider, providerName, resetLine, updatedAgo } from '../../lib/format';
import {
  accountSlug,
  baseProviderId,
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
  if (snapshot.status === 'error') return null;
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
  if (snapshot.status === 'error') return null;
  return snapshot.primary_label;
}

/**
 * The left-hand label. A named window ("Weekly limit") still wins; otherwise a
 * credit card with a percent names the share left beside the dollar amount, so
 * the card shows both figures at once.
 */
function metricLabel(snapshot: Snapshot, pct: number | null): string {
  const windowName = detailString(parsedDetails(snapshot), 'window');
  if (snapshot.measurement_kind === 'configured') return snapshot.limit_usd !== null ? 'Configured budget' : 'Configuration';
  if (snapshot.measurement_kind === 'budget_headroom') return snapshot.remaining_usd !== null ? 'Budget remaining' : 'Spending';
  if (snapshot.measurement_kind === 'balance') return 'Balance';
  if (windowName) return windowName;
  if (snapshot.remaining_usd !== null && pct !== null) return `${percent(pct)} left`;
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
  if (snapshot.limit_usd !== null) return 'Credits';
  if (snapshot.status === 'error') return 'Status';
  return 'Remaining';
}

/** A readable name for a provider id, used on the Remove control's label. */
function nameFor(providerId: string): string {
  return brandFor(providerId).name;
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
export function renderCardActions(providerId: string): Html {
  const label = credentialActionLabel(providerId);
  return html`
    <div class="card-actions">
      <button
        type="button"
        class="btn btn-secondary btn-sm card-action"
        data-action="update-credentials"
        data-provider="${providerId}"
      >
        ${label}
      </button>
      <button
        type="button"
        class="btn btn-danger btn-sm card-action"
        data-action="remove-provider"
        data-provider="${providerId}"
        aria-label="Remove ${nameFor(providerId)}"
      >
        Remove
      </button>
    </div>
  `;
}

/** A human account tag: the display name after ` · `, else a readable slug. */
export function accountTag(snapshot: Pick<Snapshot, 'provider_id' | 'display_name'>): string | null {
  const display = providerDisplayName(snapshot.provider_id, snapshot.display_name);
  const dot = display.indexOf(' · ');
  if (dot !== -1) {
    const tag = display.slice(dot + 3).trim();
    if (tag) return tag;
  }
  const slug = accountSlug(snapshot.provider_id);
  return slug ? prettyProvider(slug) : null;
}

/**
 * A card's base name for a multi-account provider: "OpenAI API" for
 * `openai:work` / "OpenAI API · Work", so the tag reads separately from the name.
 */
export function baseCardName(snapshot: Pick<Snapshot, 'provider_id' | 'display_name'>): string {
  const display = providerDisplayName(snapshot.provider_id, snapshot.display_name);
  const dot = display.indexOf(' · ');
  const name = dot !== -1 ? display.slice(0, dot).trim() : display;
  if (name) return name;
  return providerName('', baseProviderId(snapshot.provider_id));
}

export function renderProviderCard(snapshot: Snapshot, index: number, openDetails: boolean): Html {
  const brand = cardBrand(snapshot);
  const key = providerKey(snapshot.provider_id);
  const name = baseCardName(snapshot);
  const tag = accountTag(snapshot);
  const pct = remainingPercent(snapshot);
  const panelId = `provider-details-${index}`;
  const hero = heroValue(snapshot, pct);
  const metric = metricValue(snapshot, pct);
  const tier = tierLabel(snapshot);
  const limit = metricLabel(snapshot, pct);
  const showBar = pct !== null;
  const resets = resetLine(snapshot.reset_at);
  const observedAt = snapshot.last_success_at === undefined ? snapshot.updated_at : snapshot.last_success_at;
  const updated = observedAt ? updatedAgo(observedAt) : 'No successful reading';
  const error = cardError(snapshot);

  return html`
    <article
      class="card provider"
      data-status="${snapshot.status}"
      data-provider="${key}"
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
            ${tag ? html`<span class="account-tag">${tag}</span>` : null}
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

        <span class="limit-row">
          <span class="limit-label">${limit}</span>
          ${metric
            ? html`<span class="hero metric">${metric}</span>`
            : html`<span class="hero metric hero-muted" aria-hidden="true">—</span>`}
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
          showBar
            ? html`
                <span
                  class="bar"
                  role="progressbar"
                  aria-label="${name} remaining"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-valuenow="${Math.round(pct ?? 0)}"
                  aria-valuetext="${percent(pct)} remaining"
                >
                  <span class="bar-fill" style="width:${pct ?? 0}%"></span>
                </span>
              `
            : null
        }

        <span class="card-foot">
          <span class="foot-item">${resets ?? 'No reset'}</span>
          <span class="foot-sep" aria-hidden="true">·</span>
          <span class="foot-item">${updated}</span>
        </span>
      </button>
      ${snapshot.status === 'error' ? html`<div class="card-actions error-actions">${renderCardActions(snapshot.provider_id)}</div>` : null}
      <div class="details" id="${panelId}" ${attr(!openDetails && 'hidden')}>
         ${openDetails ? html`<dl>
                  ${
                    snapshot.status === 'error'
                      ? html`<dt>Status</dt><dd>${icons.warning()}Error</dd>`
                      : null
                  }
                  ${
                    snapshot.limit_usd !== null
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
                ${snapshot.status === 'error' ? null : renderCardActions(snapshot.provider_id)}` : null}
      </div>
    </article>
  `;
}

export function orderedSnapshots(snapshots: Snapshot[]): Snapshot[] {
  const groups = new Map<string, Snapshot[]>();
  for (const snapshot of snapshots) {
    const provider = baseProviderId(snapshot.provider_id);
    const siblings = groups.get(provider);
    if (siblings) siblings.push(snapshot);
    else groups.set(provider, [snapshot]);
  }
  return Array.from(groups.values()).flat();
}

export function renderProviderList(snapshots: Snapshot[], open: Set<string>): Html {
  if (snapshots.length === 0) {
    /* No dead empty card: the live template grid is the empty state. */
    return renderEmptyDashboard();
  }
  return html`<div class="grid" role="list">${orderedSnapshots(snapshots).map(
    (snapshot, index) =>
      html`<div role="listitem" data-account="${snapshot.provider_id}">${renderProviderCard(snapshot, index, open.has(snapshot.provider_id))}</div>`,
  )}</div>`;
}
