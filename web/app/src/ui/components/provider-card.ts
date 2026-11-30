import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { money, percent, providerName, resetPill } from '../../lib/format';
import { brandFor, providerKey, providerMark, type ProviderBrand } from '../../lib/providers';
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
  if (status === 'error') return 'error';
  if (status === 'stale') return 'sync';
  return 'live';
}

function heroValue(snapshot: Snapshot, pct: number | null): string | null {
  if (snapshot.remaining_usd !== null) return money(snapshot.remaining_usd);
  if (pct !== null) return percent(pct);
  if (snapshot.status === 'error') return null;
  if (snapshot.primary_label) return snapshot.primary_label;
  return null;
}

export function renderProviderCard(snapshot: Snapshot, index: number, openDetails: boolean): Html {
  const brand = cardBrand(snapshot);
  const key = providerKey(snapshot.provider_id);
  const name = providerName(snapshot.display_name, snapshot.provider_id);
  const pct = remainingPercent(snapshot);
  const pill = resetPill(snapshot.reset_at);
  const panelId = `provider-details-${index}`;
  const hero = heroValue(snapshot, pct);
  const showBar = pct !== null;
  const hasPanel = snapshot.status !== 'ok' || detailRows(snapshot.details_json).length > 0;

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
        ${attr(!hasPanel && 'disabled')}
      >
        <span class="provider-head">
          <span class="provider-badge" aria-hidden="true">${providerMark(key, 20)}</span>
          <span class="provider-name" id="provider-name-${index}">${name}</span>
          <span class="status-dot" data-status="${snapshot.status}">
            <span class="sr-only">${statusText(snapshot.status)}</span>
          </span>
          ${pill ? html`<span class="reset-pill">${pill}</span>` : null}
        </span>
        ${hero
          ? html`<span class="hero">${hero}</span>`
          : html`<span class="hero hero-muted" aria-hidden="true">—</span>`}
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
      </button>
      ${
        hasPanel
          ? html`
              <div class="details" id="${panelId}" ${attr(!openDetails && 'hidden')}>
                <dl>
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
                </dl>
              </div>
            `
          : null
      }
    </article>
  `;
}

export function renderProviderList(snapshots: Snapshot[], open: Set<string>): Html {
  if (snapshots.length === 0) {
    /* No dead empty card: the live template grid is the empty state. */
    return renderEmptyDashboard();
  }
  return html`<div class="grid" role="list">${snapshots.map(
    (snapshot, index) =>
      html`<div role="listitem">${renderProviderCard(snapshot, index, open.has(snapshot.provider_id))}</div>`,
  )}</div>`;
}
