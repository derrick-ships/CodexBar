import { afterAll, beforeAll, expect, it } from 'vitest';
import { build } from 'vite';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const output = mkdtempSync(join(tmpdir(), 'usagebox-offline-'));
const origin = 'https://usagebox.test';
let script: string;
beforeAll(async () => {
  await build({ configFile: 'app/vite.config.ts', build: { outDir: output }, logLevel: 'silent' });
  script = readFileSync(join(output, 'sw.js'), 'utf8');
});
afterAll(() => rmSync(output, { recursive: true, force: true }));

function workerFixture(missing?: string) {
  const listeners = new Map<string, (event: any) => void>();
  const stores = new Map<string, Map<string, Response>>();
  stores.set('unrelated-app', new Map());
  stores.set('usagebox-shell-v3', new Map());
  let active = false;
  class LocalRequest extends Request {
    constructor(path: string, init?: RequestInit) { super(new URL(path, origin), init); }
  }
  runInNewContext(script, {
    self: {
      location: new URL(origin),
      addEventListener: (name: string, fn: any) => listeners.set(name, fn),
      skipWaiting: () => { active = true; },
      clients: { claim() {} },
    },
    Request: LocalRequest, Response, URL, fetch: async () => { throw Error('Offline'); },
    caches: {
      keys: async () => [...stores.keys()],
      delete: async (key: string) => stores.delete(key),
      open: async (key: string) => {
        if (!stores.has(key)) stores.set(key, new Map());
        const entries = stores.get(key)!;
        return {
          async addAll(requests: Request[]) {
            const pending = requests.map(request => {
              const path = new URL(request.url).pathname;
              if (missing && path.endsWith(missing)) throw Error('Incomplete install');
              return [path, new Response(readFileSync(join(output, path)))] as const;
            });
            for (const [path, response] of pending) entries.set(path, response);
          },
          match: async (request: string | Request) => entries.get(typeof request === 'string' ? request : new URL(request.url).pathname)?.clone(),
        };
      },
    },
  });
  const run = (name: string, data: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
    try { listeners.get(name)!({ ...data, waitUntil: resolve, respondWith: resolve }); } catch (error) { reject(error); }
  });
  const fetchOffline = (path: string, mode = 'cors'): Promise<Response> =>
    run('fetch', { request: { url: origin + path, method: 'GET', mode } });
  return { run, stores, fetchOffline, active: () => active };
}

it('cold launches the installed release offline including its real hashed JS and CSS', async () => {
  const sw = workerFixture();
  await sw.run('install');
  await sw.run('activate');
  expect(sw.stores.has('unrelated-app')).toBe(true);
  expect(sw.stores.has('usagebox-shell-v3')).toBe(false);
  const shell = await (await sw.fetchOffline('/', 'navigate')).text();
  const assets = [...shell.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]);
  expect(assets.some(path => path.endsWith('.js'))).toBe(true);
  expect(assets.some(path => path.endsWith('.css'))).toBe(true);
  for (const path of assets) {
    expect(await (await sw.fetchOffline(path)).text()).toBe(readFileSync(join(output, path), 'utf8'));
  }
  expect((await sw.fetchOffline('/api/dashboard')).status).toBe(503);
});

it('does not activate a release if an essential asset is missing', async () => {
  const sw = workerFixture('.js');
  await expect(sw.run('install')).rejects.toThrow('Incomplete install');
  expect(sw.active()).toBe(false);
  expect(sw.stores.has('usagebox-shell-v3')).toBe(true);
});
