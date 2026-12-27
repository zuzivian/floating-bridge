// Browser check for the rematch vote (headless Chromium, two players at 390 px).
//   node scripts/rematch-check.mjs          (--shots also saves docs/rematch/*.png)
// - At the end of a match the result card's button says "Rematch" and casts a vote (it deals nobody in).
// - The other player sees "Rematch? 1 of 2 ready · Ana is in" and can say yes too.
// - When everyone here has said yes, the next match starts by itself.
// The last hand of the match is played out on the server by the bots, so the check takes seconds.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startServer } from '../server/local.js';
import { botAction } from '../engine/bots.js';
import { playerView } from '../engine/rules.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const ok = (cond, what) => {
  if (!cond) {
    console.error('FAIL:', what);
    process.exit(1);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = process.argv.includes('--shots');
if (shots) mkdirSync('docs/rematch', { recursive: true });

const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
async function open(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  return p;
}

const ana = await open('Ana');
await ana.goto(base);
await ana.click('#btn-menu');
await ana.click('#btn-online');
await ana.fill('#online-name', 'Ana');
await ana.click('#btn-create');
await sleep(900);
const code = (await ana.textContent('#room-code')).trim();
const bo = await open('Bo');
await bo.goto(`${base}?room=${code}`);
await sleep(300);
await bo.fill('#start-name', 'Bo');
await bo.click('#start-go');
await sleep(900);
const room = rooms.get(code).room;

// Deal, make this the match's last hand, and let the bots play it out for everyone.
await ana.click('[data-key="deal"]');
await sleep(300);
room.data.match = { ...room.data.match, hands: room.data.match.length - 1 };
for (let i = 0; i < 200 && room.data.game.phase !== 'done'; i++) {
  const g = room.data.game;
  room.apply(botAction(playerView(g, g.turn)), Date.now());
}
room.broadcast(Date.now());
ok(room.data.game.phase === 'done' && room.data.match.hands === room.data.match.length, 'the match is over');
await sleep(2200); // the result card opens after the last trick's pause
ok(await ana.isVisible('#result-dialog'), 'Ana sees the result card');
ok((await ana.textContent('#btn-next')).trim() === 'Play again', `the card offers a rematch: "${await ana.textContent('#btn-next')}"`);
const hand = room.data.handNo;
await ana.click('#btn-next');
await sleep(500);
ok(room.data.handNo === hand, 'one vote deals nobody in');
await bo.keyboard.press('Escape');
await sleep(300);
const status = await bo.textContent('[data-rematch]');
ok(status.startsWith('Play again? 1 of 2 ready · Ana is in'), `Bo is told: "${status}"`);
if (shots) await bo.screenshot({ path: 'docs/rematch/vote-390.png' });
await bo.click('[data-key="rematch"]');
await sleep(600);
ok(room.data.handNo === hand + 1 && room.data.match.hands === 0, 'everyone said yes: a new match is dealt');
ok(room.data.seats.map((s) => s?.name ?? '').filter(Boolean).sort().join() === 'Ana,Bo' && (await ana.textContent('#room-code')).trim() === code, 'same room, same code, same seats');
ok((await bo.locator('[data-rematch]').count()) === 0, 'and the vote is gone');

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('REMATCH OK');
await b.close();
server.close();
process.exit(0);
