import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startServer } from '../server/local.js';
import worker, { RoomDO, LimiterDO } from '../server/worker.js';
import { netKeys } from '../server/limiter.js';
// A fresh random rate-limit salt per run: the real one is a Worker secret, never in the repo.
const TEST_LIMITER_SALT = `${crypto.randomUUID()}${crypto.randomUUID()}`;

// ---------- local Node server over real sockets ----------

describe('local server (real WebSockets)', () => {
  let srv;
  let base;
  before(async () => {
    srv = await startServer({ port: 0 });
    base = `http://127.0.0.1:${srv.port}`;
  });
  after(() => srv.server.close());

  function open(code) {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/${code}/ws`);
    const inbox = [];
    const waiters = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      inbox.push(m);
      for (const w of [...waiters]) if (w.pred(m)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(m));
    };
    const next = (pred) =>
      new Promise((resolve, reject) => {
        const hit = inbox.find(pred);
        if (hit) return resolve(hit);
        waiters.push({ pred, resolve });
        setTimeout(() => reject(new Error('timeout waiting for message')), 4000);
      });
    const opened = new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    return { ws, inbox, next, opened, send: (o) => ws.send(JSON.stringify(o)) };
  }

  test('serves the static client', async () => {
    const res = await fetch(`${base}/web/index.html`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Floating Bridge/);
    assert.equal((await fetch(`${base}/web/config.js`)).status, 200);
    assert.equal((await fetch(`${base}/../package.json`)).status, 404);
  });

  test('create, join, sit, start, reconnect', async () => {
    const res = await fetch(`${base}/api/rooms`, { method: 'POST' });
    assert.equal(res.status, 201);
    const { code } = await res.json();
    assert.match(code, /^[A-Z2-9]{5}$/);
    assert.deepEqual(await (await fetch(`${base}/api/rooms/${code}`)).json(), { exists: true });
    assert.equal((await fetch(`${base}/api/rooms/ZZZZZ`)).status, 404);

    const a = open(code);
    await a.opened;
    a.send({ t: 'hello', name: 'Ana' });
    const { token } = await a.next((m) => m.t === 'welcome');
    a.send({ t: 'sit', seat: 0 });
    await a.next((m) => m.t === 'state' && m.you === 0);
    a.send({ t: 'start', config: { washRule: 'off' } });
    const s1 = await a.next((m) => m.t === 'state' && m.view);
    assert.equal(s1.view.hand.length, 13);
    assert.equal(s1.view.hands, undefined);

    a.ws.close();
    await new Promise((r) => setTimeout(r, 100));

    const b = open(code);
    await b.opened;
    b.send({ t: 'hello', name: 'Ana', token });
    const w = await b.next((m) => m.t === 'welcome');
    assert.equal(w.seat, 0);
    const s2 = await b.next((m) => m.t === 'state' && m.view);
    assert.deepEqual(s2.view.hand.slice().sort(), s1.view.hand.slice().sort());
    b.ws.close();
  });

  test('unknown room refuses the upgrade', async () => {
    const c = open('ZZZZZ');
    await assert.rejects(c.opened);
  });

  test('oversized frames close the socket', async () => {
    const { code } = await (await fetch(`${base}/api/rooms`, { method: 'POST' })).json();
    const c = open(code);
    await c.opened;
    const closed = new Promise((r) => (c.ws.onclose = (e) => r(e.code)));
    c.ws.send('x'.repeat(10_000));
    assert.equal(await closed, 1009);
  });
});

// ---------- Durable Object adapter with a fake runtime ----------

class FakeWS {
  constructor() {
    this.sent = [];
    this.att = null;
    this.closed = null;
  }
  send(s) {
    this.sent.push(JSON.parse(s));
  }
  close(code) {
    this.closed = code;
  }
  serializeAttachment(a) {
    this.att = structuredClone(a);
  }
  deserializeAttachment() {
    return this.att;
  }
}

class FakeState {
  constructor() {
    this.store = new Map();
    this.sockets = [];
    this.alarmAt = null;
    this.storage = {
      get: async (k) => structuredClone(this.store.get(k)),
      put: async (k, v) => void this.store.set(k, structuredClone(v)),
      deleteAll: async () => void this.store.clear(),
      setAlarm: async (t) => void (this.alarmAt = t),
      deleteAlarm: async () => void (this.alarmAt = null),
    };
  }
  acceptWebSocket(ws) {
    this.sockets.push(ws);
  }
  getWebSockets() {
    return this.sockets.filter((s) => s.closed == null);
  }
}

describe('Durable Object adapter (fake runtime)', () => {
  // Minimal stand-ins for Workers-only globals.
  before(() => {
    globalThis.WebSocketPair = class {
      constructor() {
        this[0] = new FakeWS();
        this[1] = new FakeWS();
      }
    };
  });
  after(() => delete globalThis.WebSocketPair);

  const RealResponse = globalThis.Response;
  function upgrade(dobj, headers = {}) {
    // Node's Response rejects status 101; capture what the DO returns instead.
    globalThis.Response = class {
      constructor(body, init = {}) {
        this.status = init.status;
        this.webSocket = init.webSocket;
      }
    };
    return dobj.fetch(new Request('https://room/ws', { headers })).finally(() => (globalThis.Response = RealResponse));
  }

  test('init, connect, play, hibernate, reconnect', async () => {
    const state = new FakeState();
    let dobj = new RoomDO(state, {});
    assert.equal((await dobj.fetch(new Request('https://room/init?code=ABCDE', { method: 'POST' }))).status, 201);
    assert.equal((await dobj.fetch(new Request('https://room/init?code=ABCDE', { method: 'POST' }))).status, 409);
    assert.equal((await dobj.fetch(new Request('https://room/exists'))).status, 200);

    const res = await upgrade(dobj);
    assert.equal(res.status, 101);
    const server = state.sockets[0];
    await dobj.webSocketMessage(server, JSON.stringify({ t: 'hello', name: 'Ana' }));
    const token = server.sent.find((m) => m.t === 'welcome').token;
    assert.deepEqual(server.att, { id: '1', token, net: null });
    await dobj.webSocketMessage(server, JSON.stringify({ t: 'sit', seat: 0 }));
    await dobj.webSocketMessage(server, JSON.stringify({ t: 'start', config: { washRule: 'off' } }));
    const hand = server.sent.findLast((m) => m.t === 'state').view.hand;
    assert.equal(hand.length, 13);
    assert.ok(state.alarmAt, 'alarm armed for bots');

    // Hibernation: a fresh object instance, same storage and sockets.
    dobj = new RoomDO(state, {});
    await dobj.alarm();
    assert.ok(state.store.get('room').game, 'state persisted');

    // Disconnect, then reconnect on a new socket with the same token.
    await dobj.webSocketClose(server);
    assert.equal(state.store.get('room').seats[0].disconnectedAt != null, true);
    await upgrade(dobj);
    const s2 = state.sockets[1];
    await dobj.webSocketMessage(s2, JSON.stringify({ t: 'hello', token }));
    assert.equal(s2.sent.find((m) => m.t === 'welcome').seat, 0);
    assert.deepEqual(s2.sent.findLast((m) => m.t === 'state').view.hand.length > 0, true);
    assert.equal(state.store.get('room').seats[0].disconnectedAt, null);
  });

  test('the client network is kept only as keys under the room\'s secret salt, across hibernation', async () => {
    const state = new FakeState();
    let dobj = new RoomDO(state, {});
    await dobj.fetch(new Request('https://room/init?code=ABCDE', { method: 'POST' }));
    await upgrade(dobj, { 'cf-connecting-ip': '203.0.113.7' });
    const ws = state.sockets[0];
    const salts = state.store.get('netSalts');
    assert.equal(Object.keys(salts).length, 1, 'a salt for today, made by the room');
    assert.match(Object.values(salts)[0], /^[0-9a-f]{64}$/);
    const keys = netKeys('203.0.113.7', salts);
    assert.deepEqual(ws.att.net, keys);
    await dobj.webSocketMessage(ws, JSON.stringify({ t: 'hello', name: 'Ana' }));
    assert.deepEqual(ws.att.net, keys, 'kept when the token is bound');
    await dobj.webSocketMessage(ws, JSON.stringify({ t: 'sit', seat: 0 }));
    dobj = new RoomDO(state, {}); // hibernation
    await dobj.load();
    assert.deepEqual(dobj.room.conns.get('1').net, keys);
    assert.deepEqual(state.store.get('room').seats[0].net, keys);
    // A second socket from the same network, same day: same salt, same key.
    await upgrade(dobj, { 'cf-connecting-ip': '203.0.113.7' });
    assert.deepEqual(state.sockets[1].att.net, keys);
    const everything = JSON.stringify([state.store.get('room'), ws.att, ws.sent]);
    assert.ok(!everything.includes('203.0.113'), 'the address itself is never stored or sent');
    assert.ok(!JSON.stringify([ws.sent, state.store.get('room')]).includes(Object.values(salts)[0]), 'the salt is never sent, nor kept in the room');
    assert.ok(!JSON.stringify(ws.sent).includes(keys[0]), 'nor is the key sent to the client');
  });

  test('unknown room is 404 and idle rooms are deleted by the alarm', async () => {
    const state = new FakeState();
    const dobj = new RoomDO(state, {});
    assert.equal((await dobj.fetch(new Request('https://room/ws'))).status, 404);
    await dobj.fetch(new Request('https://room/init?code=ABCDE', { method: 'POST' }));
    dobj.now = () => Date.now() + 25 * 3600 * 1000;
    await dobj.alarm();
    assert.equal(state.store.size, 0);
  });

  test('worker routes and origin allow-list', async () => {
    const calls = [];
    const limiters = new Map();
    const env = {
      ALLOWED_ORIGINS: 'https://bridge.natwong.dev',
      LIMITER_SALT: TEST_LIMITER_SALT,
      LIMITER: {
        idFromName: (n) => n,
        get: (id) => {
          if (!limiters.has(id)) limiters.set(id, new LimiterDO(new FakeState()));
          const dobj = limiters.get(id);
          return { fetch: (url, init) => dobj.fetch(new Request(url, init)) };
        },
      },
      ROOMS: {
        idFromName: (n) => n,
        get: (id) => ({
          fetch: async (url) => {
            calls.push([id, typeof url === 'string' ? url : url.url]);
            return new Response(null, { status: url.toString().includes('/init') ? 201 : 200 });
          },
        }),
      },
    };
    const bad = await worker.fetch(
      new Request('https://w/api/rooms', { method: 'POST', headers: { origin: 'https://evil.example' } }),
      env,
    );
    assert.equal(bad.status, 403);
    const ok = await worker.fetch(
      new Request('https://w/api/rooms', { method: 'POST', headers: { origin: 'https://bridge.natwong.dev' } }),
      env,
    );
    assert.equal(ok.status, 201);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://bridge.natwong.dev');
    const { code } = await ok.json();
    assert.match(code, /^[A-Z2-9]{5}$/);
    assert.equal((await worker.fetch(new Request(`https://w/api/rooms/${code}`), env)).status, 200);
    assert.equal((await worker.fetch(new Request(`https://w/api/rooms/${code}/ws`), env)).status, 426);
    assert.equal((await worker.fetch(new Request('https://w/api/rooms/abc'), env)).status, 404);
  });
});
