// Web Push: RFC 8291 encryption, VAPID, subscription checks, and "your turn" notifications in rooms.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { encryptPayload, vapidAuthorization, vapidFrom, cleanSubscription, sendPush, runPushJobs, b64urlDecode as d, b64urlEncode as e } from '../server/webpush.js';
import { Room, ABANDON_MS, ABANDON_PUSH_MS } from '../server/room.js';

const subtle = crypto.subtle;
const enc = new TextEncoder();

// RFC 8291, Appendix A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const concat = (...p) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) (out.set(x, o), (o += x.length));
  return out;
};
async function hkdf(salt, ikm, info, len) {
  const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

/** The receiving side of RFC 8291, written independently of the sender, as a user agent would. */
async function decrypt(body, uaPrivate, uaPublic, auth) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const jwk = { kty: 'EC', crv: 'P-256', d: e(uaPrivate), x: e(uaPublic.slice(1, 33)), y: e(uaPublic.slice(33)) };
  const priv = await subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pub = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
  const ikm = await hkdf(auth, secret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return new TextDecoder().decode(plain.slice(0, -1));
}

/** A fresh browser-side subscription: a P-256 key pair and an auth secret. */
async function makeSubscriber(endpoint = 'https://fcm.googleapis.com/fcm/send/abc123') {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const priv = d((await subtle.exportKey('jwk', pair.privateKey)).d);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { sub: { endpoint, keys: { p256dh: e(pub), auth: e(auth) } }, pub, priv, auth };
}

async function makeVapid() {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    vapid: { publicKey: e(new Uint8Array(await subtle.exportKey('raw', pair.publicKey))), privateKey: (await subtle.exportKey('jwk', pair.privateKey)).d, subject: 'mailto:test@example.com' },
    verifyKey: pair.publicKey,
  };
}

describe('RFC 8291 encryption', () => {
  test('matches the RFC test vector byte for byte', async () => {
    const out = await encryptPayload(RFC.plaintext, RFC.uaPublic, RFC.auth, { asPrivate: d(RFC.asPrivate), asPublic: d(RFC.asPublic), salt: d(RFC.salt) });
    assert.equal(e(out), RFC.body);
  });
  test('the RFC body decrypts with the receiver keys (checks the test decrypter)', async () => {
    assert.equal(await decrypt(d(RFC.body), d(RFC.uaPrivate), d(RFC.uaPublic), d(RFC.auth)), RFC.plaintext);
  });
  test('fresh ephemeral keys and salt each time, and it round-trips', async () => {
    const s = await makeSubscriber();
    const a = await encryptPayload('hello', s.sub.keys.p256dh, s.sub.keys.auth);
    const b = await encryptPayload('hello', s.sub.keys.p256dh, s.sub.keys.auth);
    assert.notEqual(e(a), e(b));
    assert.equal(await decrypt(a, s.priv, s.pub, s.auth), 'hello');
  });
  test('rejects malformed subscription keys', async () => {
    await assert.rejects(encryptPayload('x', 'AAAA', RFC.auth));
    await assert.rejects(encryptPayload('x', RFC.uaPublic, 'AAAA'));
  });
});

describe('VAPID', () => {
  test('the JWT is ES256, signed by the key, with the push service origin as audience', async () => {
    const { vapid, verifyKey } = await makeVapid();
    const now = 1_800_000_000_000;
    const h = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/xyz', vapid, now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h);
    assert.ok(m, h);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(d(m[1]))), { typ: 'JWT', alg: 'ES256' });
    const claims = JSON.parse(new TextDecoder().decode(d(m[2])));
    assert.equal(claims.aud, 'https://fcm.googleapis.com');
    assert.equal(claims.exp, now / 1000 + 12 * 3600);
    assert.equal(claims.sub, 'mailto:test@example.com');
    assert.equal(m[4], vapid.publicKey);
    const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, d(m[3]), enc.encode(`${m[1]}.${m[2]}`));
    assert.ok(ok, 'signature verifies');
  });
  test('vapidFrom: off unless both keys are present and well-formed', async () => {
    const { vapid } = await makeVapid();
    assert.equal(vapidFrom({}), null);
    assert.equal(vapidFrom({ VAPID_PUBLIC_KEY: vapid.publicKey }), null);
    assert.equal(vapidFrom({ VAPID_PUBLIC_KEY: 'nope', VAPID_PRIVATE_KEY: vapid.privateKey }), null);
    assert.equal(vapidFrom({ VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey }).publicKey, vapid.publicKey);
  });
});

describe('subscriptions', () => {
  test('only https endpoints on known push services, with well-formed keys', async () => {
    const { sub } = await makeSubscriber();
    assert.deepEqual(cleanSubscription({ ...sub, extra: 1 }), sub);
    for (const host of ['https://web.push.apple.com/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://wns2-par02p.notify.windows.com/w/?token=abc']) {
      assert.ok(cleanSubscription({ ...sub, endpoint: host }), host);
    }
    for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'not a url']) {
      assert.equal(cleanSubscription({ ...sub, endpoint: bad }), null, bad);
    }
    assert.equal(cleanSubscription({ ...sub, keys: { p256dh: 'AAAA', auth: sub.keys.auth } }), null);
    assert.equal(cleanSubscription(null), null);
  });

  test('sendPush: posts an encrypted body with VAPID, TTL, urgency and topic; 404/410 mean gone', async () => {
    const { vapid } = await makeVapid();
    const s = await makeSubscriber();
    let seen;
    const fetch = async (url, init) => ((seen = { url, ...init }), { status: 201 });
    const r = await sendPush(s.sub, { title: 'Your turn' }, vapid, { fetch, topic: 'fb-ABCDE' });
    assert.deepEqual(r, { ok: true, gone: false, status: 201 });
    assert.equal(seen.url, s.sub.endpoint);
    assert.equal(seen.headers['content-encoding'], 'aes128gcm');
    assert.match(seen.headers.authorization, /^vapid t=/);
    assert.equal(seen.headers.ttl, '3600');
    assert.equal(seen.headers.urgency, 'high');
    assert.equal(seen.headers.topic, 'fb-ABCDE');
    assert.deepEqual(JSON.parse(await decrypt(seen.body, s.priv, s.pub, s.auth)), { title: 'Your turn' });
    for (const status of [404, 410]) assert.equal((await sendPush(s.sub, {}, vapid, { fetch: async () => ({ status }) })).gone, true);
    assert.equal((await sendPush(s.sub, {}, vapid, { fetch: async () => ({ status: 500 }) })).gone, false);
  });
});

// ---------- rooms ----------

let clock = 9_000_000;
const T = () => clock;

function client(room, id) {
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
  c.say({ t: 'hello', name: `P${id}` });
  return c;
}

/** Ana at seat 0 (notifications on), Bo at seat 1; bots elsewhere; a hand started. Bots act until a person must. */
async function pushTable() {
  const room = Room.create('PUSHY', T(), { washRule: 'off' });
  const a = client(room, 1);
  const b = client(room, 2);
  a.say({ t: 'sit', seat: 0 });
  b.say({ t: 'sit', seat: 1 });
  const s = await makeSubscriber();
  a.say({ t: 'push', sub: s.sub });
  return { room, a, b, s };
}
function runBots(room) {
  for (let i = 0; i < 200; i++) {
    clock += 2000;
    if (!room.tick(T()).changed) return;
  }
}

describe('turn notifications in rooms', () => {
  test('push needs a seat and a valid subscription; state says on/off but never sends the subscription', async () => {
    const room = Room.create('PUSHY', T());
    const a = client(room, 1);
    const s = await makeSubscriber();
    a.say({ t: 'push', sub: s.sub });
    assert.match(a.last('error').message, /Sit down/);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'push', sub: { endpoint: 'https://evil.example/x', keys: s.sub.keys } });
    assert.match(a.last('error').message, /Bad push/);
    assert.equal(a.last().pushOn, false);
    a.say({ t: 'push', sub: s.sub });
    assert.equal(a.last().pushOn, true);
    for (const m of a.msgs) assert.ok(!JSON.stringify(m).includes(s.sub.keys.auth), 'subscription leaked');
    a.say({ t: 'push', sub: null });
    assert.equal(a.last().pushOn, false);
  });

  test('no notification while you have the game on screen; one when it is hidden; one per turn', async () => {
    const { room, a } = await pushTable();
    room.takePushJobs();
    room.data.dealer = 2; // start() moves the dealer to 3, so Ana (seat 0) bids first
    a.say({ t: 'start' });
    assert.equal(room.toJSON().game.turn, 0);
    assert.equal(room.takePushJobs().length, 0, 'watching: no push');
    a.say({ t: 'visible', visible: false });
    const jobs = room.takePushJobs();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].seat, 0);
    assert.equal(jobs[0].message.room, 'PUSHY');
    assert.match(jobs[0].message.body, /room PUSHY: your bid\./);
    a.say({ t: 'visible', visible: true });
    a.say({ t: 'visible', visible: false });
    assert.equal(room.takePushJobs().length, 0, 'same turn: no repeat');
  });

  test('disconnected on your turn: notified; a bot waits 5 minutes instead of 90 seconds', async () => {
    const { room, a, b } = await pushTable();
    a.say({ t: 'start' });
    runBots(room);
    room.takePushJobs();
    // Make sure it's Ana's turn: if Bo is to act, Bo passes until it reaches her.
    for (let i = 0; i < 8 && room.toJSON().game.turn !== 0; i++) {
      if (room.toJSON().game.turn === 1) b.say({ t: 'action', action: { type: 'pass' } });
      runBots(room);
    }
    assert.equal(room.toJSON().game.turn, 0);
    room.takePushJobs();
    room.disconnect(a.id, T());
    assert.equal(room.takePushJobs().length, 1, 'disconnect on your turn pushes');
    clock += ABANDON_MS + 1000;
    assert.equal(room.isBotSeat(0, T()), false, 'still yours after 90 s');
    clock += ABANDON_PUSH_MS;
    assert.equal(room.isBotSeat(0, T()), true, 'a bot after 5 min');
  });

  test('gone subscriptions are dropped; without keys nothing is sent', async () => {
    const { room, a, s } = await pushTable();
    a.say({ t: 'visible', visible: false });
    a.say({ t: 'start' });
    runBots(room);
    const { vapid } = await makeVapid();
    const sent = [];
    // Force a job so the test doesn't depend on whose turn it is.
    room.pushJobs.push({ seat: 0, sub: s.sub, topic: 'fb-PUSHY', message: { title: 'Your turn' } });
    await runPushJobs(room, vapid, { fetch: async (url) => (sent.push(url), { status: 410 }) });
    assert.ok(sent.length >= 1);
    assert.equal(a.last().pushOn, true, 'state not yet rebroadcast');
    assert.equal(room.toJSON().seats[0].push, null, 'dropped after 410');
    room.pushJobs.push({ seat: 0, sub: s.sub, topic: 't', message: {} });
    await runPushJobs(room, null, { fetch: async () => assert.fail('sent without keys') });
    assert.equal(room.takePushJobs().length, 0, 'jobs cleared even when push is off');
  });
});

describe('end to end on the local server', () => {
  test('a hidden player gets an encrypted "your turn" that decrypts to the room and message', async () => {
    const { startServer } = await import('../server/local.js');
    const { vapid } = await makeVapid();
    const posts = [];
    const pushFetch = async (url, init) => (posts.push({ url, init }), { status: 201 });
    const { server, rooms, port } = await startServer({ port: 0, vapid, pushFetch });
    try {
      const key = await (await fetch(`http://localhost:${port}/api/push/key`)).json();
      assert.equal(key.key, vapid.publicKey);
      const { code } = await (await fetch(`http://localhost:${port}/api/rooms`, { method: 'POST' })).json();
      const room = rooms.get(code).room;
      const s = await makeSubscriber();
      const msgs = [];
      room.connect('x', { send: (o) => msgs.push(o), bind() {} }, Date.now());
      const say = (o) => room.message('x', JSON.stringify(o), Date.now());
      say({ t: 'hello', name: 'Ana' });
      say({ t: 'sit', seat: 0 });
      say({ t: 'push', sub: s.sub });
      say({ t: 'visible', visible: false });
      // Put it on Ana's turn directly: a fresh hand with Ana to bid first.
      room.data.dealer = 2; // start() moves the dealer on to 3, so seat 0 bids first
      say({ t: 'start' });
      const { runPushJobs: run } = await import('../server/webpush.js');
      await run(room, vapid, { fetch: pushFetch });
      assert.equal(posts.length, 1);
      assert.equal(posts[0].url, s.sub.endpoint);
      const msg = JSON.parse(await decrypt(posts[0].init.body, s.priv, s.pub, s.auth));
      assert.deepEqual(msg, { title: 'Your turn', body: `Floating Bridge, room ${code}: your bid.`, room: code, tag: `fb-${code}` });
    } finally {
      server.close();
    }
  });

  test('without keys the key route says { key: null } (the menu hides the option)', async () => {
    const { startServer } = await import('../server/local.js');
    const { server, port } = await startServer({ port: 0, vapid: null });
    try {
      const res = await fetch(`http://localhost:${port}/api/push/key`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { key: null });
    } finally {
      server.close();
    }
  });
});

describe('Worker routes', () => {
  test('GET /api/push/key gives the public key from the env, or null without secrets; never the private key', async () => {
    const worker = (await import('../server/worker.js')).default;
    const { vapid } = await makeVapid();
    const LIMITER = { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('{"allowed":true}') }) };
    const call = (env) => worker.fetch(new Request('https://w.example/api/push/key'), { LIMITER, ...env });
    const on = await call({ VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey });
    const text = await on.text();
    assert.equal(on.status, 200);
    assert.deepEqual(JSON.parse(text), { key: vapid.publicKey });
    assert.ok(!text.includes(vapid.privateKey));
    assert.deepEqual(await (await call({})).json(), { key: null });
  });
});
