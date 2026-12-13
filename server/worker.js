// Cloudflare Worker + Durable Object adapter for online rooms.
// One Durable Object per room code. Uses the WebSocket Hibernation API so idle
// rooms cost nothing while sockets stay open. Deployed automatically on merge to master (Workers Builds): see DEPLOY.md.
//
// Routes:
//   POST /api/rooms              → { code }   create a room
//   GET  /api/rooms/:code        → { exists }
//   GET  /api/rooms/:code/ws     → WebSocket upgrade into that room
//   GET  /api/lobby              → { tables: [...] } open tables with a free seat
//   POST /api/quickmatch         → { code } the best open quick-match table for { rating }, or a new one
//   POST /api/rooms with { listed: true } lists the new room in the lobby
//   GET  /api/leaderboard        → { board: [...] } opted-in players with established ratings
//   POST /api/leaderboard/me     { pid, nick, listed } → list or unlist yourself; { pid } → your listing
//   POST /api/report             { nick, reason } → report a nickname on the board (rate-limited)
//   GET  /api/admin/reports, POST /api/admin/resolve: review, only with the ADMIN_TOKEN secret
//   GET  /api/push/key           → { key } the VAPID public key, or { key: null } while push isn't set up
// Ratings are not reachable from outside: only RoomDO talks to RatingsDO.

import { Room, newRoomCode, CODE_RE, MAX_MESSAGE_BYTES } from './room.js';
import { Limiter, limiterName, LIMITER_UNSET_MESSAGE, netKeys, rotateSalts, tooManyMessage } from './limiter.js';
import { RatingStore, runRatingJobs, playerKey } from './ratings.js';
import { vapidFrom, runPushJobs } from './webpush.js';
import { LobbyStore } from './lobby.js';

function allowedOrigin(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return null; // non-browser clients (curl, tests)
  const list = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.includes(origin) ? origin : false;
}

/** Bearer ADMIN_TOKEN, compared in constant time (on hashes, so lengths don't leak either). */
export async function adminOK(request, env) {
  const want = env.ADMIN_TOKEN;
  const got = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!want || want.length < 16 || !got) return false;
  const h = async (x) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x)));
  const [a, b] = await Promise.all([h(want), h(got)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function json(body, status, origin, extra = {}) {
  const headers = { 'content-type': 'application/json', ...extra };
  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers.vary = 'origin';
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request, env);
    if (origin === false) return new Response('Origin not allowed', { status: 403 });

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin || '*',
          'access-control-allow-methods': 'GET, POST',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '86400',
        },
      });
    }

    // Per-client limits live in one LimiterDO per client address, named under the LIMITER_SALT secret.
    // Without the secret, every rate-limited request is refused (fail closed): see limiter.js.
    const name = limiterName(request.headers.get('cf-connecting-ip'), env.LIMITER_SALT);
    const limiter = name ? env.LIMITER.get(env.LIMITER.idFromName(name)) : null;
    const limit = async (op, bucket) => (limiter ? (await limiter.fetch(`https://limiter/${op}?bucket=${bucket}`, { method: 'POST' })).json() : { allowed: false, unset: true });
    // Opening tables is also capped per player (device ID, hashed), whatever network they're on.
    const playerLimit = async (pid) => {
      if (!limiter) return { allowed: false, unset: true }; // fail closed, and count nothing
      const key = playerKey(pid);
      if (!key) return { allowed: true };
      const stub = env.LIMITER.get(env.LIMITER.idFromName(key));
      return (await stub.fetch('https://limiter/hit?bucket=createPlayer', { method: 'POST' })).json();
    };
    const tooMany = (bucket, v) =>
      v.unset
        ? json({ error: LIMITER_UNSET_MESSAGE }, 503, origin)
        : json({ error: tooManyMessage(bucket, v.retryAfterSec) }, 429, origin, { 'retry-after': String(v.retryAfterSec) });

    if (request.method === 'GET' && url.pathname === '/api/push/key') {
      const vapid = vapidFrom(env);
      return json({ key: vapid ? vapid.publicKey : null }, 200, origin);
    }

    const lobby = env.LOBBY ? env.LOBBY.get(env.LOBBY.idFromName('global')) : null;
    const createRoom = async ({ listed = false, quick = false } = {}) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newRoomCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch(`https://room/init?code=${code}${listed ? '&listed=1' : ''}${quick ? '&quick=1' : ''}`, { method: 'POST' });
        if (res.status === 201) return code;
      }
      return null;
    };

    if (request.method === 'POST' && url.pathname === '/api/rooms') {
      const body = await request.json().catch(() => ({}));
      const pv = await playerLimit(body?.pid);
      if (!pv.allowed) return tooMany('createPlayer', pv);
      const v = await limit('hit', 'create');
      if (!v.allowed) return tooMany('create', v);
      const code = await createRoom({ listed: !!body?.listed && !!lobby });
      return code ? json({ code }, 201, origin) : json({ error: 'Could not allocate a room code' }, 503, origin);
    }

    // ---------- leaderboard and reports (all in the one RatingsDO) ----------
    const ratings = env.RATINGS ? env.RATINGS.get(env.RATINGS.idFromName('global')) : null;
    const askRatings = async (op, body) => (await ratings.fetch(`https://ratings/${op}`, { method: 'POST', body: JSON.stringify(body ?? {}) })).json();

    if (request.method === 'GET' && url.pathname === '/api/leaderboard') {
      return json(ratings ? await askRatings('board') : { board: [] }, 200, origin);
    }
    if (request.method === 'POST' && url.pathname === '/api/leaderboard/me') {
      if (!ratings) return json({ error: 'Ratings are not available' }, 404, origin);
      const v = await limit('hit', 'profile');
      if (!v.allowed) return tooMany('profile', v);
      const body = await request.json().catch(() => ({}));
      const key = playerKey(body?.pid); // the device's secret ID, hashed at once and never stored raw
      if (!key) return json({ error: 'Bad player' }, 400, origin);
      if (body.listed === undefined) return json(await askRatings('listing', { key }), 200, origin);
      return json(await askRatings('setListing', { key, nick: body.nick, listed: !!body.listed }), 200, origin);
    }
    if (request.method === 'POST' && url.pathname === '/api/report') {
      if (!ratings) return json({ error: 'Reports are not available' }, 404, origin);
      const v = await limit('hit', 'report');
      if (!v.allowed) return tooMany('report', v);
      const body = await request.json().catch(() => ({}));
      // The address goes only to RatingsDO, which keys it under its own secret salt and keeps only that.
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      return json(await askRatings('report', { nick: body?.nick, reason: body?.reason, ip }), 200, origin);
    }
    if (url.pathname.startsWith('/api/admin/')) {
      // Review is dark unless Nat sets the ADMIN_TOKEN secret; a wrong or missing token looks the same as no route.
      if (!ratings || !(await adminOK(request, env))) return new Response('Not found', { status: 404 });
      if (request.method === 'GET' && url.pathname === '/api/admin/reports') return json(await askRatings('review'), 200, null);
      if (request.method === 'POST' && url.pathname === '/api/admin/resolve') {
        const body = await request.json().catch(() => ({}));
        return json(await askRatings('resolve', { nick: body?.nick, action: body?.action }), 200, null);
      }
      return new Response('Not found', { status: 404 });
    }

    if (request.method === 'GET' && url.pathname === '/api/lobby') {
      if (!lobby) return json({ tables: [] }, 200, origin);
      return json(await (await lobby.fetch('https://lobby/list')).json(), 200, origin);
    }

    if (request.method === 'POST' && url.pathname === '/api/quickmatch') {
      if (!lobby) return json({ error: 'Quick match is not available' }, 404, origin);
      const body = await request.json().catch(() => ({}));
      const rating = Number(body?.rating);
      const found = await (await lobby.fetch('https://lobby/match', { method: 'POST', body: JSON.stringify({ rating, provisional: !!body?.provisional }) })).json();
      if (found.code) return json({ code: found.code, opened: false, gap: found.gap }, 200, origin);
      // Nobody waiting at a similar level: open a new quick-match table (counts as creating a room).
      const pv = await playerLimit(body?.pid);
      if (!pv.allowed) return tooMany('createPlayer', pv);
      const v = await limit('hit', 'create');
      if (!v.allowed) return tooMany('create', v);
      const code = await createRoom({ listed: true, quick: true });
      return code ? json({ code, opened: true }, 201, origin) : json({ error: 'Could not allocate a room code' }, 503, origin);
    }

    const m = /^\/api\/rooms\/([A-Z0-9]{5})(\/ws)?$/.exec(url.pathname);
    if (m && CODE_RE.test(m[1])) {
      // A client that has guessed too many unknown codes is refused every lookup until the window ends.
      const v = await limit('peek', 'failedJoin');
      if (!v.allowed) return tooMany('failedJoin', v);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(m[1]));
      if (m[2]) {
        if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
        const res = await stub.fetch(new Request('https://room/ws', request));
        if (res.status === 404) await limit('hit', 'failedJoin');
        return res;
      }
      const res = await stub.fetch('https://room/exists');
      if (res.status !== 200) await limit('hit', 'failedJoin');
      return json({ exists: res.status === 200 }, res.status === 200 ? 200 : 404, origin);
    }
    return new Response('Not found', { status: 404 });
  },
};

/**
 * Durable Object. Written in the constructor(state, env) style so it does not
 * import `cloudflare:workers` and can be unit-tested in Node with a fake state.
 */
export class RoomDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.room = null; // loaded lazily; rebuilt after hibernation
    this.nextId = 1;
  }

  now() {
    return Date.now();
  }

  /** Load room data and re-attach every socket that survived hibernation. */
  async load() {
    if (this.room) return this.room;
    const data = await this.state.storage.get('room');
    if (!data) return null;
    this.room = Room.fromJSON(data);
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      if (!att.id) continue;
      this.nextId = Math.max(this.nextId, Number(att.id) + 1);
      this.room.attach(att.id, this.connFor(ws, att.id, att.net ?? null), att.token ?? null, this.now());
    }
    this.room.reconcile(this.now());
    return this.room;
  }

  /** This room's network-key salts (limiter.js), rotated by UTC day; kept beside the room, never in it. */
  async netSalts() {
    const had = (await this.state.storage.get('netSalts')) || {};
    const salts = rotateSalts(had, this.now());
    if (JSON.stringify(salts) !== JSON.stringify(had)) await this.state.storage.put('netSalts', salts);
    return salts;
  }

  /** `net`: the socket's network keys (limiter.js netKeys), kept in the socket's attachment across hibernation. */
  connFor(ws, id, net = null) {
    return {
      net,
      send: (obj) => {
        try {
          ws.send(JSON.stringify(obj));
        } catch {
          /* socket already closed */
        }
      },
      bind: (token) => ws.serializeAttachment({ id, token, net }),
    };
  }

  /** The one RatingsDO, as a store (lookup / rate). Absent in tests that don't bind it. */
  ratings() {
    const ns = this.env?.RATINGS;
    if (!ns) return null;
    const stub = ns.get(ns.idFromName('global'));
    const call = async (op, body) => {
      const res = await stub.fetch(`https://ratings/${op}`, { method: 'POST', body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`ratings ${op}: ${res.status}`);
      return res.json();
    };
    return { lookup: (keys) => call('lookup', { keys }), rate: (seats, result) => call('rate', { seats, result }), rateHand: (seats, result) => call('rateHand', { seats, result }) };
  }

  async save() {
    const room = this.room;
    const store = this.ratings();
    if (store) await runRatingJobs(room, store, this.now());
    else room.takeRatingJobs();
    await runPushJobs(room, vapidFrom(this.env)); // VAPID keys are Worker secrets; without them push is off
    await this.syncLobby(room);
    await this.state.storage.put('room', room.toJSON());
    const at = room.nextAlarm(this.now());
    if (at == null) await this.state.storage.deleteAlarm();
    else await this.state.storage.setAlarm(at);
  }

  /** A listed room tells the lobby when its public summary changes (and nothing when it doesn't). */
  async syncLobby(room, gone = false) {
    const ns = this.env?.LOBBY;
    if (!ns || !room?.data.listed) return;
    const summary = gone ? null : room.lobbySummary(this.now());
    const key = JSON.stringify(summary);
    if (key === room.data.lobbySent) return;
    try {
      const stub = ns.get(ns.idFromName('global'));
      if (summary) await stub.fetch('https://lobby/update', { method: 'POST', body: key });
      else await stub.fetch('https://lobby/remove', { method: 'POST', body: JSON.stringify({ code: room.data.code }) });
      room.data.lobbySent = key;
    } catch (e) {
      console.warn('lobby:', e?.message || e); // the lobby is a convenience: never block the room
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/init') {
      if (await this.load()) return new Response('exists', { status: 409 });
      this.room = Room.create(url.searchParams.get('code'), this.now(), {}, { listed: url.searchParams.get('listed') === '1', quick: url.searchParams.get('quick') === '1' });
      await this.save();
      return new Response('created', { status: 201 });
    }
    const room = await this.load();
    if (!room) return new Response('No such room', { status: 404 });
    if (url.pathname === '/exists') return new Response('ok', { status: 200 });

    if (url.pathname === '/ws') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.state.acceptWebSocket(server);
      const id = String(this.nextId++);
      // The client's network, keyed at once under this room's secret salts: the address is never stored.
      const net = netKeys(request.headers.get('cf-connecting-ip'), await this.netSalts());
      server.serializeAttachment({ id, token: null, net });
      if (!room.connect(id, this.connFor(server, id, net), this.now())) {
        server.close(1013, 'Room is full');
      }
      await this.save();
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws, message) {
    const room = await this.load();
    if (!room) return ws.close(1011, 'Room gone');
    const att = ws.deserializeAttachment() || {};
    const text = typeof message === 'string' ? message : '';
    if (text.length > MAX_MESSAGE_BYTES) return ws.close(1009, 'Too large');
    room.message(att.id, text, this.now());
    await this.save();
  }

  async webSocketClose(ws) {
    try {
      ws.close(1000, 'bye'); // complete the close handshake (needed on older compatibility dates)
    } catch {
      /* already closed */
    }
    const room = await this.load();
    if (!room) return;
    const att = ws.deserializeAttachment() || {};
    room.disconnect(att.id, this.now());
    await this.save();
  }

  async webSocketError(ws) {
    return this.webSocketClose(ws);
  }

  async alarm() {
    const room = await this.load();
    if (!room) return;
    const { expired } = room.tick(this.now());
    if (expired) {
      await this.syncLobby(room, true);
      await this.state.storage.deleteAll();
      this.room = null;
      return;
    }
    await this.save();
  }
}

/**
 * Per-client rate limits. One instance per hashed client address (no raw IPs stored); counters are
 * deleted by an alarm once their window ends. Same constructor(state, env) style as RoomDO.
 */
export class LimiterDO {
  constructor(state) {
    this.state = state;
  }

  now() {
    return Date.now();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const bucket = url.searchParams.get('bucket');
    const lim = new Limiter((await this.state.storage.get('l')) || {});
    let verdict;
    try {
      verdict = url.pathname === '/hit' ? lim.hit(bucket, this.now()) : lim.peek(bucket, this.now());
    } catch {
      return new Response('Bad bucket', { status: 400 });
    }
    await this.state.storage.put('l', lim.toJSON());
    const at = lim.expiresAt();
    if (at) await this.state.storage.setAlarm(at);
    return new Response(JSON.stringify(verdict), { headers: { 'content-type': 'application/json' } });
  }

  async alarm() {
    const lim = new Limiter((await this.state.storage.get('l')) || {});
    if (!lim.expiresAt() || lim.expiresAt() <= this.now()) await this.state.storage.deleteAll();
    else await this.state.storage.setAlarm(lim.expiresAt());
  }
}

/**
 * Player ratings for the whole service: one instance (idFromName('global')), so each update is a
 * single-threaded read-modify-write and two rooms can't race on one player. Holds only hashed player
 * keys and { rating, games }; rooms send keys, never raw IDs. Same constructor(state, env) style as RoomDO.
 */
export class RatingsDO {
  constructor(state) {
    this.store = new RatingStore(state.storage);
  }

  async fetch(request) {
    const url = new URL(request.url);
    let body;
    try {
      body = await request.json();
    } catch {
      return new Response('Bad JSON', { status: 400 });
    }
    let out;
    const now = Date.now();
    if (url.pathname === '/lookup' && Array.isArray(body?.keys)) out = await this.store.lookup(body.keys.slice(0, 4));
    else if (url.pathname === '/rate' && Array.isArray(body?.seats) && body.seats.length === 4 && body.result) out = await this.store.rate(body.seats, body.result);
    else if (url.pathname === '/rateHand' && Array.isArray(body?.seats) && body.seats.length === 4 && body.result) out = await this.store.rateHand(body.seats, body.result);
    else if (url.pathname === '/board') out = { board: await this.store.board(), weekly: await this.store.weeklyBoard(now) };
    else if (url.pathname === '/listing' && body?.key) out = await this.store.listing(body.key);
    else if (url.pathname === '/setListing' && body?.key) out = await this.store.setListing(body.key, body);
    else if (url.pathname === '/report' && typeof body?.ip === 'string') out = await this.store.reportFrom({ nick: body.nick, reason: body.reason }, body.ip, now);
    else if (url.pathname === '/review') out = { reports: await this.store.reviewQueue() };
    else if (url.pathname === '/resolve' && ['hide', 'restore'].includes(body?.action)) out = await this.store.resolve(String(body.nick || ''), body.action);
    else return new Response('Bad request', { status: 400 });
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
  }
}

/**
 * The public lobby: open tables and "find a game". One instance for the service
 * (idFromName('global')). Holds only lobby summaries (code, seats, people, average rating, playing),
 * which go stale after 10 minutes without a report. Same constructor(state, env) style as RoomDO.
 */
export class LobbyDO {
  constructor(state) {
    this.store = new LobbyStore(state.storage);
  }

  now() {
    return Date.now();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const reply = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/list') return reply({ tables: await this.store.list(this.now()) });
    const body = await request.json().catch(() => null);
    if (!body) return reply({ error: 'Bad JSON' }, 400);
    if (url.pathname === '/update') return reply({ ok: await this.store.update(body, this.now()) });
    if (url.pathname === '/remove') return (await this.store.remove(String(body.code), this.now()), reply({ ok: true }));
    if (url.pathname === '/match') return reply((await this.store.match(Number(body.rating), this.now(), { provisional: !!body.provisional })) ?? { code: null });
    return reply({ error: 'Not found' }, 404);
  }
}
