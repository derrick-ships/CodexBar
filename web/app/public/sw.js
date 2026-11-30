/* UsageBox service worker (SM-B).
   - Build assets and icons: cache-first (content-hashed, safe to keep).
   - Navigation: network-first, so a fresh deploy lands on the first reload;
     the cached shell is only a fallback while offline.
   - /api/*: network-only, never stored. */

const SHELL_CACHE = 'usagebox-shell-v3';
const IMMUTABLE_CACHE = 'usagebox-assets-v3';
const SHELL_PRECACHE = ['/'];
const ASSET_PRECACHE = ['/manifest.webmanifest', '/icons/icon.svg', '/icons/apple-touch-icon.png'];

const isImmutable = (pathname) => pathname.startsWith('/assets/') || pathname.startsWith('/icons/');

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .open(SHELL_CACHE)
        .then((cache) => cache.addAll(SHELL_PRECACHE.map((url) => new Request(url, { cache: 'reload' })))),
      caches
        .open(IMMUTABLE_CACHE)
        .then((cache) => cache.addAll(ASSET_PRECACHE.map((url) => new Request(url, { cache: 'reload' })))),
    ])
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

/* Drop every cache that is not the current pair, including old versioned builds. */
self.addEventListener('activate', (event) => {
  const keep = new Set([SHELL_CACHE, IMMUTABLE_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => !keep.has(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // API: never cached, never stale.
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).catch(
        () =>
          new Response(JSON.stringify({ error: 'Offline' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          }),
      ),
    );
    return;
  }

  // Immutable build assets and icons: cache-first.
  if (isImmutable(url.pathname)) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(IMMUTABLE_CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
            }
            return response;
          }),
      ),
    );
    return;
  }

  // App shell: network-first so a new deploy wins on the first reload; offline falls back.
  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        try {
          const response = await fetch(request, { cache: 'reload' });
          if (response.ok) await cache.put('/', response.clone());
          return response;
        } catch {
          const cached = await cache.match('/');
          return cached ?? Response.error();
        }
      })(),
    );
    return;
  }

  // Everything else: cache-first with backfill.
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ??
        fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(IMMUTABLE_CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        }),
    ),
  );
});
