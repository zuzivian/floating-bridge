// Service worker: lets the app open and play against bots with no connection.
//
// What it caches: the app shell listed in ASSETS (this folder plus ../engine/), all same-origin.
// What it never touches: anything cross-origin (the room server lives on another origin), any
// /api/ path, and anything that isn't a GET. Those go straight to the network, so online play
// always talks to the live server and never sees a stale answer.
//
// Strategy: pages are network-first (falling back to the cached page offline); other shell files
// are served from the cache and refreshed in the background. Bump VERSION when ASSETS changes.

const VERSION = 'fb-2026-12-01';
const ASSETS = [
  './',
  'index.html',
  'app.js',
  'config.js',
  'install.js',
  'style.css',
  'manifest.webmanifest',
  'fonts/Inter-Regular.woff',
  'fonts/Inter-SemiBold.woff',
  'fonts/InterDisplay-Black.woff',
  'art/blocks.svg',
  'art/terrazzo.svg',
  'icons/icon-32.png',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  '../engine/bots.js',
  '../engine/cards.js',
  '../engine/hotseat.js',
  '../engine/rng.js',
  '../engine/rules.js',
  '../engine/summary.js',
];

/** Should this request be answered from the cache at all? */
function cacheable(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  return true;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('fb-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!cacheable(request)) return; // network only
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) caches.open(VERSION).then((c) => c.put('index.html', res.clone()));
          return res;
        })
        .catch(() => caches.match('index.html', { ignoreSearch: true })),
    );
    return;
  }
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((hit) => {
      const refresh = fetch(request)
        .then((res) => {
          if (res.ok) caches.open(VERSION).then((c) => c.put(request, res.clone()));
          return res;
        })
        .catch(() => hit);
      if (hit) {
        event.waitUntil(refresh.catch(() => {}));
        return hit;
      }
      return refresh;
    }),
  );
});

// For tests in Node (no effect in a browser).
if (typeof module === 'object' && module.exports) module.exports = { VERSION, ASSETS, cacheable };
