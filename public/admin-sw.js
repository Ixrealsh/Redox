// REDOX Admin service worker (scope: /admin).
// It stores nothing private: console pages and order data always come from the
// network. Only a small "you're offline" page is kept, shown when the phone has
// no connection, instead of the browser's error screen.
const CACHE_NAME = 'redox-admin-v1';
const OFFLINE_URL = '/admin-offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.add(new Request(OFFLINE_URL, { cache: 'reload' }))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('redox-admin-') && key !== CACHE_NAME).map((key) => caches.delete(key)));
    // Starts the page request while the worker wakes up, so opening the app is not slowed down.
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;

  event.respondWith((async () => {
    try {
      const preloaded = await event.preloadResponse;
      return preloaded || await fetch(request);
    } catch {
      return (await caches.match(OFFLINE_URL)) || Response.error();
    }
  })());
});
