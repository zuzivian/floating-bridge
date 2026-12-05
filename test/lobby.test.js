// The public lobby and quick match: the store, room summaries and auto-deal, the LobbyDO, the
// Worker routes, and the local server end to end.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { LobbyStore, memoryKV, cleanSummary, STALE_MS } from '../server/lobby.js';
import { Room, AUTO_DEAL_MS } from '../server/room.js';
import worker, { LobbyDO, LimiterDO } from '../server/worker.js';

const T0 = 50_000_000;
const sum = (code, o = {}) => ({ code, seatsFree: 2, humans: 2, avgRating: 1200, playing: false, quick: true, ...o });

describe('lobby store', () => {
  test('summaries are checked: bad codes and counts are refused, ratings rounded', () => {
    assert.equal(cleanSummary({ code: 'abc' }), null);
    assert.equal(cleanSummary(sum('ABCDE', { seatsFree: 9 })), null);
    assert.deepEqual(cleanSummary({ ...sum('ABCDE'), avgRating: 1234.6, name: 'Ana', token: 'x' }), { code: 'ABCDE', seatsFree: 2, humans: 2, avgRating: 1235, playing: false, quick: true });
  });

  test('list: only fresh tables with a free seat; waiting first, then fuller; no timestamps leak', async () => {
    const lobby = new LobbyStore(memoryKV());
    await lobby.update(sum('AAAAA', { humans: 1 }), T0);
    await lobby.update(sum('BBBBB', { humans: 3, seatsFree: 1 }), T0 + 1);
    await lobby.update(sum('CCCCC', { playing: true }), T0 + 2);
    await lobby.update(sum('DDDDD', { seatsFree: 0, humans: 4 }), T0 + 3);
    await lobby.update(sum('EEEEE'), T0 - STALE_MS - 1);
    const list = await lobby.list(T0 + 10);
    assert.deepEqual(list.map((t) => t.code), ['BBBBB', 'AAAAA', 'CCCCC']);
    assert.equal('at' in list[0], false);
  });

  test('a table with nobody in it leaves the list; remove works', async () => {
    const lobby = new LobbyStore(memoryKV());
    await lobby.update(sum('AAAAA'), T0);
    await lobby.update(sum('AAAAA', { humans: 0 }), T0 + 1);
    assert.equal((await lobby.list(T0 + 2)).length, 0);
    await lobby.update(sum('BBBBB'), T0);
    await lobby.remove('BBBBB', T0 + 1);
    assert.equal((await lobby.list(T0 + 2)).length, 0);
  });

  test('match: the waiting quick table nearest your rating; never private, full, playing or empty ones', async () => {
    const lobby = new LobbyStore(memoryKV());
    await lobby.update(sum('LOWER', { avgRating: 1050 }), T0);
    await lobby.update(sum('NEARS', { avgRating: 1390 }), T0);
    await lobby.update(sum('PRIVT', { avgRating: 1400, quick: false }), T0);
    await lobby.update(sum('PLAYS', { avgRating: 1400, playing: true }), T0);
    await lobby.update(sum('FULLS', { avgRating: 1400, seatsFree: 0, humans: 4 }), T0);
    assert.equal(await lobby.match(1400, T0 + 1), 'NEARS');
    assert.equal(await lobby.match(1000, T0 + 1), 'LOWER');
    assert.equal(await lobby.match(NaN, T0 + 1), 'LOWER', 'no rating counts as 1200');
    assert.equal(await lobby.match(1400, T0 + STALE_MS + 1), null, 'stale tables are not matched');
  });
});

// ---------- rooms ----------

function client(room, id, now) {
  const c = {
    id: String(id),
    msgs: [],
    send(o) {
      c.msgs.push(JSON.parse(JSON.stringify(o)));
    },
    say(o, t = now()) {
      room.message(c.id, JSON.stringify(o), t);
    },
    last(t = 'state') {
      return c.msgs.findLast((m) => m.t === t);
    },
  };
  room.connect(c.id, { send: c.send, bind() {} }, now());
  c.say({ hello: 1, t: 'hello', name: `Secret${id}` });
  return c;
}

describe('rooms in the lobby', () => {
  test('the summary carries no names, tokens or player IDs', () => {
    let clock = T0;
    const room = Room.create('PUBLC', clock, {}, { listed: true });
    const a = client(room, 1, () => clock);
    a.say({ t: 'sit', seat: 0 });
    const s = room.lobbySummary(clock);
    assert.deepEqual(Object.keys(s).sort(), ['avgRating', 'code', 'humans', 'playing', 'quick', 'seatsFree']);
    assert.ok(!JSON.stringify(s).includes('Secret'));
    assert.deepEqual({ seatsFree: s.seatsFree, humans: s.humans, playing: s.playing, quick: s.quick }, { seatsFree: 3, humans: 1, playing: false, quick: false });
    assert.equal(a.last().table.listed, true);
  });

  test('a quick table deals by itself a minute after someone sits; bots fill the rest', () => {
    let clock = T0;
    const room = Room.create('QUICK', clock, { washRule: 'off' }, { quick: true });
    assert.equal(room.toJSON().listed, true, 'quick tables are listed');
    const a = client(room, 1, () => clock);
    a.say({ t: 'sit', seat: 0 });
    assert.equal(a.last().table.autoDealInMs, AUTO_DEAL_MS);
    assert.equal(room.nextAlarm(clock), clock + AUTO_DEAL_MS);
    clock += AUTO_DEAL_MS - 1;
    room.tick(clock);
    assert.equal(room.toJSON().game, null, 'not yet');
    clock += 1;
    room.tick(clock);
    assert.equal(room.toJSON().game?.phase, 'bidding', 'dealt');
    assert.equal(a.last().table.autoDealInMs, null);
  });

  test('no auto-deal for private tables, or when everyone has gone', () => {
    let clock = T0;
    const priv = Room.create('PRIVT', clock);
    const a = client(priv, 1, () => clock);
    a.say({ t: 'sit', seat: 0 });
    clock += AUTO_DEAL_MS * 2;
    priv.tick(clock);
    assert.equal(priv.toJSON().game, null);

    const quick = Room.create('QUICK', clock, {}, { quick: true });
    const b = client(quick, 2, () => clock);
    b.say({ t: 'sit', seat: 0 });
    quick.disconnect(b.id, clock);
    clock += AUTO_DEAL_MS * 2;
    quick.tick(clock);
    assert.equal(quick.toJSON().game, null, 'nobody here: no hand for the bots alone');
  });
});

// ---------- the Durable Object and Worker routes ----------

const kvState = () => {
  const m = new Map();
  return { storage: { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => void m.set(k, structuredClone(v)), setAlarm: async () => {}, deleteAll: async () => m.clear() } };
};

describe('LobbyDO and routes', () => {
  test('LobbyDO: update, list, match, remove; bad input refused', async () => {
    const dobj = new LobbyDO(kvState());
    const post = (path, body) => dobj.fetch(new Request(`https://lobby${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
    assert.deepEqual(await (await post('/update', sum('ABCDE'))).json(), { ok: true });
    assert.deepEqual(await (await post('/update', { code: 'nope' })).json(), { ok: false });
    assert.equal((await (await dobj.fetch(new Request('https://lobby/list'))).json()).tables[0].code, 'ABCDE');
    assert.deepEqual(await (await post('/match', { rating: 1200 })).json(), { code: 'ABCDE' });
    await post('/remove', { code: 'ABCDE' });
    assert.deepEqual((await (await dobj.fetch(new Request('https://lobby/list'))).json()).tables, []);
    assert.equal((await post('/update', '{')).status, 400);
  });

  test('routes: /api/lobby lists; /api/quickmatch finds a waiting table or opens a quick one', async () => {
    const lobbyDO = new LobbyDO(kvState());
    const inits = [];
    const env = {
      LIMITER: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => new LimiterDO(kvState()).fetch(new Request(url, init)) }) },
      LOBBY: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => lobbyDO.fetch(new Request(url, init)) }) },
      ROOMS: {
        idFromName: (n) => n,
        get: () => ({ fetch: async (url) => (inits.push(String(url)), new Response(null, { status: 201 })) }),
      },
    };
    const call = (method, path, body) => worker.fetch(new Request(`https://w${path}`, { method, body: body && JSON.stringify(body) }), env);
    assert.deepEqual(await (await call('GET', '/api/lobby')).json(), { tables: [] });
    // Nobody waiting: a new listed quick table is opened.
    const first = await call('POST', '/api/quickmatch', { rating: 1300 });
    assert.equal(first.status, 201);
    const { code, opened } = await first.json();
    assert.equal(opened, true);
    assert.match(inits.at(-1), /init\?code=[A-Z0-9]{5}&listed=1&quick=1$/);
    // That table reports someone waiting; the next player is matched to it.
    await lobbyDO.fetch(new Request('https://lobby/update', { method: 'POST', body: JSON.stringify(sum(code, { humans: 1, seatsFree: 3, avgRating: 1300 })) }));
    assert.deepEqual(await (await call('POST', '/api/quickmatch', { rating: 1250 })).json(), { code, opened: false });
    // A plain room can ask to be listed; by default it isn't.
    await call('POST', '/api/rooms', { listed: true });
    assert.match(inits.at(-1), /&listed=1$/);
    await call('POST', '/api/rooms');
    assert.doesNotMatch(inits.at(-1), /listed/);
  });

  test('without the LOBBY binding: an empty list, and quick match says it is unavailable', async () => {
    const env = { LIMITER: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => new LimiterDO(kvState()).fetch(new Request(url, init)) }) } };
    assert.deepEqual(await (await worker.fetch(new Request('https://w/api/lobby'), env)).json(), { tables: [] });
    assert.equal((await worker.fetch(new Request('https://w/api/quickmatch', { method: 'POST', body: '{}' }), env)).status, 404);
  });
});

describe('local server end to end', () => {
  test('two quick-matchers land at the same table; it shows in Open tables while someone is there', async () => {
    const { startServer } = await import('../server/local.js');
    const { server, port } = await startServer({ port: 0, vapid: null });
    const base = `http://localhost:${port}`;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      const qm = async () => (await fetch(`${base}/api/quickmatch`, { method: 'POST', body: JSON.stringify({ rating: 1200 }) })).json();
      const a = await qm();
      assert.equal(a.opened, true);
      // Ana joins over a real socket and sits down, as a phone would.
      const ws = new WebSocket(`ws://localhost:${port}/api/rooms/${a.code}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ t: 'hello', name: 'Ana' }));
      ws.send(JSON.stringify({ t: 'sit', seat: 0 }));
      await sleep(200);
      const { tables } = await (await fetch(`${base}/api/lobby`)).json();
      assert.deepEqual(tables.map((t) => [t.code, t.humans, t.seatsFree, t.quick]), [[a.code, 1, 3, true]]);
      assert.ok(!JSON.stringify(tables).includes('Ana'), 'no names in the lobby');
      const b = await qm();
      assert.deepEqual(b, { code: a.code, opened: false }, 'second player matched to the waiting table');
      // Ana leaves: the table drops out of the list.
      ws.close();
      await sleep(200);
      assert.deepEqual((await (await fetch(`${base}/api/lobby`)).json()).tables, []);
    } finally {
      server.close();
    }
  });
});
