// Service worker: lets the app open and play bots or hot-seat with no connection.
//
// What it caches: the app shell listed in ASSETS (this folder plus ../engine/), all same-origin.
// What it never touches (network only): anything cross-origin, which covers ROOM_SERVER_URL on
// workers.dev; any /api/ path, which covers the local room server and its WebSocket upgrades
// (WebSockets never pass through a service worker anyway); and anything that isn't a GET.
//
// Versioning: VERSION is a hash of every ASSETS file (scripts/sw-version.mjs writes it, and a test
// fails if it's stale). Each version serves only from its own cache, so a session never mixes old
// and new files. A new version installs in the background and then waits. Between hands, the page
// offers "Update ready" in the menu; only the player's tap posts SKIP_WAITING, and the page reloads
// on controllerchange. Nothing reloads by itself, and nothing is offered mid-hand.

const VERSION = 'fb-d68385e832';
const ASSETS = [
  './',
  'index.html',
  'app.js',
  'config.js',
  'install.js',
  'style.css',
  'manifest.webmanifest',
  'fonts/Inter-Regular.woff2',
  'fonts/Inter-SemiBold.woff2',
  'fonts/InterDisplay-Black.woff2',
  'art/blocks.svg',
  'art/terrazzo.svg',
  'icons/icon-32.png',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  '../engine/bots.js',
  '../engine/cards.js',
  '../engine/hotseat.js',
  '../engine/match.js',
  '../engine/names.js',
  '../engine/rating.js',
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
  // No skipWaiting here: an update waits until the player chooses to reload.
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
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
  // Pages (with or without ?room=…) are the cached index.html; everything else is looked up as is.
  const key = request.mode === 'navigate' ? 'index.html' : request;
  event.respondWith(
    caches
      .open(VERSION)
      .then((cache) => cache.match(key, { ignoreSearch: true }))
      .then((hit) => hit || fetch(request)),
  );
});

// For tests in Node (no effect in a browser).
if (typeof module === 'object' && module.exports) module.exports = { VERSION, ASSETS, cacheable };
