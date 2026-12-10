// Browser check for the guided first hand (headless Chromium, a 390 px phone).
//   node scripts/guide-check.mjs            (--shots also saves docs/guide/*.png)
// - A first visit offers "Play a guided hand"; Skip or Play remembers it on this device only.
// - Played from the keyboard (I for the hint, then Enter), every move of yours has a coach line,
//   one sentence, read out, and fitting on the screen; the bidding, partner call, following suit and
//   trumps all come up.
// - The result card says what you've seen and offers a real hand or a game online.
// - Then practice hands with tips on (a Tips off toggle; Hint then brings the why), counted on the device;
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
      const box = await p.$eval('#coach', (e) => { const r = e.getBoundingClientRect(); return { fits: e.scrollWidth <= e.clientWidth + 1 && r.right <= innerWidth && r.left >= 0, w: r.width }; });
      ok(box.fits, `fits at 390 px: "${text}"`);
      ok(box.w >= 200, `a readable width, not a stray grid cell (${Math.round(box.w)} px): "${text}"`);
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
// Skip ahead to the last practice hand, turn tips off, and use Hint for one move: it brings its why.
await p.evaluate(() => localStorage.setItem('fb-practice', '2'));
await p.click('#btn-practice-tips');
let asked = false;
for (let i = 0; i < 400; i++) {
  if (await p.isVisible('#result-dialog')) break;
  const mine = await p.evaluate(() => !!document.querySelector('#bid-grid, #hand.your-turn, .partner-cards'));
  // Ask once on a card to play (a wash offer can show the bid grid out of turn).
  const playing = await p.evaluate(() => !!document.querySelector('#hand.your-turn'));
  if (mine) {
    if (!asked && playing) {
      ok(await p.isHidden('#coach'), 'tips off: no line until asked');
      await p.keyboard.press('i');
      await sleep(150);
      const why = (await p.textContent('#coach')).trim();
      const dbg = await p.evaluate(() => ({ hidden: document.querySelector('#coach').hidden, active: document.activeElement?.id, dlg: !!document.querySelector('dialog[open]') }));
      ok(await p.isVisible('#coach') && /^[^.!?]+[.!?]$/.test(why), `Hint brings one sentence of why: "${why}" ${JSON.stringify(dbg)}`);
      ok((await p.textContent('#announcer')).includes(why.slice(0, 25)), 'read out with the hint');
      asked = true;
    } else {
      await p.keyboard.press('i');
      await sleep(120);
    }
    await p.keyboard.press('Enter');
  }
  await sleep(250);
}
ok(asked, 'Hint gave its why on a move');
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

// On a small phone (375x667): the coach line is always on screen and never pushes the hand down.
{
  const c3 = await b.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true });
  const r = await c3.newPage();
  r.on('pageerror', (e) => errors.push(e.message));
  await r.goto(base);
  await r.click('#btn-guide-start');
  let checked = 0;
  for (let i = 0; i < 400; i++) {
    if (await r.isVisible('#result-dialog')) break;
    if (await r.isVisible('#coach')) {
      await r.evaluate(() => scrollTo(0, 0));
      const m = await r.evaluate(() => ({ coach: document.querySelector('#coach').getBoundingClientRect(), hand: document.querySelector('#hand').getBoundingClientRect(), h: innerHeight, play: document.querySelector('#hand').classList.contains('your-turn') }));
      ok(m.coach.bottom <= m.h && m.coach.top >= 0, `coach on screen at 375x667 (${Math.round(m.coach.top)}-${Math.round(m.coach.bottom)})`);
      if (m.play) {
        // The coach line must never push the hand further down than the same table without it.
        // (Late in a hand, a tall seat can already put the hand's last pixels below a 667 px screen:
        // that's the plain table, not the coach; layout-check measures the first trick.)
        const without = await r.evaluate(() => { const c = document.querySelector('#coach'); c.hidden = true; const y = document.querySelector('#hand').getBoundingClientRect().bottom; c.hidden = false; return y; });
        ok(m.hand.bottom <= Math.max(m.h, without) + 1, `the coach doesn't push the hand off a 375x667 screen (ends at ${Math.round(m.hand.bottom)}; ${Math.round(without)} without it)`);
        checked++;
      }
      await r.keyboard.press('i');
      await sleep(100);
      await r.keyboard.press('Enter');
    }
    await sleep(250);
  }
  ok(checked >= 5, `checked ${checked} moves at 375x667`);
  if (shots) await r.screenshot({ path: 'docs/guide/coach-375x667.png' });
  await c3.close();
}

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
