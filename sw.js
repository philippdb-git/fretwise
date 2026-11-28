// Offline cache. Bump VERSION when app files change so phones pick up the update.
const VERSION = 'fretwise-v11';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'music.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

// Install: cache all app files, then take over without waiting for old tabs to close.
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(cache => cache.addAll(FILES))
      .then(() => self.skipWaiting())
  );
});

// Activate: delete caches from older versions and control open pages right away.
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== VERSION).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Network first (so updates show up), cache as fallback when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(cache => cache.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
