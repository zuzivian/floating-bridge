// Ratings in online rooms: who is rated, what is sent, and the store behind it.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room } from '../server/room.js';
import { RatingStore, memoryStorage, runRatingJobs, playerKey } from '../server/ratings.js';
import { RatingsDO } from '../server/worker.js';
import { legalPlays } from '../engine/rules.js';
import { START_RATING } from '../engine/rating.js';

let clock = 7_000_000;
const T = () => clock;
const PIDS = ['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32), 'd'.repeat(32)];
const KEYS = PIDS.map(playerKey);

function client(room, id, pid) {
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
  room.connect(c.id, { send: c.send, bind() {} }, T());
  c.say({ t: 'hello', name: `P${id}`, pid });
  return c;
}

/** Play out a hand: seated clients pass in the auction and play their first legal card; bots do the rest. */
async function finishHand(room, store, cs) {
  for (let guard = 0; guard < 800; guard++) {
    clock += 2000;
    room.tick(T());
    await runRatingJobs(room, store, T());
    const v0 = cs[0].last().view;
    if (v0.phase === 'done') return;
    for (const c of cs) {
      const v = c.last().view;
      const me = c.last().you;
      if (me === null || v.phase === 'done') continue;
      if (v.phase === 'bidding' && v.turn === me) c.say({ t: 'action', action: { type: 'pass' } });
      else if (v.phase === 'partner' && v.declarer === me) {
        const card = ['AS', 'AH', 'AD', 'AC', 'KS', 'KH', 'KD', 'KC'].find((x) => !v.hand.includes(x));
        c.say({ t: 'action', action: { type: 'callPartner', card } });
      } else if (v.phase === 'play' && v.turn === me) c.say({ t: 'action', action: { type: 'play', card: legalPlays(v, me)[0] } });
      await runRatingJobs(room, store, T());
    }
  }
  throw new Error('hand did not finish');
}

async function table(n, { pids = PIDS } = {}) {
  const room = Room.create('RATED', T(), { washRule: 'off' });
  const store = new RatingStore(memoryStorage());
  const cs = [];
  for (let i = 0; i < n; i++) {
    const c = client(room, i + 1, pids[i]);
    c.say({ t: 'sit', seat: i });
    cs.push(c);
  }
  await runRatingJobs(room, store, T());
  return { room, store, cs };
}

describe('ratings in rooms', () => {
  test('floating partners: each rated seat gains exactly when its real side won, partner revealed or not', async () => {
    const { room, store, cs } = await table(3);
    let checked = 0;
    for (let hand = 0; hand < 6; hand++) {
      cs[0].say({ t: 'start' });
      await finishHand(room, store, cs);
      const s = cs[0].last();
      const r = s.view.result;
      if (!s.ratingChange) continue;
      for (let seat = 0; seat < 3; seat++) {
        const d = s.ratingChange[seat];
        if (d === null || d === 0) continue;
        assert.equal(d > 0, r.winners.includes(seat), `hand ${hand} seat ${seat}: ${d} but winners ${r.winners}`);
        checked++;
      }
    }
    assert.ok(checked >= 6, `rated seats checked: ${checked}`);
  });

  test('two people: the hand is rated, ratings and changes are shown, player IDs never sent', async () => {
    const { room, store, cs } = await table(2);
    assert.deepEqual(cs[0].last().roster[1].rating, { rating: START_RATING, games: 0 });
    cs[0].say({ t: 'start' });
    await finishHand(room, store, cs);
    const s = cs[0].last();
    assert.equal(s.ratingChange.length, 4);
    assert.ok(Number.isInteger(s.ratingChange[0]) && Number.isInteger(s.ratingChange[1]));
    assert.equal(s.ratingChange[2], null, 'bots are not rated');
    assert.equal(s.roster[0].rating.games, 1);
    assert.equal(s.roster[0].rating.rating, START_RATING + s.ratingChange[0]);
    for (const c of cs) for (const m of c.msgs) for (const p of PIDS) assert.ok(!JSON.stringify(m).includes(p), 'player ID leaked');
    // Next deal: the change belongs to the last hand only.
    cs[0].say({ t: 'start' });
    assert.equal(cs[0].last().ratingChange, null);
  });

  test('why the rating moved: numbers only, and they add up to the change shown', async () => {
    const { room, store, cs } = await table(2);
    cs[0].say({ t: 'start' });
    await finishHand(room, store, cs);
    const s = cs[0].last();
    assert.equal(s.rated, true);
    const w = s.ratingWhy;
    assert.deepEqual(Object.keys(w).sort(), ['chance', 'declMean', 'defMean', 'held', 'k', 'margin']);
    for (const v of [w.declMean, w.defMean, w.chance, w.margin]) assert.equal(typeof v, 'number');
    assert.deepEqual(w.k.slice(2), [null, null], 'bots have no K');
    const r = s.view.result;
    for (const p of [0, 1]) {
      const decl = r.declarerSide.includes(p);
      const size = decl ? r.declarerSide.length : r.defenders.length;
      const want = ((decl ? 1 : -1) * w.k[p] * w.margin * ((r.made ? 1 : 0) - w.chance) * 2) / size;
      assert.ok(Math.abs(s.ratingChange[p] - want) <= 1.5, `seat ${p}: ${s.ratingChange[p]} vs ${want} (chance rounded to 2 places)`);
    }
    for (const c of cs) for (const m of c.msgs) for (const p of [...PIDS, ...KEYS]) assert.ok(!JSON.stringify(m).includes(p), 'ID leaked');
    // A spectator is told nothing about rating at all.
    const w2 = client(room, 9, PIDS[3]);
    assert.equal(w2.last().rated, null);
    // The next deal: nothing to explain.
    cs[0].say({ t: 'start' });
    assert.equal(cs[0].last().ratingWhy, null);
    assert.equal(cs[0].last().rated, null);
  });

  test('a store answer that isn\'t plain numbers is dropped, not shown', () => {
    const room = Room.create('WHYNO', T());
    room.setRatings({}, 0, T(), { declMean: 'x', defMean: 1, chance: 0.5, margin: 1, k: [1, 1, 1, 1] });
    assert.equal(room.data.lastRating.why, null);
    room.setRatings({}, 0, T(), { declMean: 1200, defMean: 1200, chance: 0.5, margin: 1, k: [20, 40, null, null], extra: 'p:' + 'a'.repeat(32) });
    assert.deepEqual(room.data.lastRating.why, { declMean: 1200, defMean: 1200, chance: 0.5, margin: 1, k: [20, 40, null, null], held: [false, false, false, false] });
  });

  test('one person with bots: not rated', async () => {
    const { room, store, cs } = await table(1);
    cs[0].say({ t: 'start' });
    await finishHand(room, store, cs);
    assert.equal(cs[0].last().ratingChange, null);
    assert.equal(cs[0].last().rated, false, 'said plainly');
    assert.equal(cs[0].last().ratingWhy, null);
    assert.equal(cs[0].last().roster[0].rating.games, 0);
  });

  test('standing up mid-hand still counts the hand for you', async () => {
    const { room, store, cs } = await table(3);
    cs[0].say({ t: 'start' });
    cs[2].say({ t: 'stand' });
    await finishHand(room, store, cs);
    const rec = await store.lookup([KEYS[2]]);
    assert.equal(rec[KEYS[2]].games, 1);
    assert.notEqual(cs[0].last().ratingChange[2], null);
  });

  test('one player ID cannot hold two seats; bad IDs are ignored', async () => {
    const { room, store, cs } = await table(2, { pids: [PIDS[0], PIDS[0]] });
    assert.ok(cs[0].last().roster[0].rating);
    assert.equal(cs[0].last().roster[1].rating, null);
    const bad = client(room, 9, 'not-an-id');
    bad.say({ t: 'sit', seat: 3 });
    await runRatingJobs(room, store, T());
    assert.equal(bad.last().roster[3].rating, null);
  });
});

describe('rating store', () => {
  test('stores only hashed IDs and numbers', async () => {
    const storage = memoryStorage();
    const store = new RatingStore(storage);
    const result = { bid: '2S', declarerSide: [0, 2], defenders: [1, 3], needed: 8, declarerTricks: 9, made: true };
    const out = await store.rate([KEYS[0], KEYS[1], KEYS[2], null], result);
    assert.ok(out[KEYS[0]].delta > 0 && out[KEYS[1]].delta < 0);
    assert.deepEqual(await store.rate([PIDS[0], 'junk', null, null], result), {}, 'raw IDs and junk are not keys');
    assert.equal(storage.size(), 4, 'three players and the pair index');
    for (const k of storage.keys()) {
      if (k === 'pairs') continue;
      assert.match(k, /^p:[0-9a-f]{32}$/);
      for (const p of PIDS) assert.ok(!k.includes(p));
    }
    const pairs = (await storage.get(['pairs'])).get('pairs');
    for (const [id, v] of Object.entries(pairs)) {
      assert.match(id, /^q:[0-9a-f]{32}$/, 'pairs are kept under a hash of the two keys');
      assert.deepEqual(Object.keys(v).sort(), ['flow', 'start']);
    }
    for (const k of [...KEYS, ...PIDS]) assert.ok(!JSON.stringify(pairs).includes(k), 'no player key in the pair index');
  });

  test('RatingsDO answers lookup, rate and rateHand, and refuses anything else', async () => {
    const m = new Map();
    const dobj = new RatingsDO({ storage: { get: async (ks) => new Map(ks.filter((k) => m.has(k)).map((k) => [k, m.get(k)])), put: async (o) => Object.entries(o).forEach(([k, v]) => m.set(k, v)) } });
    const post = (path, body) => dobj.fetch(new Request(`https://ratings${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
    const look = await (await post('/lookup', { keys: [KEYS[0]] })).json();
    assert.deepEqual(look[KEYS[0]], { rating: START_RATING, games: 0 });
    const result = { bid: '1N', declarerSide: [0], defenders: [1, 2, 3], needed: 7, declarerTricks: 5, made: false };
    const rated = await (await post('/rate', { seats: [KEYS[0], KEYS[1], null, null], result })).json();
    assert.ok(rated[KEYS[0]].delta < 0);
    const both = await (await post('/rateHand', { seats: [KEYS[0], KEYS[1], null, null], result })).json();
    assert.ok(both.byKey[KEYS[0]].delta < 0 && both.byKey[KEYS[0]].games === 2);
    assert.deepEqual(Object.keys(both.why).sort(), ['chance', 'declMean', 'defMean', 'held', 'k', 'margin']);
    assert.equal((await post('/rateHand', { seats: [KEYS[0]], result })).status, 400);
    assert.equal((await post('/rate', { seats: [KEYS[0]], result })).status, 400);
    assert.equal((await post('/nope', {})).status, 400);
    assert.equal((await post('/lookup', '{')).status, 400);
  });
});

describe('player keys', () => {
  test('the sync SHA-256 matches crypto.subtle, including multi-block and empty inputs', async () => {
    const { sha256 } = await import('../server/sha256.js');
    for (const text of ['', 'abc', 'fb-player:' + 'a'.repeat(32), 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(1000)]) {
      const bytes = new TextEncoder().encode(text);
      const want = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      assert.deepEqual([...sha256(bytes)], [...want], `length ${text.length}`);
    }
  });

  test('playerKey keeps the storage key format of the first release, so stored ratings stay valid', async () => {
    const pid = 'a'.repeat(32);
    const want = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`fb-player:${pid}`)));
    assert.equal(playerKey(pid), `p:${[...want.slice(0, 16)].map((x) => x.toString(16).padStart(2, '0')).join('')}`);
    assert.equal(playerKey('nope'), null);
  });

  test('the room never holds the raw ID: not in seats, rated seats, jobs or saved data', async () => {
    const { room, store, cs } = await table(2);
    cs[0].say({ t: 'start' });
    const saved = JSON.stringify(room.toJSON());
    for (const p of PIDS) assert.ok(!saved.includes(p), 'raw ID in saved room');
    assert.equal(room.toJSON().seats[0].pkey, KEYS[0]);
    assert.deepEqual(room.toJSON().ratedSeats.slice(0, 2), KEYS.slice(0, 2));
    await finishHand(room, store, cs);
    assert.ok(!JSON.stringify(room.toJSON()).includes(PIDS[0]));
  });

  test('a room saved with raw IDs is migrated to keys on load, and ratings carry on', async () => {
    const { room } = await table(2);
    const old = JSON.parse(JSON.stringify(room.toJSON()));
    old.seats.forEach((s, i) => {
      if (!s) return;
      delete s.pkey;
      s.pid = PIDS[i];
    });
    old.ratedSeats = [PIDS[0], PIDS[1], null, null];
    const back = Room.fromJSON(old).toJSON();
    assert.equal(back.seats[0].pkey, KEYS[0]);
    assert.equal('pid' in back.seats[0], false);
    assert.deepEqual(back.ratedSeats, [KEYS[0], KEYS[1], null, null]);
  });
});
