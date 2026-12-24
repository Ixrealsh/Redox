// Retired. The shop used to be installable and registered this worker for its
// offline page. Only the admin console is an app now (see /admin-sw.js), so a
// browser that still has this worker fetches this version, which clears the old
// offline cache and removes itself. Pages keep working normally throughout.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('redox-pwa-')).map((key) => caches.delete(key)));
    await self.registration.unregister();
  })());
});
