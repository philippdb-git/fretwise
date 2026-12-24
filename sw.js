// Offline cache. Bump VERSION when app files change so phones pick up the update.
const VERSION = 'fretwise-v55';
// The scripts and styles carry the version in their address (as in index.html), so a page can
// never get those of another version from a cache.
const V = VERSION.replace('fretwise-v', '?v=');
const FILES = ['./', 'index.html', 'app.css' + V, 'app.js' + V, 'music.js' + V, 'riffs.js' + V, 'songs.js' + V, 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

// Install: cache all app files, then take over without waiting for old tabs to close.
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(cache => cache.addAll(FILES.map(file => new Request(file, { cache: 'reload' }))))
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
  const versioned = new URL(e.request.url).searchParams.has('v');
  const cached = () => caches.match(e.request, { ignoreSearch: !versioned });
  // no-cache: always ask the server whether the file changed, instead of trusting the
  // browser's own cache (GitHub Pages lets it reuse files for 10 minutes).
  const network = fetch(e.request, { cache: 'no-cache' }).then(res => {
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
