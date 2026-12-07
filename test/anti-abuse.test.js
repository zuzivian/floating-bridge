// Quick-match anti-abuse: a per-player cap on opening tables, and two farming guards for ratings
// (seats on one network aren't rated against each other; one-way rating flow between a pair is held).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room } from '../server/room.js';
import { RatingStore, memoryStorage, runRatingJobs, playerKey, pairId, PAIR_FLOW_MAX, PAIR_WINDOW_MS } from '../server/ratings.js';
import { LIMITS, netKey, netKeys, rotateSalts, sameNet } from '../server/limiter.js';
import { startServer } from '../server/local.js';
import { legalPlays } from '../engine/rules.js';

let clock = 40_000_000;
const T = () => clock;
const PIDS = ['1', '2', '3', '4', '5'].map((x) => x.repeat(32));
const KEYS = PIDS.map(playerKey);

describe('farming guard: one-way rating flow between a pair is held', () => {
  // Seats 0+2 declare against 1+3; the declarers make it every time (seat 0 gains from seat 1).
  const won = { bid: '4S', declarerSide: [0, 2], defenders: [1, 3], needed: 10, declarerTricks: 12, made: true };
  const lost = { ...won, declarerTricks: 6, made: false };

  test('once PAIR_FLOW_MAX has moved one way, the next such hand is held for that pair only', async () => {
    const storage = memoryStorage();
    const store = new RatingStore(storage);
    const seats = [KEYS[0], KEYS[1], null, null]; // two people with bots
    let moved = 0;
    let hands = 0;
    while (moved < PAIR_FLOW_MAX) {
      const { byKey, why } = await store.rateHand(seats, won, clock);
      assert.deepEqual(why.held, [false, false, false, false]);
      moved += byKey[KEYS[0]].delta;
      hands++;
      clock += 60_000;
    }
    const before = await store.lookup([KEYS[0], KEYS[1]]);
    const { byKey, why } = await store.rateHand(seats, won, clock);
    assert.deepEqual(why.held, [true, true, false, false]);
    assert.equal(byKey[KEYS[0]].delta, 0);
    assert.equal(byKey[KEYS[1]].delta, 0);
    assert.equal(byKey[KEYS[0]].games, before[KEYS[0]].games, 'a held hand counts no game');
    assert.ok(hands >= 2, `took ${hands} hands to reach the cap`);

    // The other way is never held: it only brings the flow back.
    const back = await store.rateHand(seats, lost, clock);
    assert.deepEqual(back.why.held, [false, false, false, false]);
    assert.ok(back.byKey[KEYS[1]].delta > 0);

    // A day after the pair's first hand, the window is over and its record is gone.
    clock += PAIR_WINDOW_MS;
    const fresh = await store.rateHand(seats, won, clock);
    assert.deepEqual(fresh.why.held, [false, false, false, false]);
    const pairs = (await storage.get(['pairs'])).get('pairs');
    assert.equal(Object.keys(pairs).length, 1);
    assert.equal(pairs[pairId(KEYS[0], KEYS[1])].start, clock, 'the old record was dropped, a new day started');
  });

  test('everyone else at the table is still rated; partners on the same side are no "pair"', async () => {
    const store = new RatingStore(memoryStorage());
    const seats = [KEYS[0], KEYS[1], KEYS[2], KEYS[3]];
    // Push the 0–1 flow over the cap with 0 and 1 alone (two people and bots).
    for (let i = 0; i < 40; i++) await store.rateHand([KEYS[0], KEYS[1], null, null], won, clock);
    const { byKey, why } = await store.rateHand(seats, won, clock);
    assert.equal(why.held[0], true);
    assert.equal(why.held[1], true);
    assert.equal(why.held[2], false, 'seat 0\'s partner is rated');
    assert.equal(why.held[3], false, 'seat 1\'s partner is rated');
    assert.ok(byKey[KEYS[2]].delta > 0 && byKey[KEYS[3]].delta < 0);
  });

  test('the store keeps only hashed pair ids and numbers', async () => {
    const storage = memoryStorage();
    await new RatingStore(storage).rateHand([KEYS[0], KEYS[1], null, null], won, clock);
    const raw = JSON.stringify((await storage.get(['pairs'])).get('pairs'));
    for (const k of [...KEYS, ...PIDS]) assert.ok(!raw.includes(k));
    assert.match(Object.keys(JSON.parse(raw))[0], /^q:[0-9a-f]{32}$/);
  });
});

// ---------- the room: seats on one network ----------

function client(room, id, pid, net) {
  const c = {
    id: String(id),
    msgs: [],
    send(o) {
      c.msgs.push(JSON.parse(JSON.stringify(o)));
    },
    say(o) {
      room.message(c.id, JSON.stringify(o), T());
    },
    last(t = 'state') {
      return c.msgs.findLast((m) => m.t === t);
    },
  };
  room.connect(c.id, { send: c.send, bind() {}, net }, T());
  c.say({ t: 'hello', name: `P${id}`, pid });
  return c;
}

async function finishHand(room, store, cs) {
  for (let guard = 0; guard < 800; guard++) {
    clock += 2000;
    room.tick(T());
    await runRatingJobs(room, store, T());
    if (cs[0].last().view.phase === 'done') return;
    for (const c of cs) {
      const v = c.last().view;
      const me = c.last().you;
      if (me === null || v.phase === 'done') continue;
      // The first to speak opens 1 club; everyone else passes (four people all passing never ends).
      if (v.phase === 'bidding' && v.turn === me) c.say({ t: 'action', action: v.auction.some((a) => a.bid) ? { type: 'pass' } : { type: 'bid', bid: '1C' } });
      else if (v.phase === 'partner' && v.declarer === me) {
        const card = ['AS', 'AH', 'AD', 'AC', 'KS', 'KH', 'KD', 'KC'].find((x) => !v.hand.includes(x));
        c.say({ t: 'action', action: { type: 'callPartner', card } });
      } else if (v.phase === 'play' && v.turn === me) c.say({ t: 'action', action: { type: 'play', card: legalPlays(v, me)[0] } });
      await runRatingJobs(room, store, T());
    }
  }
  throw new Error('hand did not finish');
}

describe('farming guard: seats on one network are not rated against each other', () => {
  const salts = rotateSalts({}, clock);
  const home = netKeys('198.51.100.20', salts);
  const away = netKeys('203.0.113.9', salts);
  const third = netKeys('192.0.2.44', salts);

  test('two devices on one network, with bots: nobody is rated, and they are told why', async () => {
    const room = Room.create('NETAA', T(), { washRule: 'off' });
    const store = new RatingStore(memoryStorage());
    const cs = [client(room, 1, PIDS[0], home), client(room, 2, PIDS[1], home)];
    cs.forEach((c, i) => c.say({ t: 'sit', seat: i }));
    cs[0].say({ t: 'start' });
    await finishHand(room, store, cs);
    for (const c of cs) {
      assert.equal(c.last().rated, false);
      assert.equal(c.last().notRated, 'network');
      assert.equal(c.last().ratingChange, null);
    }
    assert.equal((await store.lookup([KEYS[0]]))[KEYS[0]].games, 0);
    for (const c of cs) for (const m of c.msgs) assert.ok(!JSON.stringify(m).includes(home[0]), 'the network key is never sent');
  });

  test('the rest of the table is still rated', async () => {
    const room = Room.create('NETBB', T(), { washRule: 'off' });
    const store = new RatingStore(memoryStorage());
    const cs = [client(room, 1, PIDS[0], home), client(room, 2, PIDS[1], home), client(room, 3, PIDS[2], away), client(room, 4, PIDS[3], third)];
    cs.forEach((c, i) => c.say({ t: 'sit', seat: i }));
    cs[0].say({ t: 'start' });
    await finishHand(room, store, cs);
    assert.equal(cs[0].last().notRated, 'network');
    assert.equal(cs[1].last().notRated, 'network');
    assert.equal(cs[2].last().rated, true);
    assert.equal(cs[3].last().rated, true);
    const rec = await store.lookup(KEYS.slice(0, 4));
    assert.deepEqual(KEYS.slice(0, 4).map((k) => rec[k].games), [0, 0, 1, 1]);
  });

  test('different networks, or no network known (old sockets, local dev): rated as before', async () => {
    const room = Room.create('NETCC', T(), { washRule: 'off' });
    const store = new RatingStore(memoryStorage());
    const cs = [client(room, 1, PIDS[0], home), client(room, 2, PIDS[1], null), client(room, 3, PIDS[2], null)];
    cs.forEach((c, i) => c.say({ t: 'sit', seat: i }));
    cs[0].say({ t: 'start' });
    await finishHand(room, store, cs);
    for (const c of cs) assert.equal(c.last().rated, true);
    assert.deepEqual(netKeys('127.0.0.1', salts), null);
    assert.deepEqual(netKeys('::1', salts), null);
    assert.match(netKeys('198.51.100.20', salts)[0], /^n:[0-9a-f]{16}$/);
  });
});

describe('network keys: HMAC under a secret, rotating salt', () => {
  const DAY = 86_400_000;
  const ip = '198.51.100.20';

  test('the key for one address differs under two salts, and needs a salt at all', () => {
    const a = rotateSalts({}, clock);
    const b = rotateSalts({}, clock);
    assert.notEqual(Object.values(a)[0], Object.values(b)[0], 'salts are random');
    assert.notEqual(netKeys(ip, a)[0], netKeys(ip, b)[0]);
    assert.equal(netKeys(ip, a)[0], netKeys(ip, a)[0], 'and stable under one salt');
    assert.throws(() => netKey(ip), /needs a salt/);
    assert.throws(() => netKey(ip, 'fb-net:'), /needs a salt/, 'a public prefix is not a salt');
  });

  test('salts rotate by UTC day; only today\'s and yesterday\'s are kept', () => {
    const day0 = rotateSalts({}, 10 * DAY);
    const day1 = rotateSalts(day0, 11 * DAY);
    const day2 = rotateSalts(day1, 12 * DAY);
    assert.deepEqual(Object.keys(day1).sort(), ['10', '11']);
    assert.equal(day1[10], day0[10], "yesterday's salt is kept for a day");
    assert.deepEqual(Object.keys(day2).sort(), ['11', '12'], 'older ones are dropped');
    assert.deepEqual(rotateSalts(day2, 12 * DAY + 5000), day2, 'no new salt within a day');
  });

  test('seats either side of midnight still compare; different networks never do', () => {
    const before = rotateSalts({}, 10 * DAY + DAY - 1000);
    const after = rotateSalts(before, 11 * DAY + 1000);
    const late = netKeys(ip, before); // sat down just before midnight: one key
    const early = netKeys(ip, after); // just after: keys under today's and yesterday's salts
    assert.equal(late.length, 1);
    assert.equal(early.length, 2);
    assert.ok(sameNet(late, early));
    assert.ok(!sameNet(netKeys('203.0.113.9', after), early));
  });

  test('neither the address nor the salt reaches anything a client is sent', () => {
    const s = rotateSalts({}, clock);
    const room = Room.create('NETDD', T(), { washRule: 'off' });
    const c = client(room, 1, PIDS[0], netKeys(ip, s));
    c.say({ t: 'sit', seat: 0 });
    c.say({ t: 'start' });
    const sent = JSON.stringify(c.msgs);
    assert.ok(!sent.includes(ip) && !sent.includes('198.51.100'));
    assert.ok(!sent.includes(Object.values(s)[0]), 'no salt');
    assert.ok(!sent.includes(netKeys(ip, s)[0]), 'no key either');
    assert.ok(!JSON.stringify(room.toJSON()).includes(Object.values(s)[0]), 'the salt is not even in room state');
  });
});

// ---------- opening tables: a cap per player ----------

describe('opening tables is capped per player, on any network', () => {
  test('after createPlayer.max tables in the hour, that player is refused; another player is not', async () => {
    const { server, port } = await startServer({ port: 0, vapid: null });
    const post = (path, body) => fetch(`http://localhost:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const max = LIMITS.createPlayer.max;
      assert.ok(max < LIMITS.create.max, 'tighter than the per-network cap, so it is the one that bites');
      for (let i = 0; i < max; i++) {
        const path = i % 2 ? '/api/rooms' : '/api/quickmatch';
        const res = await post(path, { pid: PIDS[0], rating: 1200 });
        assert.equal(res.status, 201, `table ${i + 1}`);
      }
      const refused = await post('/api/quickmatch', { pid: PIDS[0], rating: 1200 });
      assert.equal(refused.status, 429);
      assert.match((await refused.json()).error, /opened a lot of tables/);
      assert.equal((await post('/api/rooms', { pid: PIDS[0] })).status, 429, 'both ways of opening a table count');
      assert.equal((await post('/api/rooms', { pid: PIDS[1] })).status, 201, 'another player on the same network is fine');
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });
});
