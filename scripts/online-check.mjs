// Browser check for online play on flaky connections (headless Chromium, two players).
//   node scripts/online-check.mjs            (--shots also saves docs/online/*.png)
// - Going offline shows the "connection lost" banner over the table and holds input; coming back
//   reconnects and keeps the seat.
// - The other player sees "Away · m:ss" counting down to the bot takeover.
// - A socket that looks open but is dead (the server stops answering) is caught by the resume check:
//   ping, no pong within 4 s, reconnect.
// - "Your turn" gives a cue while the game is on screen (counted through a stubbed navigator.vibrate).
import { createRequire } from 'node:module';
import { startServer } from '../server/local.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const ok = (cond, what) => {
  if (!cond) {
    console.error('FAIL:', what);
    process.exit(1);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
async function player(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: process.argv.includes('--shots') ? 2 : 1 });
  await ctx.addInitScript(() => {
    window.__vibrations = 0;
    navigator.vibrate = () => (window.__vibrations++, true);
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
    window.__setHidden = (h) => {
      hidden = h;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  return { ctx, p };
}

const A = await player('A');
const B = await player('B');
await A.p.goto(base);
await A.p.click('#btn-menu');
await A.p.click('#btn-online');
await A.p.fill('#online-name', 'Ana');
await A.p.click('#btn-create');
await sleep(800);
const code = await A.p.textContent('#room-code');
await B.p.goto(`${base}?room=${code}`);
await sleep(300);
await B.p.fill('#online-name', 'Bo');
await B.p.click('#btn-join');
await sleep(800);
await sleep(400);
const room = rooms.get(code).room;
// Both were seated on joining (auto-sit): Bo opposite Ana.
{
  const seats = room.toJSON().seats.map((x) => x?.name ?? null);
  const ia = seats.indexOf('Ana');
  ok(ia >= 0 && seats[(ia + 2) % 4] === 'Bo', `auto-sit: Bo opposite Ana (${seats.join(', ')})`);
}
const seatA = room.toJSON().seats.findIndex((s) => s?.name === 'Ana');

// Turn cue: make it Ana's turn to bid and check the cue fired (the page counts as touched by the clicks above).
room.data.dealer = (seatA + 2) % 4; // start() moves the dealer on one, and the next seat bids first: Ana
await A.p.locator('#panel button.primary').click();
await sleep(600);
ok(room.toJSON().game.turn === seatA, 'Ana to bid');
ok((await A.p.evaluate(() => window.__vibrations)) === 1, 'turn cue on my turn');
ok((await B.p.evaluate(() => window.__vibrations)) === 0, 'no cue for the other player');

// Offline: banner over the table, input held; others see a countdown.
await A.ctx.setOffline(true);
await sleep(1500);
ok(await A.p.isVisible('#conn-banner'), 'banner shown when offline');
ok((await A.p.textContent('#conn-banner-text')).includes('offline'), 'banner says offline');
ok(await A.p.evaluate(() => document.body.classList.contains('conn-lost')), 'table held while offline');
// Emulated offline keeps the socket open, so drop it on the server's side, as a lost mobile link
// would: the others see the countdown, and Ana's socket is now dead without knowing it.
for (const [id, c] of [...room.conns.entries()]) if (c.name === 'Ana') room.disconnect(id, Date.now());
await sleep(300);
const t1 = await B.p.textContent(`[data-away="${seatA}"]`).catch(() => '');
ok(/^Away · 1:(2\d|30)$/.test(t1), `countdown shown to others: "${t1}"`);
if (process.argv.includes('--shots')) {
  await A.p.screenshot({ path: 'docs/online/banner-390.png' });
  await B.p.screenshot({ path: 'docs/online/countdown-390.png' });
}
await sleep(2100);
const t2 = await B.p.textContent(`[data-away="${seatA}"]`);
ok(t2 !== t1, `countdown ticks: "${t1}" → "${t2}"`);
await A.ctx.setOffline(false); // back online: the page pings, gets no answer, and reconnects
await sleep(6500);
ok(await A.p.isHidden('#conn-banner'), 'banner gone after reconnecting');
ok(!(await A.p.evaluate(() => document.body.classList.contains('conn-lost'))), 'table usable again');
ok(room.toJSON().seats[seatA]?.name === 'Ana' && !room.isBotSeat(seatA, Date.now()), 'seat kept');
ok((await B.p.locator(`[data-away="${seatA}"]`).count()) === 0, 'countdown gone for others');

// Dead socket: the server stops answering Ana; coming back to the page notices and reconnects.
const conns = () => [...room.conns.values()].filter((c) => c.name === 'Ana').length;
const real = room.message.bind(room);
const deadIds = new Set([...room.conns.entries()].filter(([, c]) => c.name === 'Ana').map(([id]) => id));
room.message = (id, raw, now) => (deadIds.has(id) ? undefined : real(id, raw, now));
// The server still sends to Ana's old socket (as a half-dead link can still deliver late frames),
// but never answers her ping: only a pong may count as proof of life.
const chatter = setInterval(() => room.broadcast(Date.now()), 400);
await A.p.evaluate(() => window.__setHidden(true));
await sleep(200);
await A.p.evaluate(() => window.__setHidden(false));
await sleep(6000);
clearInterval(chatter);
const fresh = [...room.conns.entries()].filter(([id, c]) => c.name === 'Ana' && !deadIds.has(id));
ok(fresh.length >= 1, `reconnected on a new socket after a silent one (Ana sockets: ${conns()})`);
ok(room.toJSON().seats[seatA]?.name === 'Ana', 'seat kept after the dead socket');

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('ONLINE OK');
await b.close();
server.close();
process.exit(0);
