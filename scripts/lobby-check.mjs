// Browser check for the lobby and quick match (headless Chromium, three players).
//   node scripts/lobby-check.mjs            (--shots also saves docs/lobby/*.png)
// - "Find a game" opens a quick-match table and seats you; the panel counts down to the auto-deal.
// - Another player sees it under Open tables and joins with one tap.
// - A third "Find a game" lands at the same table instead of opening a new one, and is told so.
// - An established player far from that table's rating gets their own table (rating-aware match).
// - A fourth player fills the table, then leaves for good: once the abandon time has passed, the
//   lobby offers that seat again and "Find a game" seats a newcomer in it. The leaver, coming back,
//   is told their seat went to someone else.
<<<<<<< HEAD
// - Menu → Quick match: with a saved name it seats you at a quick table in one tap; with no name
//   it opens Play online at the name field.
=======
// - Once that full table is playing, it's listed with Watch (and no Join): watching shows the
//   table as a spectator, with nobody's cards, and doesn't take a seat.
>>>>>>> origin/master
import { createRequire } from 'node:module';
import { startServer } from '../server/local.js';
import { ABANDON_MS } from '../server/room.js';
import { LobbyStore, memoryKV } from '../server/lobby.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const ok = (cond, what) => {
  if (!cond) {
    console.error('FAIL:', what);
    process.exit(1);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = process.argv.includes('--shots');

const lobby = new LobbyStore(memoryKV());
const { server, rooms, port } = await startServer({ port: 0, vapid: null, lobby });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
async function open(name, rating = null) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
  if (rating) {
    // An established player at this rating, as their device's history would say.
    await ctx.addInitScript((r) => {
      const h = Array.from({ length: 25 }, (_, i) => ({ id: `OLD:${i}`, at: i, rating: r, games: i + 1, delta: 0, bid: '2S', won: true, declaring: false }));
      localStorage.setItem('fb-rating-history', JSON.stringify(h));
    }, rating);
  }
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await p.goto(base);
  await p.click('#btn-menu');
  await p.click('#btn-online');
  await p.fill('#online-name', name);
  return p;
}

const ana = await open('Ana');
ok(await ana.isVisible('#btn-quick'), '"Find a game" offered');
ok(await ana.isHidden('#lobby-list'), 'no open tables yet');
await ana.click('#btn-quick');
await sleep(900);
const code = (await ana.textContent('#room-code')).trim();
const room = rooms.get(code).room;
ok(room.toJSON().quick && room.toJSON().listed, 'a quick, listed table');
ok(room.toJSON().seats[0]?.name === 'Ana', 'Ana seated');
ok((await ana.textContent('.quick-note')).startsWith('New quick table'), 'Ana is told she opened a table');
const looking = await ana.textContent('[data-looking]');
ok(/^Looking for players near 1200 \(±1[5-9]\d\)… widening\.$/.test(looking), `says who it's looking for: "${looking}"`);
await sleep(2100);
const looking2 = await ana.textContent('[data-looking]');
ok(looking2 !== looking, `the range widens while waiting: "${looking}" → "${looking2}"`);
const countdown = await ana.textContent('[data-autodeal]');
ok(/^Quick match: dealing in 0:(5\d|60|[0-5]\d)|^Quick match: dealing in 1:00/.test(countdown), `countdown: "${countdown}"`);
if (shots) await ana.screenshot({ path: 'docs/lobby/quick-table-390.png' });

const bo = await open('Bo');
await sleep(600);
ok(await bo.isVisible('#lobby-list'), 'Bo sees Open tables');
const row = await bo.textContent('#lobby-tables li');
ok(row.includes(code) && row.includes('1 person') && row.includes('3 seats free'), `table row: "${row}"`);
if (shots) await bo.locator('#online-dialog').screenshot({ path: 'docs/lobby/open-tables-390.png' });
await bo.click('#lobby-tables li button');
await sleep(900);
ok((await bo.textContent('#room-code')).trim() === code, 'Bo joined from the list');
ok(room.toJSON().seats.filter(Boolean).length === 2, 'Bo seated too');

const cy = await open('Cy');
await sleep(300);
await cy.click('#btn-quick');
await sleep(900);
ok((await cy.textContent('#room-code')).trim() === code, 'Cy matched to the same table, not a new one');
ok((await cy.textContent('.quick-note')).startsWith('Matched with a table'), `Cy is told she was matched: "${await cy.textContent('.quick-note')}"`);
ok(rooms.size === 1, `one table only (${rooms.size})`);

// An established 1800 is too far from a fresh table of new players: they get their own table.
const dee = await open('Dee', 1800);
await sleep(300);
await dee.click('#btn-quick');
await sleep(900);
ok((await dee.textContent('#room-code')).trim() !== code, 'a far-apart player is not dropped into the beginners\' table');
ok(rooms.size === 2, `a second table opened (${rooms.size})`);

// Eve fills the last seat, then leaves for good.
const eve = await open('Eve');
await eve.click('#btn-quick');
await sleep(900);
ok((await eve.textContent('#room-code')).trim() === code, 'Eve matched to the table');
ok(room.toJSON().seats.every(Boolean), 'the table is full');
const eveSeat = room.toJSON().seats.findIndex((s) => s.name === 'Eve');
await eve.goto('about:blank'); // gone (her device keeps its seat token)
await sleep(500);
ok((await lobby.list(Date.now())).every((t) => t.code !== code), 'a full table is not offered');
// Her abandon time passes (moved back rather than waited out). In the server, the room's alarm at
// that moment re-sends the table's summary to the lobby; here we do that step directly.
room.data.seats[eveSeat].disconnectedAt -= ABANDON_MS + 1;
await lobby.update(room.lobbySummary(Date.now()), Date.now());
ok((await lobby.list(Date.now())).some((t) => t.code === code && t.seatsFree === 1), 'the lobby offers her seat again');
const fay = await open('Fay');
await fay.click('#btn-quick');
await sleep(1200);
ok((await fay.textContent('#room-code')).trim() === code, 'Fay matched to that table');
ok(room.toJSON().seats[eveSeat]?.name === 'Fay', `Fay sat in Eve's old seat (${room.toJSON().seats[eveSeat]?.name})`);
if (shots) await fay.screenshot({ path: 'docs/lobby/took-seat-390.png' });
// Eve comes back to the room link: she watches, and is told why.
await eve.goto(`${base}?room=${code}`);
await sleep(1200);
const note = await eve.textContent('#spectator-note');
ok(await eve.isVisible('#spectator-note') && note.includes('your seat went to another player'), `Eve is told: "${note}"`);
ok(!room.toJSON().seats.some((s) => s?.name === 'Eve'), 'Eve is watching, not seated');
if (shots) await eve.screenshot({ path: 'docs/lobby/lost-seat-390.png' });

// Anyone can deal sooner than the countdown.
await ana.locator('#panel button.primary').click();
await sleep(500);
ok(room.toJSON().game?.phase === 'bidding', 'Deal now works');

<<<<<<< HEAD
// Menu → Quick match, one tap with a name saved on this device.
{
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const hal = await ctx.newPage();
  hal.on('pageerror', (e) => errors.push(`Hal: ${e.message}`));
  await hal.goto(base);
  await hal.evaluate(() => localStorage.setItem('fb-name', 'Hal'));
  await hal.click('#btn-menu');
  await hal.click('#btn-quickmatch');
  await sleep(1200);
  const hCode = (await hal.textContent('#room-code')).trim();
  ok(rooms.has(hCode) && rooms.get(hCode).room.toJSON().quick, 'Quick match put Hal at a quick table');
  ok(rooms.get(hCode).room.toJSON().seats.some((s) => s?.name === 'Hal'), 'and seated him');
  ok(!(await hal.evaluate(() => document.querySelector('#online-dialog').open)), 'without leaving the dialog open');
  // No name yet: Play online opens at the name field instead.
  const ivy = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await ivy.goto(base);
  const before = rooms.size;
  await ivy.click('#btn-menu');
  await ivy.click('#btn-quickmatch');
  await sleep(500);
  ok(await ivy.evaluate(() => document.querySelector('#online-dialog').open && document.activeElement?.id === 'online-name'), 'no name: asks for one');
  ok(rooms.size === before, 'and opens no table');
}
=======
// The full table, now playing, is listed to watch: Watch only, no Join.
await lobby.update(room.lobbySummary(Date.now()), Date.now());
const gus = await open('Gus');
await sleep(600);
const gRow = gus.locator('#lobby-tables li', { hasText: code });
ok((await gRow.locator('[data-watch]').count()) === 1, 'a full table with a hand on offers Watch');
ok((await gRow.locator('[data-join]').count()) === 0, 'and no Join');
if (shots) await gus.locator('#online-dialog').screenshot({ path: 'docs/lobby/watch-390.png' });
await gRow.locator('[data-watch]').click();
await sleep(1200);
ok((await gus.textContent('#room-code')).trim() === code, 'Gus is at the table');
ok(!room.toJSON().seats.some((s) => s?.name === 'Gus'), 'watching, not seated');
ok(await gus.isVisible('#spectator-note'), `told he's watching: "${await gus.textContent('#spectator-note')}"`);
ok((await gus.locator('#hand .card, #hand button').count()) === 0, 'sees nobody\'s cards');
const wide = await gus.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
ok(wide, 'no sideways scroll while watching');
>>>>>>> origin/master

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('LOBBY OK');
await b.close();
server.close();
process.exit(0);
