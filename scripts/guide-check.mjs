// Browser check for the guided first hand (headless Chromium, a 375x667 phone).
//   node scripts/guide-check.mjs            (--shots also saves docs/guide/*.png)
// - A first visit offers "Learn in 3 hands"; Play now or Learn remembers it on this device only.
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
const ctx = await b.newContext({ viewport: { width: 375, height: 667 }, deviceScaleFactor: shots ? 2 : 1 });
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

await p.goto(base);
await sleep(400);
ok(await p.isVisible('#guide-offer'), 'a first visit offers the lessons');
await sleep(1500);
ok((await p.locator('.seat-bid').count()) === 0, 'the bots wait while a newcomer reads the offer');
const offerText = (await p.textContent('#guide-offer')).replace(/\s+/g, ' ');
ok(offerText.includes('Learn it in 3 short hands against the bots'), `banner text: "${offerText}"`);
ok((await p.textContent('#btn-guide-start')).trim() === 'Learn in 3 hands', 'the primary button says Learn in 3 hands');
ok((await p.textContent('#btn-guide-skip')).trim() === 'Play now with bots', 'and the other says Play now with bots');
ok((await p.textContent('#btn-guide')).trim() === 'Learn in 3 hands', 'menu label before any lesson');
if (shots) await p.screenshot({ path: 'docs/guide/offer-375x667.png' });
await p.click('#btn-guide-start');
await sleep(300);
ok(await p.isHidden('#guide-offer'), 'the offer goes once taken');
ok((await p.evaluate(() => localStorage.getItem('fb-guided-seen'))) === '1', 'remembered on this device');

const lines = new Set();
const INTROS = [
  ['Lesson 1 of 3: Bidding', 'The highest bidder picks trumps'],
  ['Lesson 2 of 3: Calling a partner', 'secret partner'],
  ['Lesson 3 of 3: Trick play', 'stop their side making their bid'],
];
async function checkIntro(i) {
  await sleep(300);
  ok(await p.isVisible('#lesson-dialog'), `the intro for lesson ${i + 1} opens`);
  ok((await p.textContent('#lesson-title')).trim() === INTROS[i][0], `intro heading: "${await p.textContent('#lesson-title')}"`);
  ok((await p.textContent('#lesson-intro')).includes(INTROS[i][1]), `intro text for lesson ${i + 1}`);
  ok((await p.locator('#lesson-intro p').count()) === 3, 'three intro sentences');
  if (shots) await p.screenshot({ path: `docs/guide/intro-${i + 1}-375x667.png` });
  await p.click('#btn-lesson-start');
  await sleep(300);
  ok(await p.isHidden('#lesson-dialog'), 'Start closes the intro');
  
}
// Plays one lesson from the keyboard (I for the hint, then Enter): every move of yours has a coach line,
// one sentence, read out, and fitting on the screen; the whole hand stays on screen at every move.
async function playLesson(i) {
  let checked = 0;
  ok(await p.isVisible('#practice-bar'), 'the lesson label bar shows');
  ok((await p.textContent('#practice-label')).trim() === `Lesson ${i + 1} of 3 · Bidding`, `lesson label while bidding: "${await p.textContent('#practice-label')}"`);
  for (let n = 0; n < 400; n++) {
    if (await p.isVisible('#result-dialog')) break;
    if (await p.isVisible('#coach')) {
      const text = (await p.textContent('#coach')).trim();
      await p.evaluate(() => scrollTo(0, 0));
      const m = await p.evaluate(() => ({ coach: document.querySelector('#coach').getBoundingClientRect(), hand: document.querySelector('#hand').getBoundingClientRect(), h: innerHeight, play: document.querySelector('#hand').classList.contains('your-turn') }));
      ok(m.coach.bottom <= m.h && m.coach.top >= 0, `coach on screen at 375x667 (${Math.round(m.coach.top)}-${Math.round(m.coach.bottom)})`);
      if (m.play) {
        ok((await p.textContent('#practice-label')).endsWith('· Card play'), `the label follows the hand: "${await p.textContent('#practice-label')}"`);
        ok(m.hand.bottom <= m.h + 1, `the hand stays on screen at 375x667 (ends at ${Math.round(m.hand.bottom)})`);
        checked++;
      }
      if (!lines.has(text)) {
        ok(/^[^.!?]+[.!?]$/.test(text), `one sentence: "${text}"`);
        const box = await p.$eval('#coach', (e) => { const r = e.getBoundingClientRect(); return { fits: e.scrollWidth <= e.clientWidth + 1 && r.right <= innerWidth && r.left >= 0, w: r.width }; });
        ok(box.fits, `fits at 375 px: "${text}"`);
        ok(box.w >= 200, `a readable width, not a stray grid cell (${Math.round(box.w)} px): "${text}"`);
        if (lines.size === 0 && shots) await p.screenshot({ path: 'docs/guide/coach-375x667.png' });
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
  ok(await p.isVisible('#result-dialog'), `lesson ${i + 1} reached its end`);
  ok(checked >= 3, `checked ${checked} moves of lesson ${i + 1} at 375x667`);
}

/** After each lesson: a question with no hint, an answer with its reason, and Next always there. */
async function decide(i, pick, answer, right) {
  const box = p.locator('[data-ask]');
  await sleep(400); // the card has finished opening
  ok((await p.textContent('.ask-q')).startsWith('Your turn.'), `lesson ${i + 1} ends with a question`);
  ok((await p.textContent('.ask-answer')) === '' && (await box.locator('.points').count()) === 0 && (await box.locator('.right').count()) === 0, 'no hint before you choose');
  const m = await p.evaluate(() => {
    const d = document.querySelector('#result-dialog');
    const hand = [...document.querySelectorAll('.ask-hand .card')].map((c) => c.getBoundingClientRect());
    return { sideways: d.scrollWidth - d.clientWidth, right: Math.max(...hand.map((x) => x.right)) <= document.querySelector('[data-ask]').getBoundingClientRect().right - 4, small: [...document.querySelectorAll('.ask-options button')].filter((x) => x.getBoundingClientRect().height < 44).length };
  });
  ok(m.sideways <= 0 && m.right && m.small === 0, `the question fits a 375 px phone: ${JSON.stringify(m)}`);
  if (shots) await p.screenshot({ path: `docs/guide/ask-${i + 1}-375x667.png` });
  await p.click(`[data-answer="${pick}"]`);
  const said = await p.textContent('.ask-answer');
  ok(said.startsWith(`${right ? 'Yes' : 'Better'}: ${answer}. `), `the answer: "${said}"`);
  ok(await p.isVisible('#btn-next'), 'and Next is there');
}

await checkIntro(0);
await playLesson(0);
const all1 = [...lines].join(' | ');
for (const [what, re] of [
  ['bidding', /so bid /],
  ['the partner call', /secret partner/],
  ['following suit', /must follow suit/],
  ['trumps', /trump/],
]) ok(re.test(all1), `the coach explained ${what}: ${all1.slice(0, 200)}`);
ok((await p.evaluate(() => localStorage.getItem('fb-lessons'))) === '1', 'lesson 1 is remembered');
ok((await p.textContent('#btn-next')).trim() === 'Next lesson: Calling a partner', `then the next lesson: "${await p.textContent('#btn-next')}"`);
ok((await p.textContent('#result-body')).includes('You won the auction'), 'with what lesson 1 showed');
ok((await p.locator('[data-guide-done]').count()) === 1, 'in the done card');
ok((await p.textContent('.result-kicker')).trim() === INTROS[0][0], 'the card is headed with the lesson, not a match hand');
ok((await p.locator('.result-standings').count()) === 0, 'a lesson has no match standings');
await decide(0, 1, 'bid 1 spade', false);
ok((await p.locator('[data-ask] .points').count()) > 0, 'then the points are shown, to check your own count');
await p.click('[data-ask-more]');
ok((await p.textContent('.ask-q')).includes('How high would you go?'), 'and how high');
await p.click('[data-answer="1"]');
ok((await p.textContent('.ask-answer')).startsWith('Yes: 2 spades. '), `answered: "${await p.textContent('.ask-answer')}"`);
await p.click('#btn-next');
await checkIntro(1);
await playLesson(1);
ok((await p.evaluate(() => localStorage.getItem('fb-lessons'))) === '2', 'lesson 2 is remembered');
ok((await p.textContent('#btn-next')).trim() === 'Next lesson: Trick play', 'then lesson 3');
await decide(1, 1, 'the king of hearts', true);
await p.click('#btn-next');
await checkIntro(2);
await playLesson(2);
ok((await p.evaluate(() => localStorage.getItem('fb-lessons'))) === '3', 'lesson 3 is remembered');
ok((await p.textContent('#btn-next')).trim() === 'Play a real hand', 'then a real hand');
ok((await p.textContent('#result-body')).includes('That’s the whole game'), 'with what lesson 3 showed');
ok((await p.locator('[data-guide-done]').count()) === 1, "and what they've seen, with Find a game online");
ok((await p.locator('#result-body button', { hasText: 'Find a game online' }).count()) === 1, 'Find a game online is offered');
await decide(2, 0, 'the 4 of clubs', false);
if (shots) await p.screenshot({ path: 'docs/guide/done-375x667.png' });

// Then practice hands, with tips on, counted on this device.
await p.click('#btn-next');
await sleep(800);
ok((await p.evaluate(() => localStorage.getItem('fb-practice'))) === '0', 'practice starts, stored on this device');
ok(await p.isVisible('#practice-bar'), 'the practice bar shows');
ok((await p.textContent('#scores-sum')).includes('hand 1 of 4'), `three lessons later, the first real hand starts the match: "${await p.textContent('#scores-sum')}"`);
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
await q.waitForFunction(() => document.querySelector('.seat-bid, #bid-grid'), null, { timeout: 5000 }); // and the bots play on
// Leaving a lesson for a hand of your own, or for a room, leaves the lesson: no label, tips or progress.
for (const [what, go] of [
  ['New hand', () => q.evaluate(() => document.querySelector('#btn-new').click())],
  ['a room', async () => {
    await q.evaluate(() => { localStorage.setItem('fb-name', 'Ana'); document.querySelector('#btn-online').click(); });
    await q.click('#btn-create');
    await q.waitForSelector('[data-key="deal"]');
  }],
]) {
  await q.evaluate(() => document.querySelector('#btn-guide').click());
  await q.click('#btn-lesson-start');
  await sleep(200);
  ok(await q.isVisible('#practice-bar'), 'in a lesson');
  await go();
  await sleep(200);
  ok(await q.isHidden('#practice-bar'), `${what} ends the lesson`);
  ok(await q.isVisible('#scores'), `${what} is scored`);
}
await ctx2.close();

// A hand weak enough to wash, while someone else is to bid: Hint offers the wash (it said "Nothing to do",
// with the Wash button right there), and How to play tells the truth about the turn clock.
const ctx3 = await b.newContext({ viewport: { width: 390, height: 844 } });
const w = await ctx3.newPage();
w.on('pageerror', (e) => errors.push(e.message));
await w.goto(base);
await sleep(300);
const washHint = await w.evaluate(() => {
  document.querySelector('#opt-seed').value = 'wash-2';
  document.querySelector('#btn-new').click();
  document.querySelector('#btn-hint').click();
  return { marked: document.querySelector('.hinted')?.dataset.key, why: document.querySelector('#coach').textContent };
});
ok(washHint.marked === 'wash' && washHint.why.includes('you may call a wash'), `Hint out of turn offers the wash: ${JSON.stringify(washHint)}`);
await w.click('#btn-menu');
await w.click('#btn-help');
const help = await w.textContent('#help-dialog');
ok(help.includes('You have 45 seconds for each move') && !help.includes('no time limits'), 'How to play gives the real time per move');
await ctx3.close();

// A returning player gets a clear start: the bots wait, and there are three ways on.
await p.reload();
await sleep(1200);
ok((await p.isVisible('#guide-offer')) && (await p.locator('.seat-bid').count()) === 0, 'back again: a clear start, not the middle of a bot hand');
const ways = async () => (await p.locator('#guide-offer button:visible').allTextContents()).map((t) => t.trim()).sort().join(' / ');
ok((await ways()) === 'Continue with bots / Learn in 3 hands / Quick match', `the ways on: ${await ways()}`);
ok((await p.textContent('#guide-text')).trim() === 'Welcome back.' && (await p.locator('#btn-guide-skip.primary').count()) === 1, 'the bots first, once the lessons are done');
ok(await p.evaluate(() => document.querySelector('#hand').getBoundingClientRect().bottom <= innerHeight), `with your hand on screen (${await p.evaluate(() => Math.round(document.querySelector('#hand').getBoundingClientRect().bottom))} of 667)`);
if (shots) await p.screenshot({ path: 'docs/guide/back-375x667.png' });
ok((await p.textContent('#btn-guide')).trim() === 'Learn in 3 hands', 'the menu keeps the one name');
await p.click('#btn-guide-skip');
await p.waitForFunction(() => document.querySelector('.seat-bid, #bid-grid'), null, { timeout: 5000 });
await p.evaluate(() => localStorage.setItem('fb-lessons', '1'));
await p.reload();
await sleep(400);
ok((await p.textContent('#guide-text')).includes('Lesson 2 of 3 is next.') && (await p.locator('#btn-guide-start.primary').count()) === 1, 'partway through, the lessons come first');
ok((await p.textContent('#btn-guide')).trim() === 'Learn in 3 hands', `menu after one lesson: "${await p.textContent('#btn-guide')}"`);
await p.click('#btn-guide-quick');
ok(await p.isVisible('#online-dialog'), 'Quick match goes to Find a game (asking for a name first)');
await p.keyboard.press('Escape');
await p.click('#btn-menu');
await p.click('#btn-guide');
await sleep(300);
ok((await p.textContent('#lesson-title')).trim() === INTROS[1][0], 'the menu resumes at lesson 2');
await p.keyboard.press('Escape');
await sleep(300);
ok(await p.isHidden('#lesson-dialog') && (await p.textContent('#practice-label')).trim() === 'Lesson 2 of 3 · Bidding', 'Escape just starts the lesson');
ok((await p.locator('#btn-guide').count()) === 1, 'still in the menu');

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log(`GUIDE OK (${lines.size} coach lines)`);
await b.close();
server.close();
process.exit(0);
