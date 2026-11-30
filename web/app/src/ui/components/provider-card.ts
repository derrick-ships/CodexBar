import { attr, cls, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { money, percent, providerName, resetCountdown, sourceLabel, statusLabel } from '../../lib/format';
import type { Snapshot } from '../../lib/types';

interface DetailRow {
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

function badgeClass(status: Snapshot['status'], source: Snapshot['source']): string {
  if (status === 'error') return 'badge badge-error';
  if (status === 'stale') return 'badge badge-stale';
  return source === 'mac' ? 'badge badge-ok' : 'badge badge-cloud';
}

function barClass(pct: number | null): string {
  if (pct === null) return 'bar-fill';
  if (pct <= 10) return 'bar-fill is-critical';
  if (pct <= 30) return 'bar-fill is-low';
  return 'bar-fill';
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

export function renderProviderCard(snapshot: Snapshot, index: number, openDetails: boolean): Html {
  const name = providerName(snapshot.display_name, snapshot.provider_id);
  const pct = remainingPercent(snapshot);
  const panelId = `provider-details-${index}`;
  const hasMoney = snapshot.remaining_usd !== null || snapshot.limit_usd !== null;
  const rows = detailRows(snapshot.details_json);
  const status = snapshot.status;
  const reset = resetCountdown(snapshot.reset_at);

  const primary = (() => {
    if (hasMoney) {
      return html`
        <span class="metric-value">
          ${money(snapshot.remaining_usd)}
          ${snapshot.limit_usd !== null ? html`<span class="metric-limit">/ ${money(snapshot.limit_usd)}</span>` : null}
        </span>
        <span class="metric-pct">${pct !== null ? `${percent(pct)} left` : ''}</span>
      `;
    }
    if (snapshot.primary_label) return html`<span class="metric-label">${snapshot.primary_label}</span>`;
    if (status === 'error') return html`<span class="metric-label">Unavailable</span>`;
    if (pct !== null) {
      return html`
        <span class="metric-value">${percent(pct)}</span>
        <span class="metric-pct">remaining</span>
      `;
    }
    return html`<span class="metric-label">No reading yet</span>`;
  })();

  const showBar = pct !== null || hasMoney;

  return html`
    <article
      class="card provider"
      data-status="${status}"
      aria-labelledby="provider-name-${index}"
    >
      <div class="provider-head">
        <h3 class="provider-name" id="provider-name-${index}">${name}</h3>
        <span class="${badgeClass(status, snapshot.source)}">
          <span class="sr-only">Source: </span>${sourceLabel(snapshot.source, status)}
        </span>
      </div>

      <div class="metric">${primary}</div>

      ${showBar
        ? html`
            <div
              class="bar"
              role="progressbar"
              aria-label="${name} remaining"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow="${pct !== null ? Math.round(pct) : 0}"
              aria-valuetext="${pct !== null ? `${percent(pct)} remaining` : 'No percentage available'}"
            >
              <span class="${barClass(pct)}" style="width:${pct ?? 0}%"></span>
            </div>
          `
        : null}

      ${status === 'error'
        ? html`<p class="notice is-error">${icons.warning()}Last refresh failed. Values may be out of date.</p>`
        : status === 'stale'
          ? html`<p class="notice is-warn">${icons.warning()}Data is stale. Waiting for a fresh sync.</p>`
          : null}

      <div class="provider-foot">
        <span class="provider-reset">${reset}</span>
        <button
          type="button"
          class="disclosure"
          data-action="toggle-details"
          data-provider="${snapshot.provider_id}"
          aria-expanded="${openDetails ? 'true' : 'false'}"
          aria-controls="${panelId}"
        >
          Details ${icons.chevron()}
        </button>
      </div>

      <div class="details" id="${panelId}" ${attr(!openDetails && 'hidden')}>
        <dl>
          <dt>Status</dt>
          <dd>${statusLabel(status)}</dd>
          <dt>Updated</dt>
          <dd>${new Date(snapshot.updated_at).toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}</dd>
          ${snapshot.reset_at
            ? html`<dt>Resets at</dt><dd>${new Date(snapshot.reset_at).toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })}</dd>`
            : null}
          ${rows.map((row) => html`<dt>${row.key}</dt><dd>${row.value}</dd>`)}
        </dl>
      </div>
    </article>
  `;
}

export function renderProviderList(
  snapshots: Snapshot[],
  open: Set<string>,
): Html {
  if (snapshots.length === 0) {
    return html`
      <div class="card empty">
        ${icons.cloud()}
        <h3>No providers yet</h3>
        <p>
          Add an API key or budget in Settings to pull cloud limits, or pair this Mac to sync
          local providers.
        </p>
      </div>
    `;
  }
  return html`<div class="stack" role="list">${snapshots.map(
    (snapshot, index) =>
      html`<div role="listitem">${renderProviderCard(snapshot, index, open.has(snapshot.provider_id))}</div>`,
  )}</div>`;
}

export { cls };
