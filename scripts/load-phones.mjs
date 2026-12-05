// Load test: four simulated phones playing over real WebSockets against the local room server, with
// random drops (socket killed), backgrounding (visible:false), and reconnects that reclaim the seat by
// token. Asserts hands keep finishing, nobody loses their seat, every phone's view matches the
// server, and the server never errors back at a well-behaved client.
//   node scripts/load-phones.mjs [hands=4] [seed=1]
// Runs against an in-process local server only: it never touches the production Worker.
import { startServer } from '../server/local.js';
import { legalBids, legalPlays, callableCards } from '../engine/rules.js';
import { mulberry32 } from '../engine/rng.js';

const HANDS = Number(process.argv[2] || 4);
const rand = mulberry32(Number(process.argv[3] || 1));
const pick = (a) => a[Math.floor(rand() * a.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => {
  console.error('FAIL:', msg);
  process.exit(1);
};

const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const { code } = await (await fetch(`http://localhost:${port}/api/rooms`, { method: 'POST' })).json();
const room = rooms.get(code).room;
const url = `ws://localhost:${port}/api/rooms/${code}/ws`;
const stats = { drops: 0, reconnects: 0, backgrounded: 0, actions: 0, errors: [] };

const phones = [0, 1, 2, 3].map((i) => ({ i, name: `Phone${i}`, pid: String(i + 1).repeat(32), ws: null, token: null, last: null, open: false }));

function connect(ph) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ph.ws = ws;
    ws.onopen = () => {
      ph.open = true;
      ws.send(JSON.stringify({ t: 'hello', name: ph.name, pid: ph.pid, token: ph.token ?? undefined }));
      ws.send(JSON.stringify({ t: 'visible', visible: true }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'welcome') {
        ph.token = m.token;
        if (m.seat === null) ws.send(JSON.stringify({ t: 'sit', seat: ph.i, name: ph.name }));
        resolve();
      } else if (m.t === 'state') ph.last = m;
      else if (m.t === 'error') stats.errors.push(`${ph.name}: ${m.message}`);
    };
    ws.onclose = () => {
      if (ph.ws === ws) ph.open = false;
    };
  });
}

for (const ph of phones) await connect(ph);
await sleep(300);

let handsDone = 0;
let lastDone = 0;
const deadline = Date.now() + HANDS * 60_000;
while (handsDone < HANDS) {
  if (Date.now() > deadline) fail(`timed out after ${handsDone} hands: ${JSON.stringify(stats)}`);
  const r = rand();
  const online = phones.filter((p) => p.open);
  if (r < 0.03 && online.length > 1) {
    const ph = pick(online);
    ph.ws.close(); // a phone loses signal
    ph.open = false;
    stats.drops++;
  } else if (r < 0.06) {
    const off = phones.filter((p) => !p.open);
    if (off.length) {
      await connect(pick(off)); // and gets it back
      stats.reconnects++;
    }
  } else if (r < 0.08 && online.length) {
    const ph = pick(online);
    ph.ws.send(JSON.stringify({ t: 'visible', visible: false })); // locks the screen for a moment
    setTimeout(() => ph.open && ph.ws.send(JSON.stringify({ t: 'visible', visible: true })), 500);
    stats.backgrounded++;
  } else {
    for (const ph of online) {
      const s = ph.last;
      const v = s?.view;
      if (!s || s.you === null) continue;
      let msg = null;
      if (!v || v.phase === 'done') msg = rand() < 0.5 ? { t: 'start', config: { washRule: 'off' } } : null;
      else if (v.turn === s.you && v.phase === 'bidding') msg = { t: 'action', action: rand() < 0.7 ? { type: 'pass' } : { type: 'bid', bid: legalBids(v)[0] } };
      else if (v.turn === s.you && v.phase === 'partner') msg = { t: 'action', action: { type: 'callPartner', card: pick(callableCards(v)) } };
      else if (v.turn === s.you && v.phase === 'play') msg = { t: 'action', action: { type: 'play', card: pick(legalPlays(v, s.you)) } };
      if (msg?.action?.type === 'bid' && !msg.action.bid) msg.action = { type: 'pass' };
      if (msg) {
        ph.ws.send(JSON.stringify(msg));
        stats.actions++;
        break;
      }
    }
  }
  await sleep(40);

  // Invariants against the server's own state.
  const d = room.toJSON();
  for (const ph of phones) if (d.seats[ph.i]?.token !== ph.token) fail(`${ph.name} lost seat ${ph.i}`);
  if (d.game?.phase === 'done' && d.handNo !== lastDone) {
    lastDone = d.handNo;
    handsDone++;
    console.log(`hand ${handsDone}/${HANDS} done · ${JSON.stringify(stats, (k, v) => (k === 'errors' ? v.length : v))}`);
  }
}

// Quiet moment: everyone back, then views must match the server exactly.
for (const ph of phones.filter((p) => !p.open)) await connect(ph);
await sleep(800);
const d = room.toJSON();
for (const ph of phones) {
  const hand = ph.last?.view?.hand;
  if (d.game && hand && [...hand].sort().join() !== [...d.game.hands[ph.i]].sort().join()) fail(`${ph.name} sees a stale hand`);
}
// Errors a well-behaved client can still see in a race: acting just as a bot took the turn, or
// dealing just as someone else did. Anything else is a bug.
const unexpected = stats.errors.filter((e) => !/Not your turn|A hand is in progress|No hand in progress/.test(e));
if (unexpected.length) fail(`unexpected server errors: ${unexpected.join('; ')}`);
console.log(`LOAD OK · ${HANDS} hands · ${JSON.stringify({ ...stats, errors: stats.errors.length })}`);
for (const ph of phones) ph.ws.close();
server.close();
process.exit(0);
