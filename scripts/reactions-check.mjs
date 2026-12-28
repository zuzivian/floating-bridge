// Browser check for quick reactions (headless Chromium, two players at 390 px).
//   node scripts/reactions-check.mjs            (--shots also saves docs/reactions/*.png)
// - Between hands, "React" opens the fixed row; it works from the keyboard.
// - The other player sees a bubble at the sender's seat, hears it read out, and it goes after a moment.
// - With reduce motion, the bubble appears without animation.
// - Menu → Mute reactions hides them on that device; none can be sent once a hand is dealt.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { startServer } from '../server/local.js';
import { botAction } from '../engine/bots.js';
import { playerView } from '../engine/rules.js';
import { REACTION_SHOW_MS, REACTION_GAP_MS } from '../engine/reactions.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const ok = (cond, what) => {
  if (!cond) {
    console.error('FAIL:', what);
    process.exit(1);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = process.argv.includes('--shots');
if (shots) mkdirSync('docs/reactions', { recursive: true });

const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
async function open(name, opts = {}) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1, ...opts });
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
const bo = await open('Bo', { reducedMotion: 'reduce' });
await bo.goto(`${base}?room=${code}`);
await sleep(300);
await bo.fill('#start-name', 'Bo');
await bo.click('#start-go');
await sleep(900);
ok(rooms.get(code).room.toJSON().seats.filter(Boolean).length === 2, 'both seated');
ok((await ana.locator('[data-key="react"]').count()) === 0, 'the waiting room has no reactions ("Wait" uses that channel)');

// Reactions are for between hands: deal one and let the bots finish it.
const theRoom = rooms.get(code).room;
function playOut() {
  while (theRoom.data.game.phase !== 'done') {
    const g = theRoom.data.game;
    theRoom.apply(botAction(playerView(g, g.turn)), Date.now());
  }
  theRoom.broadcast(Date.now());
}
await ana.click('[data-key="deal"]');
await sleep(300);
playOut();
for (const p of [ana, bo]) {
  await p.waitForSelector('#result-dialog[open]');
  await p.keyboard.press('Escape');
}

// Ana reacts from the keyboard: React, then the 4th button ("Thanks").
await ana.focus('[data-key="react"]');
await ana.keyboard.press('Enter');
await sleep(200);
ok((await ana.getAttribute('[data-key="react"]', 'aria-expanded')) === 'true', 'React opens the row');
ok((await ana.locator('.react-row button').count()) === 6, 'six fixed reactions');
await ana.focus('[data-key="react:3"]');
await ana.keyboard.press('Enter');
await sleep(400);
const bubble = bo.locator('.react-bubble');
ok((await bubble.count()) === 1, 'Bo sees one bubble');
ok((await bubble.textContent()).includes('Thanks'), `bubble says Thanks: "${await bubble.textContent()}"`);
const anaSeat = String(rooms.get(code).room.toJSON().seats.findIndex((s) => s?.name === 'Ana'));
ok((await bubble.getAttribute('data-reaction')) === anaSeat, "at Ana's seat");
ok((await bo.textContent('#announcer')).includes('Ana: Thanks'), `read out: "${await bo.textContent('#announcer')}"`);
ok((await bubble.evaluate((e) => getComputedStyle(e).animationName)) === 'none', 'reduce motion: no animation');
ok((await ana.locator('.react-bubble').evaluate((e) => getComputedStyle(e).animationName)) === 'react-pop', 'otherwise it pops in');
const box = await bubble.boundingBox();
ok(box && box.x >= 0 && box.x + box.width <= 390, `bubble stays on screen at 390 px: ${JSON.stringify(box)}`);
if (shots) await bo.screenshot({ path: 'docs/reactions/bubble-390.png' });
await sleep(REACTION_SHOW_MS + 300);
ok((await bo.locator('.react-bubble').count()) === 0, 'and goes after a moment');

// Bo mutes reactions; Ana's next one doesn't show for Bo.
await bo.click('#btn-menu');
await bo.click('#btn-mute-reactions');
ok((await bo.getAttribute('#btn-mute-reactions', 'aria-pressed')) === 'true', 'mute is on');
await bo.keyboard.press('Escape');
await sleep(Math.max(0, REACTION_GAP_MS - REACTION_SHOW_MS));
await ana.click('[data-key="react"]');
await ana.click('[data-key="react:0"]');
await sleep(400);
ok((await bo.locator('.react-bubble').count()) === 0, 'muted: no bubble');
ok((await ana.locator('.react-bubble').count()) === 1, 'Ana still sees her own');
ok((await bo.locator('[data-key="react"]').count()) === 0, 'muted: no React button either');

// Once a hand is dealt, there's no React button.
await ana.click('[data-key="deal"]');
await sleep(600);
ok((await ana.locator('[data-key="react"]').count()) === 0, 'no reactions mid-hand');

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('REACTIONS OK');
await b.close();
server.close();
process.exit(0);
