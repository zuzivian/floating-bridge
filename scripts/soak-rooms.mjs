// Load and soak test: many rooms at once, four simulated phones each, over real HTTP and WebSockets.
// Phones drop (socket killed), lock their screens (visible:false) and come back, reclaiming their
// seat by token, while a bot covers for them. Checks, from the phones' side only (so it works
// against any server):
//   - every room keeps finishing hands;
//   - nobody ever loses their seat: each phone's `you` stays the seat it sat in;
//   - after a quiet moment all four phones in a room agree on the hand number, phase and turn;
//   - the server never sends a well-behaved client an error it shouldn't (see EXPECTED below);
//   - and it reports how long the server took to answer a move (p50/p95/max).
//
//   node scripts/soak-rooms.mjs [--rooms 20] [--hands 2] [--seed 1] [--url http://127.0.0.1:8787]
//
// With no --url it starts the local Node server in this process. To soak the Worker itself, run it
// under `npx wrangler@4 dev` (local mode: no Cloudflare login, nothing deployed) and point --url at
// it; see DEPLOY.md. Never point it at the production Worker: it opens rooms and its limits apply.
//
// Room creation is limited per client address (10 an hour) and per player ID (6 an hour). Each room
// is opened by its own player ID from its own loopback address (127.0.1.N, which Linux routes to
// the local machine), with a matching CF-Connecting-IP header for the Worker under wrangler dev.
// Cloudflare replaces that header with the real address in production, so it can't dodge a limit there.
import http from 'node:http';
import { legalBids, legalPlays, callableCards } from '../engine/rules.js';
import { mulberry32 } from '../engine/rng.js';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const ROOMS = Number(arg('rooms', 20));
const HANDS = Number(arg('hands', 2));
const rand = mulberry32(Number(arg('seed', 1)));
const pick = (a) => a[Math.floor(rand() * a.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Races a well-behaved client can still lose: acting just as a bot took the turn, dealing just as
// someone else did. Anything else is a bug.
const EXPECTED = /Not your turn|A hand is in progress|No hand in progress/;

let base = arg('url', null);
let local = null;
if (!base) {
  const { startServer } = await import('../server/local.js');
  local = await startServer({ port: 0, vapid: null });
  base = `http://127.0.0.1:${local.port}`;
}
const target = new URL(base);
const loopback = /^(127\.|localhost$)/.test(target.hostname);
const wsBase = base.replace(/^http/, 'ws');

const failures = [];
const fail = (msg) => failures.push(msg);
const latencies = [];

/** POST /api/rooms as player `pid` from address `ip`: one client per room, so the limits don't bite. */
function createRoom(pid, ip) {
  const body = JSON.stringify({ pid });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: '/api/rooms',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'cf-connecting-ip': ip },
        ...(loopback ? { localAddress: ip } : {}),
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => (res.statusCode === 201 ? resolve(JSON.parse(text).code) : reject(new Error(`create ${res.statusCode}: ${text}`))));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function makeRoom(r, code) {
  const room = { r, code, hands: new Set(), stats: { drops: 0, reconnects: 0, backgrounded: 0, actions: 0 }, errors: [] };
  room.phones = [0, 1, 2, 3].map((i) => ({ i, name: `R${r}P${i}`, pid: `${r.toString(16).padStart(4, '0')}${i}`.padEnd(32, 'a'), ws: null, token: null, last: null, open: false, sentAt: null }));
  return room;
}

function connect(room, ph) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${wsBase}/api/rooms/${room.code}/ws`);
    ph.ws = ws;
    const timer = setTimeout(resolve, 5000); // a phone that can't get through just stays offline for now
    ws.onopen = () => {
      ph.open = true;
      ws.send(JSON.stringify({ t: 'hello', name: ph.name, pid: ph.pid, token: ph.token ?? undefined }));
      ws.send(JSON.stringify({ t: 'visible', visible: true }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'welcome') {
        if (ph.token && m.token !== ph.token) fail(`${ph.name}: came back with token and got a new one`);
        ph.token = m.token;
        if (m.seat === null) {
          if (ph.seated) fail(`${ph.name}: lost seat ${ph.i} on reconnect`);
          ws.send(JSON.stringify({ t: 'sit', seat: ph.i, name: ph.name }));
        }
        clearTimeout(timer);
        resolve();
      } else if (m.t === 'state') {
        if (ph.sentAt != null) {
          latencies.push(performance.now() - ph.sentAt);
          ph.sentAt = null;
        }
        if (m.you === ph.i) ph.seated = true;
        else if (ph.seated) fail(`${ph.name}: state says seat ${m.you}, not ${ph.i}`);
        ph.last = m;
        if (m.view?.phase === 'done') room.hands.add(m.handNo);
      } else if (m.t === 'error') room.errors.push(`${ph.name}: ${m.message}`);
    };
    ws.onclose = () => {
      if (ph.ws === ws) ph.open = false;
    };
    ws.onerror = () => {};
  });
}

/** One step of one room: a drop, a reconnect, a locked screen, or someone's move. */
async function step(room) {
  const x = rand();
  const online = room.phones.filter((p) => p.open);
  if (x < 0.03 && online.length > 1) {
    const ph = pick(online);
    ph.ws.close();
    ph.open = false;
    room.stats.drops++;
  } else if (x < 0.06) {
    const off = room.phones.filter((p) => !p.open);
    if (off.length) {
      await connect(room, pick(off));
      room.stats.reconnects++;
    }
  } else if (x < 0.08 && online.length) {
    const ph = pick(online);
    ph.ws.send(JSON.stringify({ t: 'visible', visible: false }));
    setTimeout(() => ph.open && ph.ws.send(JSON.stringify({ t: 'visible', visible: true })), 500);
    room.stats.backgrounded++;
  } else {
    for (const ph of online) {
      const s = ph.last;
      const v = s?.view;
      if (!s || s.you !== ph.i) continue;
      let msg = null;
      if (!v || v.phase === 'done') msg = rand() < 0.5 && s.roster?.filter(Boolean).length === 4 ? { t: 'start', config: { washRule: 'off' } } : null;
      else if (v.turn === ph.i && v.phase === 'bidding') {
        const bid = rand() < 0.3 ? legalBids(v)[0] : null;
        msg = { t: 'action', action: bid ? { type: 'bid', bid } : { type: 'pass' } };
      } else if (v.turn === ph.i && v.phase === 'partner') msg = { t: 'action', action: { type: 'callPartner', card: pick(callableCards(v)) } };
      else if (v.turn === ph.i && v.phase === 'play') msg = { t: 'action', action: { type: 'play', card: pick(legalPlays(v, ph.i)) } };
      if (msg) {
        ph.sentAt = performance.now();
        ph.ws.send(JSON.stringify(msg));
        room.stats.actions++;
        break;
      }
    }
  }
}

async function runRoom(room, deadline) {
  for (const ph of room.phones) await connect(room, ph);
  while (room.hands.size < HANDS && Date.now() < deadline && failures.length === 0) {
    await step(room);
    await sleep(40 + rand() * 40);
  }
  if (room.hands.size < HANDS) fail(`room ${room.code}: only ${room.hands.size}/${HANDS} hands finished`);
  // Quiet moment: everyone back, then all four phones must agree.
  for (const ph of room.phones.filter((p) => !p.open)) await connect(room, ph);
  await sleep(1500);
  const keys = room.phones.map((p) => `${p.last?.handNo}:${p.last?.view?.phase}:${p.last?.view?.turn}:${p.last?.view?.tricks?.length}`);
  if (new Set(keys).size !== 1) fail(`room ${room.code}: phones disagree after a quiet moment: ${keys.join(' | ')}`);
  for (const ph of room.phones) if (ph.last?.you !== ph.i) fail(`${ph.name}: ended in seat ${ph.last?.you}, not ${ph.i}`);
  const unexpected = room.errors.filter((e) => !EXPECTED.test(e));
  if (unexpected.length) fail(`room ${room.code}: unexpected server errors: ${unexpected.join('; ')}`);
  for (const ph of room.phones) ph.ws?.close();
}

const t0 = Date.now();
const rooms = [];
for (let r = 0; r < ROOMS; r++) {
  const ip = `127.0.1.${r + 1}`;
  try {
    rooms.push(makeRoom(r, await createRoom(`${r.toString(16).padStart(4, '0')}c`.padEnd(32, 'b'), ip)));
  } catch (e) {
    fail(`room ${r}: ${e.message}`);
  }
}
console.log(`${rooms.length} rooms open on ${base}; playing ${HANDS} hands each…`);
await Promise.all(rooms.map((room) => runRoom(room, t0 + 60_000 * HANDS + 30_000)));

const sorted = latencies.sort((a, b) => a - b);
const q = (p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]) : null);
const total = rooms.reduce((acc, room) => {
  for (const k of Object.keys(room.stats)) acc[k] = (acc[k] || 0) + room.stats[k];
  acc.hands = (acc.hands || 0) + room.hands.size;
  acc.racedErrors = (acc.racedErrors || 0) + room.errors.length;
  return acc;
}, {});
const summary = `${rooms.length} rooms · ${JSON.stringify(total)} · move→state ms p50 ${q(0.5)} p95 ${q(0.95)} max ${q(1)} · ${((Date.now() - t0) / 1000).toFixed(1)}s`;
local?.server.close();
if (failures.length) {
  console.error(`SOAK FAIL · ${summary}\n${failures.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log(`SOAK OK · ${summary}`);
process.exit(0);
