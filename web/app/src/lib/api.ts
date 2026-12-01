import type { RefreshOutcome, WriteMode } from './types';

const BASE = '/api';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function parse(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function messageFor(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'error' in data) {
    const error = (data as { error?: unknown }).error;
    if (typeof error === 'string' && error) return error;
  }
  return fallback;
}

async function send(method: string, path: string, body?: unknown, headers: Record<string,string> = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(BASE + path, {
      method,
      credentials: 'same-origin',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Network unavailable. Check your connection.');
  }
  const data = await parse(response);
  if (!response.ok) throw new ApiError(response.status, messageFor(data, `Request failed (${response.status})`));
  return data;
}

export const api = {
  me: async () => {
    const response = await fetch(BASE + '/auth/me', { credentials: 'same-origin' });
    const data = await parse(response);
    if (response.status === 401) return null;
    if (!response.ok) throw new ApiError(response.status, messageFor(data, 'Unable to verify session.'));
    return (data ?? {}) as { github_login?: string };
  },
  dashboard: () => send('GET', '/dashboard') as Promise<import('./types').DashboardResponse>,
  refresh: () => send('POST', '/refresh') as Promise<RefreshOutcome>,
  logout: () => send('POST', '/auth/logout') as Promise<null>,
  oauth: {
    start: (provider: string) =>
      send('POST', '/oauth/start', { provider }) as Promise<{ authorize_url: string }>,
    complete: (provider: string, input: string, account: { mode: WriteMode; id: string; slug?: string; label: string }) =>
      send('POST', '/oauth/complete', { provider, input, ...account }) as Promise<{ ok: boolean }>,
  },
  vault: {
    list: () => send('GET', '/vault') as Promise<import('./types').VaultEntry[]>,
    save: (id: string, entry: import('./types').VaultWrite, mode: WriteMode) =>
      send(
        'PUT',
        `/vault/${encodeURIComponent(id)}?refresh=1`,
        entry,
        mode === 'create' ? { 'If-None-Match': '*' } : { 'If-Match': '*' },
      ) as Promise<{ id: string }>,
    remove: (id: string) => send('DELETE', `/vault/${encodeURIComponent(id)}`) as Promise<null>,
  },
  snapshots: {
    /** Remove the dashboard card even when no vault entry backs it (Mac-synced). */
    remove: (providerId: string) =>
      send('DELETE', `/snapshots/${encodeURIComponent(providerId)}`) as Promise<null>,
  },
  tokens: {
    list: () => send('GET', '/device-tokens') as Promise<import('./types').DeviceToken[]>,
    create: (name: string) =>
      send('POST', '/device-tokens', { name }) as Promise<import('./types').CreatedDeviceToken>,
    remove: (id: string) => send('DELETE', `/device-tokens/${encodeURIComponent(id)}`) as Promise<null>,
  },
};

export const signInUrl = BASE + '/auth/github';
