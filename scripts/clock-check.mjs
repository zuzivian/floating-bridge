// Browser check for the turn clock (headless Chromium: Ana on a desktop, Bo on a 390 px phone with
// reduce motion). The server's clock is moved forward instead of waiting out real seconds.
//   node scripts/clock-check.mjs            (--shots also saves docs/clock/*.png)
// - Both players see the clock on the seat whose move it is.
// - Near the end it turns urgent (an emptying ring; a plain number under reduce motion) and the person
//   whose move it is hears "10 seconds" once.
// - When it runs out the bot moves for them, and the table labels that move "timed out".
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startServer } from '../server/local.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const ok = (cond, what) => {
  if (!cond) {
    console.error('FAIL:', what);
    process.exit(1);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = process.argv.includes('--shots');
if (shots) mkdirSync('docs/clock', { recursive: true });

let skew = 0;
const { server, rooms, port } = await startServer({ port: 0, vapid: null, now: () => Date.now() + skew });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
async function open(name, opts) {
  const ctx = await b.newContext({ deviceScaleFactor: shots ? 2 : 1, ...opts });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  return p;
}

const ana = await open('Ana', { viewport: { width: 1100, height: 860 } });
await ana.goto(base);
await ana.click('#btn-menu');
await ana.click('#btn-online');
await ana.fill('#online-name', 'Ana');
await ana.click('#btn-create');
await sleep(900);
const code = (await ana.textContent('#room-code')).trim();
const bo = await open('Bo', { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
await bo.goto(`${base}?room=${code}`);
await sleep(300);
await bo.fill('#online-name', 'Bo');
await bo.click('#btn-join');
await sleep(900);
const room = rooms.get(code).room;
const pages = Object.fromEntries(room.toJSON().seats.map((s, i) => [i, s?.name === 'Ana' ? ana : s?.name === 'Bo' ? bo : null]).filter(([, p]) => p));

await ana.click('[data-key="deal"]');
// Bots move quickly; wait for a person's move.
let seat = null;
for (let i = 0; i < 40 && seat === null; i++) {
  await sleep(250);
  const g = room.toJSON().game;
  if (g && g.phase !== 'done' && pages[g.turn] && room.data.clock?.seat === g.turn) seat = g.turn;
}
ok(seat !== null, 'a person has the move');
const mover = pages[seat];
await sleep(400);
for (const [name, p] of [['Ana', ana], ['Bo', bo]]) {
  ok((await p.locator('[data-clock]').count()) === 1, `${name} sees the clock`);
  ok(/^0:\d\d$/.test((await p.textContent('[data-clock]')).replace(/^, time left /, '')), `${name}: clock reads m:ss`);
}

// 36 s later: urgent. Fresh state carries the new time left.
skew += 36_000;
room.broadcast(Date.now() + skew);
await sleep(1300);
ok((await ana.locator('[data-clock].urgent').count()) === 1, 'urgent in the last 15 s');
const anaBg = await ana.$eval('[data-clock]', (e) => getComputedStyle(e).backgroundImage);
const boBg = await bo.$eval('[data-clock]', (e) => getComputedStyle(e).backgroundImage);
ok(anaBg.includes('conic-gradient'), `an emptying ring: ${anaBg.slice(0, 40)}`);
ok(boBg === 'none', `reduce motion: just the number (${boBg.slice(0, 40)})`);
ok((await mover.textContent('#announcer')).includes('10 seconds'), `the mover hears it: "${await mover.textContent('#announcer')}"`);
if (shots) await bo.screenshot({ path: 'docs/clock/urgent-390.png' });

// Time runs out: the bot moves for them, and the move is labelled.
const events = room.data.game.events.length;
skew += 15_000;
room.broadcast(Date.now() + skew);
room.tick(Date.now() + skew);
room.broadcast(Date.now() + skew);
await sleep(800);
ok(room.data.game.events.length > events, 'the bot made the move');
ok(room.data.game.events[events].player === seat, 'for the person who timed out');
const ev = room.data.game.events[events];
for (const [name, p] of [['Ana', ana], ['Bo', bo]]) {
  if (ev.type === 'play') {
    const tag = p.locator('.slot [data-bot-move]');
    ok((await tag.count()) >= 1 && (await tag.first().textContent()).includes('timed out'), `${name}: the card is labelled`);
  } else {
    const tag = p.locator('#auction [data-bot-move]');
    ok((await tag.count()) >= 1 && (await tag.first().textContent()).includes('timed out'), `${name}: the call is labelled in the auction`);
  }
}
if (shots) await ana.screenshot({ path: 'docs/clock/timed-out-1100.png' });

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('CLOCK OK');
await b.close();
server.close();
process.exit(0);
