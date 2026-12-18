// The public lobby and quick match: the store, room summaries and auto-deal, the LobbyDO, the
// Worker routes, and the local server end to end.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { LobbyStore, memoryKV, cleanSummary, STALE_MS, matchWindow, MATCH_WINDOW_START, MATCH_WINDOW_GROWTH, PROVISIONAL_EXTRA } from '../server/lobby.js';
import { Room, AUTO_DEAL_MS } from '../server/room.js';
import worker, { LobbyDO, LimiterDO } from '../server/worker.js';
// A fresh random rate-limit salt per run: the real one is a Worker secret, never in the repo.
const TEST_LIMITER_SALT = `${crypto.randomUUID()}${crypto.randomUUID()}`;

const T0 = 50_000_000;
const sum = (code, o = {}) => ({ code, seatsFree: 2, humans: 2, avgRating: 1200, playing: false, quick: true, ...o });

describe('lobby store', () => {
  test('summaries are checked: bad codes and counts are refused, ratings rounded', () => {
    assert.equal(cleanSummary({ code: 'abc' }), null);
    assert.equal(cleanSummary(sum('ABCDE', { seatsFree: 9 })), null);
    assert.deepEqual(cleanSummary({ ...sum('ABCDE'), avgRating: 1234.6, name: 'Ana', token: 'x' }), { code: 'ABCDE', seatsFree: 2, humans: 2, avgRating: 1235, playing: false, quick: true });
  });

  test('list: fresh tables with a free seat (waiting first, then fuller), then full ones with a hand on; no timestamps leak', async () => {
    const lobby = new LobbyStore(memoryKV());
    await lobby.update(sum('AAAAA', { humans: 1 }), T0);
    await lobby.update(sum('BBBBB', { humans: 3, seatsFree: 1 }), T0 + 1);
    await lobby.update(sum('CCCCC', { playing: true }), T0 + 2);
    await lobby.update(sum('DDDDD', { seatsFree: 0, humans: 4 }), T0 + 3);
    await lobby.update(sum('EEEEE'), T0 - STALE_MS - 1);
    await lobby.update(sum('FFFFF', { seatsFree: 0, humans: 4, playing: true }), T0 + 4);
    const list = await lobby.list(T0 + 10);
    assert.deepEqual(list.map((t) => t.code), ['BBBBB', 'AAAAA', 'CCCCC', 'FFFFF'], 'a full table is listed only while a hand is on (to watch)');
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
    assert.equal((await lobby.match(1400, T0 + 1))?.code, 'NEARS');
    assert.equal((await lobby.match(1000, T0 + 1))?.code, 'LOWER');
    assert.equal((await lobby.match(NaN, T0 + 1))?.code, 'LOWER', 'no rating counts as 1200 (150 from LOWER)');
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

  test('a quick table with free seats reports how long it has been looking; not once full or dealing', () => {
    let clock = T0;
    const room = Room.create('LOOKS', clock, { washRule: 'off' }, { quick: true });
    const a = client(room, 1, () => clock);
    a.say({ t: 'sit', seat: 0 });
    assert.equal(a.last().table.lookingForMs, 0);
    clock += 12_000;
    a.say({ t: 'name', name: 'Ana' }); // any broadcast
    assert.equal(a.last().table.lookingForMs, 12_000);
    a.say({ t: 'start' });
    assert.equal(a.last().table.lookingForMs, null, 'dealing: not looking');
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
    assert.equal((await (await post('/match', { rating: 1200 })).json()).code, 'ABCDE');
    await post('/remove', { code: 'ABCDE' });
    assert.deepEqual((await (await dobj.fetch(new Request('https://lobby/list'))).json()).tables, []);
    assert.equal((await post('/update', '{')).status, 400);
  });

  test('routes: /api/lobby lists; /api/quickmatch finds a waiting table or opens a quick one', async () => {
    const lobbyDO = new LobbyDO(kvState());
    const inits = [];
    const env = {
      LIMITER_SALT: TEST_LIMITER_SALT,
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
    const second = await (await call('POST', '/api/quickmatch', { rating: 1250 })).json();
    assert.deepEqual({ code: second.code, opened: second.opened, gap: second.gap }, { code, opened: false, gap: 50 });
    // A plain room can ask to be listed; by default it isn't.
    await call('POST', '/api/rooms', { listed: true });
    assert.match(inits.at(-1), /&listed=1$/);
    await call('POST', '/api/rooms');
    assert.doesNotMatch(inits.at(-1), /listed/);
  });

  test('without the LOBBY binding: an empty list, and quick match says it is unavailable', async () => {
    const env = { LIMITER_SALT: TEST_LIMITER_SALT, LIMITER: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => new LimiterDO(kvState()).fetch(new Request(url, init)) }) } };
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
    let ws = null;
    try {
      const qm = async () => (await fetch(`${base}/api/quickmatch`, { method: 'POST', body: JSON.stringify({ rating: 1200 }) })).json();
      const a = await qm();
      assert.equal(a.opened, true);
      // Ana joins over a real socket and sits down, as a phone would.
      ws = new WebSocket(`ws://localhost:${port}/api/rooms/${a.code}/ws`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ t: 'hello', name: 'Ana' }));
      ws.send(JSON.stringify({ t: 'sit', seat: 0 }));
      await sleep(200);
      const { tables } = await (await fetch(`${base}/api/lobby`)).json();
      assert.deepEqual(tables.map((t) => [t.code, t.humans, t.seatsFree, t.quick]), [[a.code, 1, 3, true]]);
      assert.ok(!JSON.stringify(tables).includes('Ana'), 'no names in the lobby');
      const b = await qm();
      assert.equal(b.code, a.code, 'second player matched to the waiting table');
      assert.equal(b.opened, false);
      // Ana leaves: the table drops out of the list.
      ws.close();
      await sleep(200);
      assert.deepEqual((await (await fetch(`${base}/api/lobby`)).json()).tables, []);
    } finally {
      ws?.close(); // an open socket would keep server.close() waiting if an assertion failed
      server.closeAllConnections?.();
      server.close();
    }
  });
});

describe('rating-aware quick match', () => {
  test('the window starts narrow, widens with waiting, and reaches anyone before the auto-deal', () => {
    assert.equal(matchWindow(0), MATCH_WINDOW_START);
    assert.equal(matchWindow(10_000), MATCH_WINDOW_START + 10 * MATCH_WINDOW_GROWTH);
    assert.equal(matchWindow(10_000, true), MATCH_WINDOW_START + 10 * MATCH_WINDOW_GROWTH + PROVISIONAL_EXTRA);
    assert.equal(matchWindow(AUTO_DEAL_MS - 5_000), Infinity, 'anyone fits before bots would take the seats');
  });

  test('a far-apart player opens their own table; after waiting, the gap is bridged', async () => {
    const lobby = new LobbyStore(memoryKV());
    await lobby.update(sum('HIGHS', { humans: 1, seatsFree: 3, avgRating: 1700 }), T0);
    assert.equal(await lobby.match(1200, T0 + 1000), null, '500 apart: too far for a fresh table');
    assert.equal(await lobby.match(1200, T0 + 1000, { provisional: true }), null, 'still too far, even provisional');
    // The table keeps reporting while it waits; its waiting time is kept, not reset.
    await lobby.update(sum('HIGHS', { humans: 1, seatsFree: 3, avgRating: 1700 }), T0 + 10_000);
    const later = await lobby.match(1200, T0 + 20_000);
    assert.equal(later?.code, 'HIGHS', 'after 20 s the window is 550');
    assert.equal(later.gap, 500);
  });

  test('close tables are preferred; a hand starting resets the wait', async () => {
    const lobby = new LobbyStore(memoryKV());
    await lobby.update(sum('NEARS', { avgRating: 1260 }), T0);
    await lobby.update(sum('FARAW', { avgRating: 1390 }), T0 - 60_000); // waited long: wide open
    assert.equal((await lobby.match(1250, T0 + 1))?.code, 'NEARS', 'nearest fitting table wins');
    // NEARS starts a hand, then finishes: it waits afresh (narrow window again).
    await lobby.update(sum('NEARS', { avgRating: 1260, playing: true }), T0 + 5_000);
    await lobby.update(sum('NEARS', { avgRating: 1260 }), T0 + 90_000);
    assert.equal((await lobby.match(1500, T0 + 90_001))?.code ?? null, 'FARAW', 'NEARS is narrow again; FARAW still wide');
  });

  test('two strangers far apart: first opens, second opens too, then a third in between finds one', async () => {
    const lobby = new LobbyStore(memoryKV());
    await lobby.update(sum('AAAAA', { humans: 1, seatsFree: 3, avgRating: 1000 }), T0);
    assert.equal(await lobby.match(1600, T0 + 2_000), null);
    await lobby.update(sum('BBBBB', { humans: 1, seatsFree: 3, avgRating: 1600 }), T0 + 2_000);
    const mid = await lobby.match(1290, T0 + 10_000); // A waited 10 s (window 350, gap 290) beats B (window 310, gap 310)
    assert.equal(mid?.code, 'AAAAA');
  });
});
