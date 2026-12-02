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

/** "Resets in 3d 4h", "Resets in 45m", "Resets now", or "No reset scheduled". */
export function resetCountdown(resetAt: string | null | undefined, now = Date.now()): string {
  if (!resetAt) return 'No reset scheduled';
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return 'No reset scheduled';
  const delta = target - now;
  if (delta <= 0) return 'Resets now';
  if (delta >= DAY) {
    const days = Math.floor(delta / DAY);
    const hours = Math.floor((delta % DAY) / HOUR);
    return hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`;
  }
  if (delta >= HOUR) {
    const hours = Math.floor(delta / HOUR);
    const minutes = Math.floor((delta % HOUR) / MINUTE);
    return minutes > 0 ? `Resets in ${hours}h ${minutes}m` : `Resets in ${hours}h`;
  }
  return `Resets in ${Math.max(1, Math.round(delta / MINUTE))}m`;
}

/** Compact reset pill: "5d", "12h", "45m", or null when nothing is scheduled. */
export function resetPill(resetAt: string | null | undefined, now = Date.now()): string | null {
  if (!resetAt) return null;
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return null;
  const delta = target - now;
  if (delta <= 0) return '0m';
  if (delta >= DAY) return `${Math.floor(delta / DAY)}d`;
  if (delta >= HOUR) return `${Math.floor(delta / HOUR)}h`;
  return `${Math.max(1, Math.round(delta / MINUTE))}m`;
}

/**
 * Compact reset line for the card footer: "Resets Thu at 11:02 AM" when the
 * reset lands within a week (weekday alone is unambiguous), otherwise "Resets
 * Dec 7". Null when nothing is scheduled.
 */
export function resetLine(resetAt: string | null | undefined, now = Date.now()): string | null {
  if (!resetAt) return null;
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return null;
  const date = new Date(target);
  if (target - now <= 0) return 'Resets now';
  if (Math.abs(target - now) < 7 * DAY) {
    const weekday = date.toLocaleDateString('en-US', { weekday: 'short' });
    const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `Resets ${weekday} at ${time}`;
  }
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `Resets ${day}`;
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

export function absoluteTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const stamp = Date.parse(iso);
  if (!Number.isFinite(stamp)) return 'Never';
  return new Date(stamp).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Provider snapshot status in plain language for screen readers. */
export function statusLabel(status: string): string {
  if (status === 'error') return 'Error';
  if (status === 'stale') return 'Stale';
  return 'Live';
}

export function sourceLabel(source: 'mac' | 'cloud', status: string): string {
  if (status === 'error') return 'Error';
  if (status === 'stale') return 'Stale';
  return source === 'mac' ? 'Mac Live' : 'Cloud';
}

/** Narrow, human label for a provider id: "devin" -> "Devin". */
export function prettyProvider(id: string): string {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Display name with a sensible fallback when the server sent an empty string. */
export function providerName(name: string | null | undefined, id: string): string {
  const trimmed = (name ?? '').trim();
  return trimmed || prettyProvider(id);
}
