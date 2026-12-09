// Browser check for the guided first hand (headless Chromium, a 390 px phone).
//   node scripts/guide-check.mjs            (--shots also saves docs/guide/*.png)
// - A first visit offers "Play a guided hand"; Skip or Play remembers it on this device only.
// - Played from the keyboard (I for the hint, then Enter), every move of yours has a coach line,
//   one sentence, read out, and fitting on the screen; the bidding, partner call, following suit and
//   trumps all come up.
// - The result card says what you've seen and offers a real hand or a game online.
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
