// Browser check for the guided first hand (headless Chromium, a 390 px phone).
//   node scripts/guide-check.mjs            (--shots also saves docs/guide/*.png)
// - A first visit offers "Play a guided hand"; Skip or Play remembers it on this device only.
// - Played from the keyboard (I for the hint, then Enter), every move of yours has a coach line,
//   one sentence, read out, and fitting on the screen; the bidding, partner call, following suit and
//   trumps all come up.
// - The result card says what you've seen and offers a real hand or a game online.
// - Then practice hands with tips on (a Tips off toggle, and Why? on demand), counted on the device;
//   after the last one, "Ready to play people?" in plain words, and Invite a friend opens the room flow.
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
if (shots) mkdirSync('docs/guide', { recursive: true });

const { server, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

await p.goto(base);
await sleep(400);
ok(await p.isVisible('#guide-offer'), 'a first visit offers the guided hand');
if (shots) await p.screenshot({ path: 'docs/guide/offer-390.png' });
await p.click('#btn-guide-start');
await sleep(300);
ok(await p.isHidden('#guide-offer'), 'the offer goes once taken');
ok((await p.evaluate(() => localStorage.getItem('fb-guided-seen'))) === '1', 'remembered on this device');

const lines = new Set();
for (let i = 0; i < 400; i++) {
  if (await p.isVisible('#result-dialog')) break;
  if (await p.isVisible('#coach')) {
    const text = (await p.textContent('#coach')).trim();
    if (!lines.has(text)) {
      ok(/^[^.!?]+[.!?]$/.test(text), `one sentence: "${text}"`);
      const fits = await p.$eval('#coach', (e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth);
      ok(fits, `fits at 390 px: "${text}"`);
      if (lines.size === 0 && shots) await p.screenshot({ path: 'docs/guide/coach-390.png' });
      lines.add(text);
      await sleep(120);
      ok((await p.textContent('#announcer')).includes(text.slice(0, 30).replace(/[.!?]$/, '')), `read out with "Your turn": "${text}" vs "${await p.textContent('#announcer')}"`);
    }
    // Take the hinted move from the keyboard.
    await p.keyboard.press('i');
    await sleep(120);
    await p.keyboard.press('Enter');
    if (await p.isVisible('#partner-confirm, [data-key="call-confirm"]').catch(() => false)) await p.keyboard.press('Enter');
  }
  await sleep(250);
}
ok(await p.isVisible('#result-dialog'), 'the guided hand reached its end');
const all = [...lines].join(' | ');
for (const [what, re] of [
  ['bidding', /so bid /],
  ['the partner call', /secret partner/],
  ['following suit', /must follow suit/],
  ['trumps', /trump/],
]) ok(re.test(all), `the coach explained ${what}: ${all.slice(0, 200)}`);
ok((await p.textContent('#btn-next')).trim() === 'Play a real hand', 'then a real hand');
ok((await p.locator('[data-guide-done]').count()) === 1, "and what they've seen, with Find a game online");
if (shots) await p.screenshot({ path: 'docs/guide/done-390.png' });

// Then practice hands, with tips on, counted on this device.
await p.click('#btn-next');
await sleep(800);
ok((await p.evaluate(() => localStorage.getItem('fb-practice'))) === '0', 'practice starts, stored on this device');
ok(await p.isVisible('#practice-bar'), 'the practice bar shows');
ok((await p.textContent('#practice-label')).startsWith('Practice hand 1 of 3'), `labelled: "${await p.textContent('#practice-label')}"`);
// Skip ahead to the last practice hand, turn tips off, and ask "Why?" for one move instead.
await p.evaluate(() => localStorage.setItem('fb-practice', '2'));
await p.click('#btn-practice-tips');
let asked = false;
for (let i = 0; i < 400; i++) {
  if (await p.isVisible('#result-dialog')) break;
  if (await p.isVisible('#btn-why')) {
    if (!asked) {
      ok(await p.isHidden('#coach'), 'tips off: no line until asked');
      await p.click('#btn-why');
      await sleep(150);
      const why = (await p.textContent('#coach')).trim();
      ok(await p.isVisible('#coach') && /^[^.!?]+[.!?]$/.test(why), `Why? gives one sentence: "${why}"`);
      asked = true;
    }
    await p.keyboard.press('i');
    await sleep(120);
    await p.keyboard.press('Enter');
  }
  await sleep(250);
}
ok(asked, 'Why? was offered on a move');
ok(await p.isVisible('#result-dialog'), 'the last practice hand ended');
await p.click('#btn-next');
await sleep(500);
// After the last practice hand: the plain-words card about playing people.
ok(await p.isVisible('#ready-dialog'), '"Ready to play people?" opens');
const ready = await p.textContent('#ready-lines');
ok(ready.includes('a minute') && ready.includes('45 seconds') && ready.includes('first 20 rated hands'), `it says what the game does: "${ready.slice(0, 160)}"`);
ok((await p.locator('#ready-lines li').count()) === 5, 'five points');
if (shots) await p.screenshot({ path: 'docs/guide/ready-390.png' });
await p.click('#btn-ready-invite');
await sleep(300);
ok(await p.isVisible('#online-dialog'), 'Invite a friend goes to the usual room flow');
ok((await p.evaluate(() => document.activeElement?.id)) === 'btn-create', 'with Create a room ready');
await p.keyboard.press('Escape');

// A newcomer who just plays instead: their first move puts the offer away (so it never pushes their
// hand off a small screen for a whole hand), and it isn't offered again.
const ctx2 = await b.newContext({ viewport: { width: 375, height: 667 } });
const q = await ctx2.newPage();
q.on('pageerror', (e) => errors.push(e.message));
await q.goto(base);
await sleep(400);
ok(await q.isVisible('#guide-offer'), 'offered to a second newcomer');
await q.evaluate(() => document.querySelector('#btn-new').click());
await sleep(300);
ok(await q.isHidden('#guide-offer'), 'dealing a hand of their own puts it away');
ok((await q.evaluate(() => localStorage.getItem('fb-guided-seen'))) === '1', 'and it is remembered');
await ctx2.close();

// A second visit doesn't offer it again (it's in the menu instead).
await p.reload();
await sleep(400);
ok(await p.isHidden('#guide-offer'), 'not offered twice');
ok((await p.locator('#btn-guide').count()) === 1, 'still in the menu');

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log(`GUIDE OK (${lines.size} coach lines)`);
await b.close();
server.close();
process.exit(0);
