import { describe, expect, it, vi } from 'vitest';
import { createDashboardLoadQueue } from '../app/src/lib/dashboard-load';

/** A promise the test settles by hand, to hold a request open across a mutation. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('dashboard load queue', () => {
  it('coalesces passive callers onto one in-flight request', async () => {
    const queue = createDashboardLoadQueue();
    const gate = deferred<string>();
    const task = vi.fn(() => gate.promise);
    /* A poll, a visibility flip and a reconnect all arrive during the flight. */
    const a = queue.load(task);
    const b = queue.load(task);
    const c = queue.load(task);
    expect(task).toHaveBeenCalledTimes(1);
    gate.resolve('first');
    await expect(Promise.all([a, b, c])).resolves.toEqual(['first', 'first', 'first']);
    /* The queue is free again for the next poll to start a fresh request. */
    expect(queue.busy).toBe(false);
  });

  it('starts a new request for a mutation and discards the superseded result', async () => {
    const queue = createDashboardLoadQueue();
    const stale = deferred<string>();
    const fresh = deferred<string>();
    const tickets: number[] = [];
    /* A passive GET is in flight when the user saves; it resolves late. */
    const passive = queue.load(ticket => { tickets.push(ticket); return stale.promise; });
    /* The save asks for a fresh read and supersedes the pending one. */
    const mutation = queue.load(ticket => { tickets.push(ticket); return fresh.promise; }, { fresh: true });
    const [passiveTicket, freshTicket] = tickets as [number, number];
    expect(freshTicket).toBeGreaterThan(passiveTicket);

    /* The old response lands first, after the mutation was issued: it is no
       longer current, so its caller must not apply it. */
    stale.resolve('old');
    await expect(passive).resolves.toBe('old');
    expect(queue.isCurrent(passiveTicket)).toBe(false);
    expect(queue.isCurrent(freshTicket)).toBe(true);

    fresh.resolve('new');
    await expect(mutation).resolves.toBe('new');
    expect(queue.isCurrent(freshTicket)).toBe(true);
  });

  it('lets a superseded error or 401 fall away instead of overwriting the newer change', async () => {
    const queue = createDashboardLoadQueue();
    const pending = deferred<string>();
    const applied: string[] = [];
    const request = queue.load(async ticket => {
      try {
        const value = await pending.promise;
        if (queue.isCurrent(ticket)) applied.push(value);
        return value;
      } catch (error) {
        /* The 401/error path is guarded by the same currency check. */
        if (queue.isCurrent(ticket)) applied.push(`error:${String((error as Error).message)}`);
        throw error;
      }
    });
    /* A delete lands and supersedes the GET before it settles. */
    const after = queue.load(async () => 'mutation', { fresh: true });
    await after;
    pending.reject(new Error('Unauthorized'));
    await expect(request).rejects.toThrow('Unauthorized');
    /* The stale 401 never reached the applier; only the mutation result did. */
    expect(applied).toEqual([]);
  });

  it('drops a flight on invalidate so sign-out cannot adopt a late response', async () => {
    const queue = createDashboardLoadQueue();
    const gate = deferred<string>();
    const request = queue.load(async ticket => {
      const value = await gate.promise;
      return queue.isCurrent(ticket) ? value : 'discarded';
    });
    queue.invalidate();
    expect(queue.busy).toBe(false);
    gate.resolve('late');
    await expect(request).resolves.toBe('discarded');
  });
});
