/**
 * The dashboard GET queue: one read in flight at a time, latest result wins.
 *
 * Passive triggers (poll, visibility, reconnect) coalesce onto the flight that
 * is already running, so a burst is one request. A mutation that just changed
 * the server asks for `fresh`: it must not adopt a response that predates its
 * change, so it starts a new request and supersedes the old one. Every result
 * is tagged with its ticket, and a caller applies it only while that ticket is
 * still the newest — a late response from a superseded request is discarded,
 * whatever its success, error or 401.
 */
export interface DashboardLoadOptions {
  /** Start a new request instead of joining the one already in flight. */
  fresh?: boolean;
}

export interface DashboardLoadQueue {
  /** Run `task` with its ticket; join the flight unless `fresh` is set. */
  load<T>(task: (ticket: number) => Promise<T>, options?: DashboardLoadOptions): Promise<T>;
  /** True while `ticket` is the newest request, so its result may be applied. */
  isCurrent(ticket: number): boolean;
  /** Drop any in-flight request and make the next load start fresh (sign-out). */
  invalidate(): void;
  /** True while a request is in flight; passive callers would join it. */
  readonly busy: boolean;
}

export function createDashboardLoadQueue(): DashboardLoadQueue {
  let flight: Promise<unknown> | null = null;
  let ticket = 0;
  return {
    load<T>(task: (current: number) => Promise<T>, options: DashboardLoadOptions = {}): Promise<T> {
      if (flight && !options.fresh) return flight as Promise<T>;
      const current = ++ticket;
      const run = (async () => {
        try {
          return await task(current);
        } finally {
          /* Only the newest request may clear the queue; a superseded one must
             not release a newer flight that replaced it. */
          if (current === ticket) flight = null;
        }
      })();
      flight = run;
      return run;
    },
    isCurrent(current: number): boolean {
      return current === ticket;
    },
    invalidate(): void {
      ticket++;
      flight = null;
    },
    get busy(): boolean {
      return flight !== null;
    },
  };
}
