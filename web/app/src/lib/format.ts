const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "$12.40", "$0.00", or "$1,234.56" — always two decimals, never negative. */
export function money(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const rounded = Math.max(0, value);
  return `$${rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const clamped = Math.min(100, Math.max(0, value));
  // One decimal only when it adds information: 18%, not 18.0%.
  const rounded = Math.round(clamped * 10) / 10;
  if (clamped > 0 && rounded === 0) return 'Less than 0.1%';
  const label = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${label}%`;
}

/**
 * Relative reset line for the card footer: "Resets in 4d", "Resets in 6h",
 * "Resets in 45m", or "Resets now". Calendars in a quota window are easy to
 * misread at a glance; the magnitude is what tells someone whether to wait.
 * Returns null when nothing is scheduled, and the stale marker when the stamp
 * is not a real date (never a silently blank tile).
 */
export function resetLine(resetAt: string | null | undefined, now = Date.now()): string | null {
  if (!resetAt) return null;
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return 'Reset time unknown';
  const delta = target - now;
  if (delta <= 0) return 'Resets now';
  if (delta >= DAY) return `Resets in ${Math.floor(delta / DAY)}d`;
  if (delta >= HOUR) return `Resets in ${Math.floor(delta / HOUR)}h`;
  return `Resets in ${Math.max(1, Math.floor(delta / MINUTE))}m`;
}

/**
 * The exact reset moment for a tooltip or accessible detail: "Thu, Dec 4 at
 * 11:02 AM". Null when there is no usable timestamp, so it only ever decorates
 * a relative label that already stands on its own.
 */
export function resetAbsolute(resetAt: string | null | undefined): string | null {
  if (!resetAt) return null;
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return null;
  const date = new Date(target);
  const day = date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${day} at ${time}`;
}

/**
 * Reset as a disparity, not a passage of time: "Resets 12h before reading" for
 * a historical reading, where a literal age would describe the wrong moment.
 * Null when the reset precedes the reading or either date is unusable.
 */
export function resetDisparity(resetAt: string | null | undefined, readAt: string | null | undefined): string | null {
  if (!resetAt || !readAt) return null;
  const target = Date.parse(resetAt);
  const read = Date.parse(readAt);
  if (!Number.isFinite(target) || !Number.isFinite(read)) return null;
  const delta = target - read;
  if (delta <= 0) return null;
  if (delta >= DAY) return `Resets ${Math.floor(delta / DAY)}d after reading`;
  if (delta >= HOUR) return `Resets ${Math.floor(delta / HOUR)}h after reading`;
  return `Resets ${Math.max(1, Math.floor(delta / MINUTE))}m after reading`;
}

/** "Updated 8s ago", "Updated 3m ago", "Updated 2d ago", or "Updated —". */
export function updatedAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'Updated —';
  const stamp = Date.parse(iso);
  if (!Number.isFinite(stamp)) return 'Updated —';
  const delta = Math.max(0, now - stamp);
  if (delta < 5_000) return 'Updated now';
  if (delta < MINUTE) return `Updated ${Math.floor(delta / 1000)}s ago`;
  if (delta < HOUR) return `Updated ${Math.floor(delta / MINUTE)}m ago`;
  if (delta < DAY) return `Updated ${Math.floor(delta / HOUR)}h ago`;
  return `Updated ${Math.floor(delta / DAY)}d ago`;
}

/** "Synced 2m ago", "Synced 3h ago", or "Never synced". */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'Never';
  const stamp = Date.parse(iso);
  if (!Number.isFinite(stamp)) return 'Never';
  const delta = Math.max(0, now - stamp);
  if (delta < MINUTE) return 'Just now';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m ago`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h ago`;
  return `${Math.floor(delta / DAY)}d ago`;
}

/** Narrow, human label for a provider id: "devin" -> "Devin". */
export function prettyProvider(id: string): string {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
