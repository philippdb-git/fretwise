// Offline cache. Bump VERSION when app files change so phones pick up the update.
const VERSION = 'fretwise-v38';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'music.js', 'riffs.js', 'songs.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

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

// Network first (so updates show up), cache as fallback when offline. Only good answers
// are cached, so an error page or a Wi-Fi login page never replaces the app. On a slow
// connection the cached copy is used after a few seconds; the network answer still updates
// the cache when it arrives.
const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const cached = () => caches.match(e.request, { ignoreSearch: true });
  const network = fetch(e.request).then(res => {
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(VERSION).then(cache => cache.put(e.request, copy));
    }
    return res;
  });
  const offline = network.catch(() => cached());
  const slow = new Promise(resolve => setTimeout(resolve, NETWORK_TIMEOUT_MS))
    .then(cached)
    .then(copy => copy || offline); // nothing cached yet: keep waiting for the network
  e.respondWith(Promise.race([offline, slow]));
});
