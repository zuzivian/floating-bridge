// Browser check for the lobby and quick match (headless Chromium, three players).
//   node scripts/lobby-check.mjs            (--shots also saves docs/lobby/*.png)
// - "Find a game" opens a quick-match table and seats you; the panel counts down to the auto-deal.
// - Another player sees it under Open tables and joins with one tap.
// - A third "Find a game" lands at the same table instead of opening a new one.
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
const shots = process.argv.includes('--shots');

const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
async function open(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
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
ok(rooms.size === 1, `one table only (${rooms.size})`);

// Anyone can deal sooner than the countdown.
await ana.locator('#panel button.primary').click();
await sleep(500);
ok(room.toJSON().game?.phase === 'bidding', 'Deal now works');

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('LOBBY OK');
await b.close();
server.close();
process.exit(0);
