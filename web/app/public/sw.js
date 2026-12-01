// Vite replaces these values with a versioned offline document and its assets.
const OFFLINE_DOCUMENT = '/index.html';
const BUILD_INTEGRITY = {};
const CACHE = 'usagebox-release-' + OFFLINE_DOCUMENT;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const files = Object.entries(BUILD_INTEGRITY);
    if (!files.length) throw new Error('Missing offline release manifest');
    await cache.addAll(files.map(([url, integrity]) => new Request(url, { cache: 'reload', integrity })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const ours = /^(usagebox-release-|usagebox-shell-v\d+$|usagebox-(assets|immutable)-v\d+$)/;
    await Promise.all(keys.filter((key) => key !== CACHE && ours.test(key)).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => Response.json(
      { error: 'Offline' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: 'reload' });
        if (response.status < 500) return response;
      } catch { /* A complete, locally installed release is available offline. */ }
      const cache = await caches.open(CACHE);
      return await cache.match(OFFLINE_DOCUMENT) ?? Response.error();
    })());
    return;
  }

  if (Object.hasOwn(BUILD_INTEGRITY, url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return await cache.match(request) ?? fetch(request);
    })());
  }
});
