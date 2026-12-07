// The opt-in leaderboard and its reports: store rules, the Worker routes, and admin review.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { RatingStore, memoryStorage, playerKey, REPORTS_TO_HIDE } from '../server/ratings.js';
import { PROVISIONAL_GAMES } from '../engine/rating.js';
import worker, { RatingsDO, LimiterDO } from '../server/worker.js';
import { clientKey, reporterKeys, rotateSalts } from '../server/limiter.js';

const K = ['a', 'b', 'c', 'd'].map((x) => playerKey(x.repeat(32)));
const result = { bid: '2S', declarerSide: [0, 2], defenders: [1, 3], needed: 8, declarerTricks: 9, made: true };

/** A store where the four players have played `n` rated hands together. */
async function seasoned(n = PROVISIONAL_GAMES) {
  const store = new RatingStore(memoryStorage());
  for (let i = 0; i < n; i++) await store.rate(K, i % 2 ? result : { ...result, made: false, declarerTricks: 6 });
  return store;
}

describe('leaderboard store', () => {
  test('opt-in only, by a moderated, unique nickname; leaving removes you', async () => {
    const store = await seasoned();
    assert.deepEqual(await store.board(), [], 'nobody listed yet');
    assert.equal((await store.setListing(K[0], { nick: 'f u c k', listed: true })).ok, false, 'blocked words refused');
    assert.equal((await store.setListing(K[0], { nick: '', listed: true })).ok, false);
    assert.deepEqual(await store.setListing(K[0], { nick: 'Ana', listed: true }), { ok: true, listed: true, nick: 'Ana' });
    assert.equal((await store.setListing(K[1], { nick: 'ana', listed: true })).error, 'That nickname is taken.');
    assert.equal((await store.setListing(K[0], { nick: 'Ana B', listed: true })).nick, 'Ana B', 'renaming yourself is fine');
    const mine = await store.listing(K[0]);
    assert.deepEqual({ listed: mine.listed, nick: mine.nick, games: mine.games }, { listed: true, nick: 'Ana B', games: PROVISIONAL_GAMES });
    assert.equal(mine.rating, Math.round((await store.lookup([K[0]]))[K[0]].rating), 'your own rating, for the profile');
    await store.setListing(K[0], { listed: false });
    assert.equal((await store.listing(K[0])).listed, false);
    assert.deepEqual(await store.board(), []);
  });

  test('shows established ratings only, best first, and follows rating changes', async () => {
    const store = await seasoned(PROVISIONAL_GAMES - 1);
    await store.setListing(K[0], { nick: 'Ana', listed: true });
    await store.setListing(K[1], { nick: 'Bo', listed: true });
    assert.deepEqual(await store.board(), [], `provisional (<${PROVISIONAL_GAMES} hands) players aren't shown`);
    await store.rate(K, result); // one more hand: now established, and Ana (declaring side) gains, Bo loses
    const board = await store.board();
    assert.deepEqual(board.map((e) => e.nick).sort(), ['Ana', 'Bo']);
    assert.ok(board[0].rating >= board[1].rating, 'best first');
    assert.deepEqual(board.map((e) => e.rank), [1, 2]);
    const ana = board.find((e) => e.nick === 'Ana');
    assert.deepEqual(ana, { rank: ana.rank, nick: 'Ana', rating: Math.round((await store.lookup([K[0]]))[K[0]].rating), games: PROVISIONAL_GAMES }, 'follows the stored rating');
    assert.ok(!JSON.stringify(board).includes('p:'), 'no player keys on the board');
  });

  test('reports: one per client per nickname; enough different clients hide it until reviewed', async () => {
    const store = await seasoned();
    await store.setListing(K[0], { nick: 'Rude', listed: true });
    assert.equal((await store.report({ nick: 'Nobody' }, 'h1', 1)).ok, false, 'only names on the board');
    assert.deepEqual(await store.report({ nick: 'rude', reason: 'offensive' }, 'h1', 1), { ok: true, hidden: false });
    assert.deepEqual(await store.report({ nick: 'Rude' }, 'h1', 2), { ok: true, duplicate: true }, 'the same client twice counts once');
    for (let i = 2; i < REPORTS_TO_HIDE; i++) await store.report({ nick: 'Rude', reason: 'nonsense' }, `h${i}`, 3);
    const last = await store.report({ nick: 'Rude', reason: 'spam' }, 'hX', 4);
    assert.equal(last.hidden, true);
    assert.deepEqual(await store.board(), [], 'hidden from the board');
    assert.equal((await store.setListing(K[1], { nick: 'Rude', listed: true })).ok, false, "a hidden nickname can't be taken by someone else");
    const q = await store.reviewQueue();
    assert.equal(q[0].nick, 'rude');
    assert.equal(q[0].count, REPORTS_TO_HIDE);
    assert.equal(q[0].hidden, true);
    assert.equal(q[0].reasons.other, REPORTS_TO_HIDE - 2, 'unknown reasons become "other"');
    assert.ok(!JSON.stringify(q).includes('h1'), 'no reporter hashes in the review queue');
    await store.resolve('Rude', 'restore');
    assert.deepEqual((await store.board()).map((e) => e.nick), ['Rude'], 'restored after review');
    assert.deepEqual(await store.reviewQueue(), []);
  });
});

// ---------- Worker routes ----------

const kv = () => {
  const m = new Map();
  return {
    storage: {
      get: async (k) => (Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, structuredClone(m.get(x))])) : structuredClone(m.get(k))),
      put: async (k, v) => (typeof k === 'string' ? void m.set(k, structuredClone(v)) : Object.entries(k).forEach(([a, b]) => m.set(a, structuredClone(b)))),
      setAlarm: async () => {},
    },
  };
};

function envWith(extra = {}) {
  const ratingsDO = new RatingsDO(kv());
  const limiters = new Map();
  return {
    ratingsDO,
    env: {
      RATINGS: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => ratingsDO.fetch(new Request(url, init)) }) },
      LIMITER: {
        idFromName: (n) => n,
        get: (id) => {
          if (!limiters.has(id)) limiters.set(id, new LimiterDO(kv()));
          const d = limiters.get(id);
          return { fetch: (url, init) => d.fetch(new Request(url, init)) };
        },
      },
      ...extra,
    },
  };
}
const call = (env, method, path, body, headers = {}) => worker.fetch(new Request(`https://w${path}`, { method, headers, body: body && JSON.stringify(body) }), env);

describe('leaderboard routes', () => {
  test('join with your device ID (hashed at once), see the board, report; the ID is never echoed', async () => {
    const { env, ratingsDO } = envWith();
    const pid = 'e'.repeat(32);
    // Season the player so they show.
    for (let i = 0; i < PROVISIONAL_GAMES; i++) await ratingsDO.store.rate([playerKey(pid), K[1], K[2], K[3]], result);
    const own = await (await call(env, 'POST', '/api/leaderboard/me', { pid })).text();
    assert.deepEqual(Object.keys(JSON.parse(own)).sort(), ['games', 'listed', 'rating'], 'only your own listing, rating and games');
    assert.equal(JSON.parse(own).games, PROVISIONAL_GAMES);
    assert.ok(!own.includes(pid) && !own.includes(playerKey(pid)), 'never echoes the ID or its key');
    const joined = await (await call(env, 'POST', '/api/leaderboard/me', { pid, nick: 'Eve', listed: true })).json();
    assert.deepEqual(joined, { ok: true, listed: true, nick: 'Eve' });
    const board = await (await call(env, 'GET', '/api/leaderboard')).text();
    assert.ok(board.includes('"Eve"') && !board.includes(pid) && !board.includes(playerKey(pid)));
    assert.equal((await call(env, 'POST', '/api/leaderboard/me', { pid: 'short' })).status, 400);
    assert.deepEqual(await (await call(env, 'POST', '/api/report', { nick: 'Eve', reason: 'spam' })).json(), { ok: true, hidden: false });
  });

  test('reports are rate-limited per client', async () => {
    const { env } = envWith();
    let last;
    for (let i = 0; i < 11; i++) last = await call(env, 'POST', '/api/report', { nick: 'x' });
    assert.equal(last.status, 429);
  });

  test('admin review is invisible without the ADMIN_TOKEN secret, or with a wrong token', async () => {
    const token = 't'.repeat(32);
    const off = envWith().env;
    assert.equal((await call(off, 'GET', '/api/admin/reports', null, { authorization: `Bearer ${token}` })).status, 404, 'no secret set: no route');
    const { env } = envWith({ ADMIN_TOKEN: token });
    assert.equal((await call(env, 'GET', '/api/admin/reports')).status, 404);
    assert.equal((await call(env, 'GET', '/api/admin/reports', null, { authorization: 'Bearer wrong' })).status, 404);
    const ok = await call(env, 'GET', '/api/admin/reports', null, { authorization: `Bearer ${token}` });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { reports: [] });
    assert.deepEqual(await (await call(env, 'POST', '/api/admin/resolve', { nick: 'x', action: 'restore' }, { authorization: `Bearer ${token}` })).json(), { ok: true });
    const short = envWith({ ADMIN_TOKEN: 'short' }).env;
    assert.equal((await call(short, 'GET', '/api/admin/reports', null, { authorization: 'Bearer short' })).status, 404, 'a weak token (<16 chars) never opens it');
  });
});

describe('profile: your own rating from the server', () => {
  test('a device with no rated hands gets rating null; one with hands gets its own numbers only', async () => {
    const store = new RatingStore(memoryStorage());
    assert.deepEqual(await store.listing(K[0]), { listed: false, rating: null, games: 0 });
    await store.rate(K, result);
    const a = await store.listing(K[0]);
    const b = await store.listing(K[1]);
    assert.equal(a.games, 1);
    assert.ok(a.rating > 1200 && b.rating < 1200, 'each device sees its own rating, not another');
  });

  test('/api/leaderboard/me is rate-limited per client', async () => {
    const { env } = envWith();
    let last;
    for (let i = 0; i < 121; i++) last = await call(env, 'POST', '/api/leaderboard/me', { pid: 'f'.repeat(32) });
    assert.equal(last.status, 429);
  });
});

describe('reporter keys: HMAC under a secret, rotating salt', () => {
  const DAY = 86_400_000;
  const listed = async () => {
    const storage = memoryStorage();
    const store = new RatingStore(storage);
    for (let i = 0; i < PROVISIONAL_GAMES; i++) await store.rate(K, result);
    await store.setListing(K[0], { nick: 'Rude', listed: true });
    return { store, storage };
  };
  const everything = async (storage) => JSON.stringify(await storage.get(storage.keys()), (k, v) => (v instanceof Map ? [...v] : v));

  test('only salted keys are stored: never the address, nor a plain hash of it', async () => {
    const { store, storage } = await listed();
    const at = 10 * DAY;
    assert.deepEqual(await store.reportFrom({ nick: 'Rude', reason: 'spam' }, '203.0.113.7', at), { ok: true, hidden: false });
    assert.deepEqual(await store.reportFrom({ nick: 'Rude' }, '203.0.113.7', at + 5), { ok: true, duplicate: true }, 'the same address twice counts once');
    const all = await everything(storage);
    assert.ok(!all.includes('203.0.113'), 'no address');
    assert.ok(!all.includes(await clientKey('203.0.113.7')), 'no plain hash of it');
    const salts = (await storage.get(['reporterSalts'])).get('reporterSalts');
    assert.match(Object.values(salts)[0], /^[0-9a-f]{64}$/, 'a random 32-byte salt, made by the store');
    const [r] = (await storage.get(['reports'])).get('reports');
    assert.deepEqual(r.by, reporterKeys('203.0.113.7', salts));
    assert.match(r.by[0], /^r:[0-9a-f]{16}$/);
    assert.notDeepEqual(reporterKeys('203.0.113.7', rotateSalts({}, at)), r.by, 'a different salt gives a different key');
    assert.ok(!JSON.stringify(await store.reviewQueue()).includes('r:'), 'no reporter keys in the review queue');
  });

  test('across midnight the same address is still one reporter; one address can never hide a name alone', async () => {
    const { store } = await listed();
    assert.equal((await store.reportFrom({ nick: 'Rude' }, '198.51.100.1', 10 * DAY + DAY - 60_000)).hidden, false);
    assert.equal((await store.reportFrom({ nick: 'Rude' }, '198.51.100.1', 11 * DAY + 60_000)).duplicate, true, "yesterday's salt still recognises them");
    // Every day for a week: the salts move on, but reports are only counted over two days, so it never adds up.
    for (let d = 12; d < 19; d++) {
      const r = await store.reportFrom({ nick: 'Rude' }, '198.51.100.1', d * DAY + 60_000);
      assert.notEqual(r.hidden, true, `day ${d}`);
    }
    assert.ok((await store.board()).some((e) => e.nick === 'Rude'));
    // Three different addresses within two days do hide it.
    for (const ip of ['192.0.2.1', '192.0.2.2']) await store.reportFrom({ nick: 'Rude' }, ip, 19 * DAY);
    assert.ok(!(await store.board()).some((e) => e.nick === 'Rude'));
  });

  test('migration: reports filed with the old plain hash lose that field the first time they are read', async () => {
    const { store, storage } = await listed();
    const old = await clientKey('203.0.113.9');
    await storage.put({ reports: [{ nick: 'rude', reason: 'spam', by: old, at: 5 }] });
    const q = await store.reviewQueue();
    assert.equal(q[0].count, 1, 'the report itself is kept');
    const stored = (await storage.get(['reports'])).get('reports');
    assert.deepEqual(stored, [{ nick: 'rude', reason: 'spam', by: [], at: 5 }]);
    assert.ok(!(await everything(storage)).includes(old), 'the reversible hash is gone from storage');
  });

  test('the Worker sends the address only to RatingsDO, which keeps only salted keys', async () => {
    const { env, ratingsDO } = envWith();
    const pid = 'e'.repeat(32);
    for (let i = 0; i < PROVISIONAL_GAMES; i++) await ratingsDO.store.rate([playerKey(pid), K[1], K[2], K[3]], result);
    await call(env, 'POST', '/api/leaderboard/me', { pid, nick: 'Eve', listed: true });
    const req = new Request('https://w/api/report', { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.50' }, body: JSON.stringify({ nick: 'Eve', reason: 'spam' }) });
    assert.deepEqual(await (await worker.fetch(req, env)).json(), { ok: true, hidden: false });
    const reports = await ratingsDO.store.loadReports();
    assert.match(reports.reports[0].by[0], /^r:[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(reports).includes('203.0.113'));
    const bad = await ratingsDO.fetch(new Request('https://ratings/report', { method: 'POST', body: JSON.stringify({ nick: 'Eve', by: 'forged' }) }));
    assert.equal(bad.status, 400, 'a caller-supplied reporter key is refused');
  });
});
