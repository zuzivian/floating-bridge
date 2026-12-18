// Per-client abuse limits: room creation and failed room-code lookups (guessing).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { Limiter, LIMITS, clientKey, tooManyMessage, limiterName, LIMITER_SALT_MIN } from '../server/limiter.js';
import worker, { LimiterDO } from '../server/worker.js';
import { startServer } from '../server/local.js';
// A fresh random rate-limit salt per run: the real one is a Worker secret, never in the repo.
const TEST_LIMITER_SALT = `${crypto.randomUUID()}${crypto.randomUUID()}`;

const HOUR = 60 * 60 * 1000;

describe('Limiter', () => {
  test('allows up to max events per window, then refuses with a retry time', () => {
    const lim = new Limiter();
    const t0 = 1_000_000;
    for (let i = 0; i < LIMITS.create.max; i++) assert.equal(lim.hit('create', t0 + i).allowed, true);
    const v = lim.hit('create', t0 + 100);
    assert.equal(v.allowed, false);
    assert.ok(v.retryAfterSec > 3500 && v.retryAfterSec <= 3600);
    assert.equal(lim.data.create.count, LIMITS.create.max, 'refused events are not counted');
  });

  test('a new window starts after windowMs', () => {
    const lim = new Limiter();
    for (let i = 0; i < LIMITS.create.max; i++) lim.hit('create', 0);
    assert.equal(lim.peek('create', HOUR - 1).allowed, false);
    assert.equal(lim.peek('create', HOUR).allowed, true);
    assert.equal(lim.hit('create', HOUR).allowed, true);
    assert.equal(lim.data.create.count, 1);
  });

  test('buckets are independent; peek never counts', () => {
    const lim = new Limiter();
    for (let i = 0; i < 50; i++) lim.peek('failedJoin', 0);
    assert.equal(lim.data.failedJoin.count, 0);
    for (let i = 0; i < LIMITS.failedJoin.max; i++) lim.hit('failedJoin', 0);
    assert.equal(lim.peek('failedJoin', 0).allowed, false);
    assert.equal(lim.peek('create', 0).allowed, true);
  });

  test('unknown buckets throw; expiry covers the latest window', () => {
    const lim = new Limiter();
    assert.throws(() => lim.hit('nope', 0));
    assert.equal(lim.expiresAt(), null);
    lim.hit('create', 10);
    lim.hit('failedJoin', 500);
    assert.equal(lim.expiresAt(), 500 + HOUR);
  });

  test('survives serialisation', () => {
    const a = new Limiter();
    a.hit('create', 5);
    const b = new Limiter(JSON.parse(JSON.stringify(a.toJSON())));
    assert.equal(b.data.create.count, 1);
  });

  test('client keys are stable, distinct and do not contain the address', async () => {
    const k1 = await clientKey('203.0.113.7');
    assert.equal(k1, await clientKey('203.0.113.7'));
    assert.notEqual(k1, await clientKey('203.0.113.8'));
    assert.match(k1, /^[0-9a-f]{32}$/);
    assert.ok(!k1.includes('203'));
    assert.equal(await clientKey(undefined), await clientKey(null));
  });

  test('messages are plain language', () => {
    assert.match(tooManyMessage('create', 60), /Too many rooms.*1 minute\./);
    assert.match(tooManyMessage('failedJoin', 3600), /unknown room codes.*60 minutes\./);
  });
});

// ---------- Cloudflare Worker with fake Durable Objects ----------

class FakeState {
  constructor() {
    this.store = new Map();
    this.alarmAt = null;
    this.storage = {
      get: async (k) => structuredClone(this.store.get(k)),
      put: async (k, v) => void this.store.set(k, structuredClone(v)),
      deleteAll: async () => void this.store.clear(),
      setAlarm: async (t) => void (this.alarmAt = t),
      deleteAlarm: async () => void (this.alarmAt = null),
    };
  }
}

function fakeEnv() {
  const limiters = new Map();
  const rooms = new Set(['ABCDE']);
  return {
    limiters,
    ALLOWED_ORIGINS: '',
    LIMITER_SALT: TEST_LIMITER_SALT,
    LIMITER: {
      idFromName: (n) => n,
      get: (id) => {
        if (!limiters.has(id)) limiters.set(id, { dobj: new LimiterDO(new FakeState()) });
        const { dobj } = limiters.get(id);
        return { fetch: (url, init) => dobj.fetch(new Request(url, init)) };
      },
    },
    ROOMS: {
      idFromName: (n) => n,
      get: (code) => ({
        fetch: async (url) => {
          const u = typeof url === 'string' ? url : url.url;
          if (u.includes('/init')) return new Response(null, { status: 201 });
          return new Response(null, { status: rooms.has(code) ? 200 : 404 });
        },
      }),
    },
  };
}
const from = (ip, path, method = 'GET') => new Request(`https://w${path}`, { method, headers: { 'cf-connecting-ip': ip } });

describe('Worker limits', () => {
  test(`room creation: ${LIMITS.create.max} per hour per client, then 429 with Retry-After`, async () => {
    const env = fakeEnv();
    for (let i = 0; i < LIMITS.create.max; i++) {
      assert.equal((await worker.fetch(from('198.51.100.1', '/api/rooms', 'POST'), env)).status, 201);
    }
    const res = await worker.fetch(from('198.51.100.1', '/api/rooms', 'POST'), env);
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get('retry-after')) > 0);
    assert.match((await res.json()).error, /Too many rooms/);
    // Another client is unaffected.
    assert.equal((await worker.fetch(from('198.51.100.2', '/api/rooms', 'POST'), env)).status, 201);
  });

  test(`code guessing: after ${LIMITS.failedJoin.max} unknown codes every lookup is refused`, async () => {
    const env = fakeEnv();
    const ip = '198.51.100.9';
    assert.equal((await worker.fetch(from(ip, '/api/rooms/ABCDE'), env)).status, 200, 'successful lookups are free');
    for (let i = 0; i < LIMITS.failedJoin.max; i++) {
      assert.equal((await worker.fetch(from(ip, '/api/rooms/ZZZZZ'), env)).status, 404);
    }
    assert.equal((await worker.fetch(from(ip, '/api/rooms/ZZZZZ'), env)).status, 429);
    assert.equal((await worker.fetch(from(ip, '/api/rooms/ABCDE'), env)).status, 429, 'blocked even for a real room');
    assert.equal((await worker.fetch(from('198.51.100.10', '/api/rooms/ABCDE'), env)).status, 200);
  });

  test('limiter storage holds only counters, never the address, and is deleted after the window', async () => {
    const env = fakeEnv();
    await worker.fetch(from('192.0.2.44', '/api/rooms', 'POST'), env);
    const [key, { dobj }] = [...env.limiters.entries()][0];
    assert.ok(!key.includes('192.0.2.44'));
    const stored = JSON.stringify([...dobj.state.store.entries()]);
    assert.ok(!stored.includes('192.0.2.44'));
    assert.ok(dobj.state.alarmAt > Date.now());
    dobj.now = () => Date.now() + 2 * HOUR;
    await dobj.alarm();
    assert.equal(dobj.state.store.size, 0);
  });

  test('a bad bucket name is a 400 from the limiter', async () => {
    const dobj = new LimiterDO(new FakeState());
    assert.equal((await dobj.fetch(new Request('https://limiter/hit?bucket=bogus', { method: 'POST' }))).status, 400);
  });
});

// ---------- local Node server ----------

describe('local server limits', () => {
  let srv;
  let base;
  let clock = Date.now();
  before(async () => {
    srv = await startServer({ port: 0, now: () => clock });
    base = `http://127.0.0.1:${srv.port}`;
  });
  after(() => srv.server.close());

  test('room creation is limited per client and recovers after the window', async () => {
    for (let i = 0; i < LIMITS.create.max; i++) {
      assert.equal((await fetch(`${base}/api/rooms`, { method: 'POST' })).status, 201);
    }
    const res = await fetch(`${base}/api/rooms`, { method: 'POST' });
    assert.equal(res.status, 429);
    assert.match((await res.json()).error, /Too many rooms/);
    clock += HOUR;
    assert.equal((await fetch(`${base}/api/rooms`, { method: 'POST' })).status, 201);
  });

  test('failed lookups and WebSocket joins to unknown rooms count toward the guessing limit', async () => {
    clock += 2 * HOUR; // fresh windows
    const { code } = await (await fetch(`${base}/api/rooms`, { method: 'POST' })).json();
    for (let i = 0; i < LIMITS.failedJoin.max - 1; i++) {
      assert.equal((await fetch(`${base}/api/rooms/ZZZZZ`)).status, 404);
    }
    // The last allowed failure is a WebSocket join to a room that doesn't exist.
    await new Promise((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/YYYYY/ws`);
      ws.onerror = ws.onclose = () => resolve();
    });
    assert.equal((await fetch(`${base}/api/rooms/${code}`)).status, 429, 'now blocked, even for a real room');
    const blocked = await new Promise((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/${code}/ws`);
      ws.onopen = () => resolve(false);
      ws.onerror = () => resolve(true);
    });
    assert.equal(blocked, true, 'WebSocket joins are refused too');
  });
});

describe('LIMITER_SALT: the limiter name is salted, and missing salt fails closed', () => {
  test('the name is an HMAC under the secret: stable, different per salt, never the address or the old plain hash', async () => {
    const a = limiterName('203.0.113.7', TEST_LIMITER_SALT);
    assert.match(a, /^l:[0-9a-f]{32}$/);
    assert.equal(limiterName('203.0.113.7', TEST_LIMITER_SALT), a);
    assert.notEqual(limiterName('203.0.113.8', TEST_LIMITER_SALT), a);
    assert.notEqual(limiterName('203.0.113.7', `${TEST_LIMITER_SALT}x`), a, 'a different salt, a different name');
    assert.ok(!a.includes('203'));
    assert.notEqual(a.slice(2), await clientKey('203.0.113.7'), 'not the old unsalted key');
  });

  test(`a missing or short salt (under ${LIMITER_SALT_MIN} characters) counts as not set`, () => {
    assert.equal(limiterName('203.0.113.7', undefined), null);
    assert.equal(limiterName('203.0.113.7', ''), null);
    assert.equal(limiterName('203.0.113.7', 'x'.repeat(LIMITER_SALT_MIN - 1)), null);
  });

  test('the Worker names each client by the salted key, as the limits above use', async () => {
    const env = fakeEnv();
    await worker.fetch(from('198.51.100.9', '/api/rooms', 'POST'), env);
    assert.ok(env.limiters.has(limiterName('198.51.100.9', TEST_LIMITER_SALT)));
    assert.ok(![...env.limiters.keys()].some((k) => k.includes('198.51') || k === 'unknown'));
  });

  test('without the secret every rate-limited route refuses with a clear 503, and nothing is counted', async () => {
    for (const salt of [undefined, 'short']) {
      const env = { ...fakeEnv(), LIMITER_SALT: salt };
      for (const [path, method] of [
        ['/api/rooms', 'POST'],
        ['/api/rooms/ABCDE', 'GET'],
        ['/api/quickmatch', 'POST'],
        ['/api/report', 'POST'],
        ['/api/leaderboard/me', 'POST'],
      ]) {
        const res = await worker.fetch(from('198.51.100.2', path, method), { ...env, LOBBY: { idFromName: () => 'g', get: () => ({ fetch: async () => new Response('{}') }) }, RATINGS: { idFromName: () => 'g', get: () => ({ fetch: async () => new Response('{}') }) } });
        assert.equal(res.status, 503, `${method} ${path} with salt ${JSON.stringify(salt)}`);
        assert.match((await res.json()).error, /LIMITER_SALT/);
      }
      assert.equal(env.limiters.size, 0, 'no limiter touched, so nothing counted under a guessable name');
    }
  });

  test('routes without a limit still work without the secret', async () => {
    const env = { ...fakeEnv(), LIMITER_SALT: undefined };
    assert.equal((await worker.fetch(from('198.51.100.3', '/api/push/key'), env)).status, 200);
    assert.equal((await worker.fetch(from('198.51.100.3', '/api/lobby'), env)).status, 200);
  });
});
