// Service worker: lets the app open and play bots or hot-seat with no connection.
//
// What it caches: the app shell listed in ASSETS (this folder plus ../engine/), all same-origin.
// What it never touches (network only): anything cross-origin, which covers ROOM_SERVER_URL on
// workers.dev; any /api/ path, which covers the local room server and its WebSocket upgrades
// (WebSockets never pass through a service worker anyway); and anything that isn't a GET.
//
// Versioning: VERSION is a hash of every ASSETS file (scripts/sw-version.mjs writes it, and a test
// fails if it's stale). A new version takes over as soon as it has installed, so the next page load,
// even a plain reload, is the new one. It used to wait for a tap in the menu, and people who never
// finished a hand never saw it. Pages already open are left alone:
// - Every page keeps the version it loaded. This worker remembers which that is and answers the page
//   from that version's cache, so no page ever mixes old and new files, even one still loading.
// - Nothing here reloads a page, except when its player taps "Update ready" in a build from before this.
//   Newer pages decide for themselves (web/install.js, shouldReloadNow): only if nobody has touched them.
// - A version's cache goes once no open page uses it.

const VERSION = 'fb-44172513d0';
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
  'cue.js',
  'pictures.js',
  'config.js',
  'install.js',
  'profile.js',
  'style.css',
  'start.css',
  'start.js',
  'qr.js',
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

// Which version each open page loaded: { active, prev, pages: { [client id]: version }, old: [caches] }.
// `prev` is the version this one replaced, `old` the older caches still kept. Kept in a cache entry, because the browser stops and restarts workers.
const NOTES = 'bridge-page-versions';
// Older browsers don't say which page a navigation makes; there, an unknown page counts as ours.
const NAMES_PAGES = typeof FetchEvent === 'function' && 'resultingClientId' in FetchEvent.prototype;
let notes = null;
const readNotes = () =>
  (notes ??= caches
    .open(NOTES)
    .then((c) => c.match('./page-versions.json'))
    .then((r) => (r ? r.json() : null))
    .catch(() => null)
    .then((n) => ({ active: n?.active ?? null, prev: n?.prev ?? null, pages: n?.pages ?? {}, old: n?.old ?? [] })));
const saveNotes = async () => {
  const n = await readNotes();
  const c = await caches.open(NOTES);
  await c.put('./page-versions.json', new Response(JSON.stringify(n)));
};

async function versionOf(clientId) {
  const { pages, prev } = await readNotes();
  // An unlisted page was opened by the old version just as this one took over, so it's an old page.
  if (clientId && !pages[clientId]) pages[clientId] = NAMES_PAGES && prev ? prev : VERSION;
  return pages[clientId] ?? VERSION;
}

/** Forget pages that have closed, and drop old caches nobody needs. Newer ones (still installing) stay. */
async function tidy() {
  const n = await readNotes();
  const open = new Set((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((c) => c.id));
  // A page opening right now isn't in the list yet, so our own newest entries stay whatever it says.
  const closed = Object.keys(n.pages).filter((id) => !open.has(id));
  const recent = closed.filter((id) => n.pages[id] === VERSION).slice(-20);
  for (const id of closed) if (!recent.includes(id)) delete n.pages[id];
  const needed = new Set(Object.values(n.pages));
  n.old = n.old.filter((k) => needed.has(k) || (caches.delete(k), false));
  if (!n.old.includes(n.prev)) n.prev = null;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      // Ask the server about every file: a copy the browser kept from an older version must not get in.
      await cache.addAll(ASSETS.map((a) => new Request(a, { cache: 'no-cache' })));
      // If a deploy landed while we were fetching, these files may be a mix. Give up; the browser will
      // find the newer worker on the next visit.
      const now = await fetch('sw.js', { cache: 'no-store' }).then((r) => r.text(), () => '');
      const latest = /const VERSION = '([^']+)'/.exec(now)?.[1];
      if (latest && latest !== VERSION) {
        await caches.delete(VERSION);
        throw new Error('A newer version was published while this one was installing');
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'SKIP_WAITING') return;
  self.skipWaiting();
  // A build from before this one: its player tapped "Update ready", and it's waiting for a takeover that
  // has already happened. Reload it for them.
  if (event.source?.navigate) event.waitUntil(event.source.navigate(event.source.url).catch(() => {}));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const before = await readNotes();
      const old = (await caches.keys()).filter((k) => k.startsWith('fb-') && k !== VERSION);
      // The version we replace: as noted, or for builds that kept no notes the oldest cache (an active
      // worker made its own before any later one arrived).
      const prev = old.includes(before.active) ? before.active : before.active === VERSION ? null : old[0] ?? null;
      const pages = {};
      // At this point the pages under this worker are the ones the old version had; the rest came from the network.
      for (const c of await self.clients.matchAll({ type: 'window' })) pages[c.id] = before.pages[c.id] ?? prev ?? VERSION;
      for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) pages[c.id] ??= VERSION;
      // `prev` stays among the old caches for a page that is just opening; the next visit tidies up.
      const needed = new Set([prev, ...Object.values(pages)]);
      notes = Promise.resolve({ active: VERSION, prev, pages, old: old.filter((k) => needed.has(k) || (caches.delete(k), false)) });
      await saveNotes();
      await self.clients.claim();
    })(),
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
  // page; everything else is looked up as is. A new page is always this version's.
  const opening = request.mode === 'navigate';
  const key = opening ? pageFor(request) : request;
  const noted = opening
    ? readNotes().then((n) => {
        if (event.resultingClientId) n.pages[event.resultingClientId] = VERSION;
        return VERSION;
      })
    : versionOf(event.clientId);
  event.respondWith(
    noted
      .then((version) => caches.open(version))
      .then((cache) => cache.match(key, { ignoreSearch: true }))
      .then((hit) => hit || fetch(request)),
  );
  if (opening) event.waitUntil(noted.then(tidy).then(saveNotes).catch(() => {}));
});

// For tests in Node (no effect in a browser).
if (typeof module === 'object' && module.exports) module.exports = { VERSION, ASSETS, cacheable };
