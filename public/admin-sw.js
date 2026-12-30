// REDOX Admin service worker (scope: /admin).
// It stores nothing private: console pages and order data always come from the
// network. Only a small "you're offline" page is kept, shown when the phone has
// no connection, instead of the browser's error screen. It also shows the shop's
// alerts, which arrive even while the admin is closed.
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

self.addEventListener('push', (event) => {
  let alert = {};
  try { alert = event.data ? event.data.json() : {}; } catch { /* An alert this version can't read still shows up. */ }
  event.waitUntil(self.registration.showNotification(alert.title || 'REDOX Admin', {
    body: alert.body || 'Something needs you.',
    icon: '/admin/app-icon/192?v=1',
    badge: '/admin/app-icon/192?v=1',
    tag: alert.url || 'redox',
    renotify: true,
    data: { url: alert.url || '/admin' }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever a page of the admin itself.
  const wanted = new URL(event.notification.data?.url || '/admin', self.location.origin);
  const url = wanted.origin === self.location.origin && wanted.pathname.startsWith('/admin') ? wanted.href : new URL('/admin', self.location.origin).href;
  event.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((client) => new URL(client.url).pathname.startsWith('/admin'));
    if (!open) return self.clients.openWindow(url);
    await open.focus();
    return open.navigate ? open.navigate(url).catch(() => self.clients.openWindow(url)) : undefined;
  })());
});
