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

const VERSION = 'fb-54552f6bcc';
const ASSETS = [
  './',
  'index.html',
  'ladder.html',
  'ladder.js',
  'app.js',
  'autosit.js',
  'coach.js',
  'practice.js',
  'lessons.js',
  'config.js',
  'install.js',
  'profile.js',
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
  '../engine/matchmaking.js',
  '../engine/names.js',
  '../engine/rating.js',
  '../engine/reactions.js',
  '../engine/rng.js',
  '../engine/rules.js',
  '../engine/summary.js',
  '../engine/table.js',
];

/** Should this request be answered from the cache at all? */
function cacheable(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  return true;
}

/** Which cached page answers this navigation? */
function pageFor(request) {
  return new URL(request.url).pathname.endsWith('/ladder.html') ? 'ladder.html' : 'index.html';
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

// "Your turn" notifications (online rooms, opt-in from the menu). The room server sends an
// encrypted payload { title, body, room, tag }; tapping it opens or focuses that room.
self.addEventListener('push', (event) => {
  let m = {};
  try {
    m = event.data ? event.data.json() : {};
  } catch {
    /* not JSON: show the generic text */
  }
  const room = typeof m.room === 'string' && /^[A-Z0-9]{5}$/.test(m.room) ? m.room : null;
  event.waitUntil(
    self.registration.showNotification(String(m.title || 'Floating Bridge').slice(0, 60), {
      body: String(m.body || "It's your turn.").slice(0, 200),
      tag: room ? `fb-${room}` : 'fb-turn', // one notification per room, replaced by the next
      renotify: true,
      icon: 'icons/icon-192.png',
      data: { room },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const room = event.notification.data?.room || null;
  const target = new URL(room ? `./?room=${room}` : './', self.registration.scope).href;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const same = wins.find((w) => !room || new URL(w.url).searchParams.get('room') === room);
      if (same) return same.focus();
      return self.clients.openWindow(target);
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!cacheable(request)) return; // network only
  // Pages (with or without ?room=…) are the cached index.html, except the ladder, which is its own
  // page; everything else is looked up as is.
  const key = request.mode === 'navigate' ? pageFor(request) : request;
  event.respondWith(
    caches
      .open(VERSION)
      .then((cache) => cache.match(key, { ignoreSearch: true }))
      .then((hit) => hit || fetch(request)),
  );
});

// For tests in Node (no effect in a browser).
if (typeof module === 'object' && module.exports) module.exports = { VERSION, ASSETS, cacheable };
