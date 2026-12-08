// Local server, no dependencies: serves the static site and hosts online rooms in memory.
//   npm start            → http://localhost:8080/
//   PORT=9000 npm start  → another port
// Production uses server/worker.js on Cloudflare instead; both wrap the same Room.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Room, newRoomCode, CODE_RE, MAX_MESSAGE_BYTES } from './room.js';
import { Limiter, tooManyMessage } from './limiter.js';
import { acceptWebSocket } from './websocket.js';
import { RatingStore, memoryStorage, runRatingJobs, playerKey } from './ratings.js';
import { netKeys, rotateSalts } from './limiter.js';
import { vapidFrom, runPushJobs } from './webpush.js';
import { LobbyStore, memoryKV } from './lobby.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.md': 'text/plain; charset=utf-8',
};

export function startServer({ port = 8080, now = Date.now, netOf, ratings = new RatingStore(memoryStorage()), vapid = vapidFrom(process.env), pushFetch, lobby = new LobbyStore(memoryKV()) } = {}) {
  // Network keys: a per-process random salt (rotated by day), held in memory only.
  let salts = {};
  netOf ??= (req) => netKeys(req.socket.remoteAddress, (salts = rotateSalts(salts, now())));
  // Push works locally only if VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are in the environment.
  const syncLobby = (room, gone = false) => {
    if (!room.data.listed) return;
    const summary = gone ? null : room.lobbySummary(now());
    const key = JSON.stringify(summary);
    if (key === room.data.lobbySent) return;
    room.data.lobbySent = key;
    if (summary) lobby.update(summary, now());
    else lobby.remove(room.data.code, now());
  };
  const afterRoom = (room) => {
    runRatingJobs(room, ratings, now());
    runPushJobs(room, vapid, pushFetch ? { fetch: pushFetch } : {});
    syncLobby(room);
  };
  // Ratings live in memory here (lost on restart); the Worker keeps them in a Durable Object.
  const rooms = new Map(); // code -> { room, timer }
  const limiters = new Map(); // client address -> Limiter (in memory; same rules as the Worker)
  const limiterFor = (req) => {
    const key = req.socket.remoteAddress || 'unknown';
    if (!limiters.has(key)) limiters.set(key, new Limiter());
    return limiters.get(key);
  };
  const playerLimiters = new Map(); // hashed player key -> Limiter (the createPlayer cap)
  const playerLimit = (pid) => {
    const key = playerKey(pid);
    if (!key) return { allowed: true };
    if (!playerLimiters.has(key)) playerLimiters.set(key, new Limiter());
    return playerLimiters.get(key).hit('createPlayer', now());
  };
  const tooMany = (res, bucket, v) => {
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': String(v.retryAfterSec) });
    res.end(JSON.stringify({ error: tooManyMessage(bucket, v.retryAfterSec) }));
  };
  let nextConnId = 1;

  const arm = (code) => {
    const entry = rooms.get(code);
    if (!entry) return;
    clearTimeout(entry.timer);
    const at = entry.room.nextAlarm(now());
    if (at == null) return;
    entry.timer = setTimeout(() => {
      const { expired } = entry.room.tick(now());
      if (expired) {
        syncLobby(entry.room, true);
        rooms.delete(code);
        return;
      }
      afterRoom(entry.room);
      arm(code);
    }, Math.max(0, at - now()));
    entry.timer.unref?.();
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let path = decodeURIComponent(url.pathname);

    if (req.method === 'GET' && path === '/api/push/key') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ key: vapid ? vapid.publicKey : null }));
      return;
    }
    const readJSON = () =>
      new Promise((resolve) => {
        let raw = '';
        req.on('data', (c) => (raw += c).length > 4096 && req.destroy());
        req.on('end', () => {
          try {
            resolve(JSON.parse(raw || '{}'));
          } catch {
            resolve({});
          }
        });
      });
    const sendJSON = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const createRoom = (opts) => {
      let code;
      do code = newRoomCode();
      while (rooms.has(code));
      const room = Room.create(code, now(), {}, opts);
      rooms.set(code, { room, timer: null });
      syncLobby(room);
      arm(code);
      return code;
    };

    if (req.method === 'POST' && path === '/api/rooms') {
      const body = await readJSON();
      const pv = playerLimit(body.pid);
      if (!pv.allowed) return tooMany(res, 'createPlayer', pv);
      const v = limiterFor(req).hit('create', now());
      if (!v.allowed) return tooMany(res, 'create', v);
      return sendJSON(201, { code: createRoom({ listed: !!body.listed }) });
    }
    if (req.method === 'GET' && path === '/api/lobby') return sendJSON(200, { tables: await lobby.list(now()) });

    // Leaderboard and reports: the same rules as the Worker (ratings live in memory here).
    if (req.method === 'GET' && path === '/api/leaderboard') return sendJSON(200, { board: await ratings.board(), weekly: await ratings.weeklyBoard(now()) });
    if (req.method === 'POST' && path === '/api/leaderboard/me') {
      const v = limiterFor(req).hit('profile', now());
      if (!v.allowed) return tooMany(res, 'profile', v);
      const body = await readJSON();
      const key = playerKey(body.pid);
      if (!key) return sendJSON(400, { error: 'Bad player' });
      if (body.listed === undefined) return sendJSON(200, await ratings.listing(key));
      return sendJSON(200, await ratings.setListing(key, { nick: body.nick, listed: !!body.listed }));
    }
    if (req.method === 'POST' && path === '/api/report') {
      const v = limiterFor(req).hit('report', now());
      if (!v.allowed) return tooMany(res, 'report', v);
      const body = await readJSON();
      return sendJSON(200, await ratings.reportFrom(body, req.socket.remoteAddress, now()));
    }
    if (path.startsWith('/api/admin/')) {
      const { adminOK } = await import('./worker.js');
      const headers = new Headers(Object.entries(req.headers).filter(([, v]) => typeof v === 'string'));
      if (!(await adminOK({ headers }, { ADMIN_TOKEN: process.env.ADMIN_TOKEN }))) return sendJSON(404, { error: 'Not found' });
      if (req.method === 'GET' && path === '/api/admin/reports') return sendJSON(200, { reports: await ratings.reviewQueue() });
      if (req.method === 'POST' && path === '/api/admin/resolve') {
        const body = await readJSON();
        if (!['hide', 'restore'].includes(body.action)) return sendJSON(400, { error: 'Bad action' });
        return sendJSON(200, await ratings.resolve(String(body.nick || ''), body.action));
      }
      return sendJSON(404, { error: 'Not found' });
    }
    if (req.method === 'POST' && path === '/api/quickmatch') {
      const body = await readJSON();
      const found = await lobby.match(Number(body.rating), now(), { provisional: !!body.provisional });
      if (found && rooms.has(found.code)) return sendJSON(200, { code: found.code, opened: false, gap: found.gap });
      const pv = playerLimit(body.pid);
      if (!pv.allowed) return tooMany(res, 'createPlayer', pv);
      const v = limiterFor(req).hit('create', now());
      if (!v.allowed) return tooMany(res, 'create', v);
      return sendJSON(201, { code: createRoom({ listed: true, quick: true }), opened: true });
    }
    const m = /^\/api\/rooms\/([A-Z0-9]{5})$/.exec(path);
    if (req.method === 'GET' && m) {
      const lim = limiterFor(req);
      const v = lim.peek('failedJoin', now());
      if (!v.allowed) return tooMany(res, 'failedJoin', v);
      if (!rooms.has(m[1])) lim.hit('failedJoin', now());
      res.writeHead(rooms.has(m[1]) ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ exists: rooms.has(m[1]) }));
      return;
    }

    if (path === '/' || path === '/web') {
      res.writeHead(302, { location: '/web/' + (url.search || '') }).end();
      return;
    }
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(root, path));
    // Only the browser-facing folders are served.
    if (!['/web/', '/engine/'].some((dir) => file.startsWith(root + dir))) {
      res.writeHead(404).end('Not found');
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });

  server.on('upgrade', (req, socket) => {
    const m = /^\/api\/rooms\/([A-Z0-9]{5})\/ws$/.exec(new URL(req.url, 'http://x').pathname);
    const lim = limiterFor(req);
    if (!lim.peek('failedJoin', now()).allowed) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      return;
    }
    const entry = m && CODE_RE.test(m[1]) && rooms.get(m[1]);
    if (!entry) {
      lim.hit('failedJoin', now());
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
      return;
    }
    const ws = acceptWebSocket(req, socket, { maxPayload: MAX_MESSAGE_BYTES });
    if (!ws) return;
    const id = String(nextConnId++);
    // Loopback (every local player) has no network key, so same-network holds never apply here.
    const ok = entry.room.connect(id, { send: (obj) => ws.send(JSON.stringify(obj)), net: netOf(req) }, now());
    if (!ok) return ws.close(1013);
    ws.onmessage = (text) => {
      entry.room.message(id, text, now());
      afterRoom(entry.room);
      arm(m[1]);
    };
    ws.onclose = () => {
      entry.room.disconnect(id, now());
      afterRoom(entry.room);
      arm(m[1]);
    };
  });

  return new Promise((resolveListen) => {
    server.listen(port, () => resolveListen({ server, rooms, ratings, lobby, port: server.address().port }));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { port } = await startServer({ port: Number(process.env.PORT) || 8080 });
  console.log(`Floating Bridge: http://localhost:${port}/  (local play and online rooms)`);
}
