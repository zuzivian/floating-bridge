// Cloudflare Worker + Durable Object adapter for online rooms.
// One Durable Object per room code. Uses the WebSocket Hibernation API so idle
// rooms cost nothing while sockets stay open. Deployed by hand: see DEPLOY.md.
//
// Routes:
//   POST /api/rooms              → { code }   create a room
//   GET  /api/rooms/:code        → { exists }
//   GET  /api/rooms/:code/ws     → WebSocket upgrade into that room

import { Room, newRoomCode, CODE_RE, MAX_MESSAGE_BYTES } from './room.js';

function allowedOrigin(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return null; // non-browser clients (curl, tests)
  const list = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.includes(origin) ? origin : false;
}

function json(body, status, origin) {
  const headers = { 'content-type': 'application/json' };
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

    if (request.method === 'POST' && url.pathname === '/api/rooms') {
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newRoomCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch(`https://room/init?code=${code}`, { method: 'POST' });
        if (res.status === 201) return json({ code }, 201, origin);
      }
      return json({ error: 'Could not allocate a room code' }, 503, origin);
    }

    const m = /^\/api\/rooms\/([A-Z0-9]{5})(\/ws)?$/.exec(url.pathname);
    if (m && CODE_RE.test(m[1])) {
      const stub = env.ROOMS.get(env.ROOMS.idFromName(m[1]));
      if (m[2]) {
        if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
        return stub.fetch(new Request('https://room/ws', request));
      }
      const res = await stub.fetch('https://room/exists');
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
      this.room.attach(att.id, this.connFor(ws, att.id), att.token ?? null, this.now());
    }
    this.room.reconcile(this.now());
    return this.room;
  }

  connFor(ws, id) {
    return {
      send: (obj) => {
        try {
          ws.send(JSON.stringify(obj));
        } catch {
          /* socket already closed */
        }
      },
      bind: (token) => ws.serializeAttachment({ id, token }),
    };
  }

  async save() {
    const room = this.room;
    await this.state.storage.put('room', room.toJSON());
    const at = room.nextAlarm(this.now());
    if (at == null) await this.state.storage.deleteAlarm();
    else await this.state.storage.setAlarm(at);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/init') {
      if (await this.load()) return new Response('exists', { status: 409 });
      this.room = Room.create(url.searchParams.get('code'), this.now());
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
      server.serializeAttachment({ id, token: null });
      if (!room.connect(id, this.connFor(server, id), this.now())) {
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
      await this.state.storage.deleteAll();
      this.room = null;
      return;
    }
    await this.save();
  }
}
