// Browser check for the guided first hand (headless Chromium, a 375x667 phone).
//   node scripts/guide-check.mjs            (--shots also saves docs/guide/*.png)
// - A first visit offers "Learn in 3 hands"; Play now or Learn remembers it on this device only.
// - Each lesson starts on the table at once (no intro dialog), with a short title and a 1-2-3 mark.
// - Played from the keyboard (I for the hint, then Enter), every move of yours has a glowing card or bid,
//   a picture and at most six words, fitting on the screen with your whole hand; the coach's one sentence
//   is read out and sits behind "?". The bidding, partner call, following suit and trumps all come up.
// - After each lesson, a question answered by tapping the table: a cross and a shake, or a tick.
// - With "reduce motion" nothing moves; the marks are still there.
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
// Whatever is said, kept: a later read-out replaces an earlier one.
await p.evaluate(() => {
  window.__heard = [];
  new MutationObserver(() => window.__heard.push(document.querySelector('#announcer').textContent)).observe(document.querySelector('#announcer'), { childList: true });
});
await p.click('#btn-guide-start');
await sleep(300);
ok(await p.isHidden('#guide-offer'), 'the offer goes once taken');
ok((await p.evaluate(() => localStorage.getItem('fb-guided-seen'))) === '1', 'remembered on this device');

const lines = new Set();
const labels = [];
const kinds = new Set();
const TITLES = ['Bidding', 'Calling a partner', 'Trick play'];
const words = (t) => t.split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x)).length;
let shown = 0; // every word a lesson put on screen, each time it put it there
const heard = () => p.evaluate(() => window.__heard.join(' | '));
const seenMarks = new Set();
const marksNow = () =>
  p.evaluate(() => {
    const has = { lift: '.hand .card.lift', total: '.seat-total', key: '#points-key .key-chips', led: '#trick .led', crown: '.slot > .mark-crown', lock: '.hand .mark-lock', unknown: '.role-unknown', slide: '.slot.slide', flip: '.seat.flip' };
    return Object.keys(has).filter((k) => document.querySelector(has[k])?.checkVisibility());
  });

async function checkStart(i) {
  await sleep(500);
  ok((await p.locator('dialog[open]').count()) === 0, `lesson ${i + 1} starts on the table: no intro dialog`);
  const title = (await p.textContent('#practice-label strong')).trim();
  ok(title === TITLES[i] && words(title) <= 3, `title: "${title}"`);
  shown += words(title);
  ok((await p.getAttribute('#practice-label .progress', 'aria-label')) === `Lesson ${i + 1} of 3`, 'the 1-2-3 mark says which');
  ok((await p.locator('#practice-label .progress i').count()) === 3 && (await p.textContent('#practice-label .progress i.now')) === String(i + 1), 'with this one filled');
  ok((await heard()).includes(`Lesson ${i + 1} of 3: ${TITLES[i]}.`), 'the lesson is read out as it starts');
  if (i === 0) ok((await heard()).includes('A trick is one card from each player'), 'with the basics, for a screen reader');
}

// Plays one lesson from the keyboard (I for the hint, then Enter).
async function playLesson(i) {
  let checked = 0;
  let pts = false;
  ok(await p.isVisible('#practice-bar'), 'the lesson bar shows');
  for (let n = 0; n < 600; n++) {
    if (await p.isVisible('#result-dialog')) break;
    for (const m of await marksNow()) seenMarks.add(m);
    if (await p.isVisible('#cue')) {
      await p.evaluate(() => scrollTo(0, 0));
      await sleep(150);
      const m = await p.evaluate(() => {
        const r = (n) => n.getBoundingClientRect();
        const cue = document.querySelector('#cue');
        const glow = [...document.querySelectorAll('.cue-glow')];
        const hand = document.querySelector('#hand');
        return {
          kind: cue.dataset.kind,
          label: cue.querySelector('.cue-label').textContent,
          pic: cue.querySelector('.pic')?.childElementCount || 0,
          glow: glow.map((g) => g.dataset.key),
          arrow: glow[0] && getComputedStyle(glow[0], '::after').width,
          fits: cue.scrollWidth <= cue.clientWidth + 1 && r(cue).right <= innerWidth && r(cue).left >= 0 && r(cue).top >= 0 && r(cue).bottom <= innerHeight,
          handBottom: r(hand).bottom,
          h: innerHeight,
          coach: !document.querySelector('#coach').hidden,
          dimmed: hand.classList.contains('your-turn') ? [...hand.querySelectorAll('.card[aria-disabled=true]')].every((c) => getComputedStyle(c).filter !== 'none') : true,
        };
      });
      ok(m.glow.length === 1 && parseFloat(m.arrow) > 0, `the move glows, with an arrow over it: ${JSON.stringify(m)}`);
      ok(m.pic > 0 && words(m.label) <= 6 && !/[.!?]/.test(m.label), `a picture and a few words: ${JSON.stringify(m)}`);
      ok(m.fits && !m.coach, `the cue fits, with the sentence tucked away: ${JSON.stringify(m)}`);
      ok(m.handBottom <= m.h + 1, `the hand stays on screen at 375x667 (ends at ${Math.round(m.handBottom)})`);
      ok(m.dimmed, "cards that can't be played are dimmed");
      labels.push(m.label);
      kinds.add(m.kind);
      shown += words(m.label);
      if (!pts && m.kind === 'bid') {
        pts = true;
        shown += words((await p.locator('#points-key .key-chips b').allTextContents()).join(' ')) + words(await p.textContent('.seat-total'));
      }
      if (shots) await p.evaluate(() => document.activeElement.blur()); // no focus ring in the pictures
      if (shots && i === 0 && checked === 0) await p.screenshot({ path: 'docs/guide/lesson-bid-375x667.png' });
      if (shots && ((i === 0 && m.kind === 'trump') || m.kind === 'lock' && i === 0 || (i === 1 && m.kind === 'callPartner'))) await p.screenshot({ path: `docs/guide/lesson-${m.kind === 'callPartner' ? 'partner' : m.kind}-375x667.png` });
      checked++;
      // "?" shows the sentence, which was read out too; and again for the picture.
      await p.click('#btn-why');
      const why = await p.evaluate(() => {
        const e = document.querySelector('#coach');
        const r = e.getBoundingClientRect();
        return { text: e.textContent.trim(), seen: !e.hidden && r.width >= 200 && e.scrollWidth <= e.clientWidth + 1 && r.right <= innerWidth, expanded: document.querySelector('#btn-why').getAttribute('aria-expanded') };
      });
      ok(why.seen && why.expanded === 'true' && /^[^.!?]+[.!?]$/.test(why.text), `"?" shows one sentence that fits: ${JSON.stringify(why)}`);
      ok((await heard()).includes(why.text.replace(/[.!?]$/, '')), `and it was read out: "${why.text}"`);
      lines.add(why.text);
      await p.click('#btn-why');
      ok((await p.isHidden('#coach')) && (await p.isVisible('#cue')), '"?" again: the picture is back');
      // Take the hinted move from the keyboard.
      await p.evaluate(() => document.activeElement.blur());
      await p.keyboard.press('i');
      await sleep(120);
      await p.keyboard.press('Enter');
    }
    await sleep(120);
  }
  ok(await p.isVisible('#result-dialog'), `lesson ${i + 1} reached its end`);
  ok(checked >= 14, `checked ${checked} moves of lesson ${i + 1} at 375x667`);
}

/** The result card: a picture and a few words, then "Your turn". */
async function checkDone(i, label) {
  await sleep(400);
  ok((await p.evaluate(() => localStorage.getItem('fb-lessons'))) === String(i + 1), `lesson ${i + 1} is remembered`);
  ok((await p.textContent('.result-kicker')).trim() === TITLES[i], 'the card is headed with the lesson, not a match hand');
  ok((await p.locator('.result-standings').count()) === 0, 'a lesson has no match standings');
  ok((await p.locator('.lesson-result .result-tricks i').count()) === 13, 'the tricks, as a picture');
  ok((await p.textContent('.guide-done p[aria-hidden]')).trim() === label && words(label) <= 6, `a few words: ${label}`);
  shown += words(label);
  ok((await p.textContent('#btn-next')).trim() === 'Your turn', 'then it is your turn');
}

/** One question, answered on the table: a wrong tap, then the right one. */
async function question(i, k, wrong, right, why) {
  await sleep(300);
  ok((await p.locator('dialog[open]').count()) === 0 && (await p.isVisible('#cue')), 'the question is on the table');
  const label = (await p.textContent('#cue .cue-label')).trim();
  ok(words(label) <= 6, `asked in a few words: ${label}`);
  shown += words(label) + words(why);
  ok((await p.locator('.cue-glow, .hand .points, .right, .wrong').count()) === 0 && (await p.isHidden('#coach')), 'no hint before you choose');
  ok((await heard()).includes('?'), 'the question is read out');
  await p.evaluate(() => scrollTo(0, 0));
  const m = await p.evaluate(() => ({ hand: document.querySelector('#hand').getBoundingClientRect().bottom, side: document.documentElement.scrollWidth - innerWidth }));
  ok(m.hand <= 667 && m.side <= 0, `the question fits a 375x667 phone: ${JSON.stringify(m)}`);
  if (shots && i === 2) await p.screenshot({ path: 'docs/guide/lesson-question-375x667.png' });
  const tap = async (key) => {
    await p.focus(`[data-key="${key}"]`);
    await p.keyboard.press('Enter'); // from the keyboard, like everything else
    await sleep(500);
    return p.evaluate((key) => {
      const n = document.querySelector(`[data-key="${key}"]`);
      return { right: n.classList.contains('right'), wrong: n.classList.contains('wrong'), mark: n.querySelector('.mark')?.getAttribute('class'), shake: getComputedStyle(n).animationName, label: document.querySelector('#cue .cue-label').textContent };
    }, key);
  };
  const no = await tap(wrong);
  ok(no.wrong && no.mark.includes('mark-cross') && no.shake === 'shake' && no.label === why, `${wrong}: a cross, a shake and why: ${JSON.stringify(no)}`);
  ok((await p.textContent('#btn-quiz-next')).trim() === 'Skip', 'try again, or skip');
  const yes = await tap(right);
  ok(yes.right && yes.mark.includes('mark-tick') && yes.label === why, `${right}: a tick: ${JSON.stringify(yes)}`);
  if (shots && i === 2) {
    await p.evaluate(() => document.activeElement.blur());
    await p.screenshot({ path: 'docs/guide/lesson-answer-375x667.png' });
  }
  await p.click('#btn-quiz-next');
}

await checkStart(0);
await playLesson(0);
const all1 = [...lines].join(' | ');
for (const [what, re] of [
  ['bidding', /so bid /],
  ['the partner call', /secret partner/],
  ['following suit', /must follow suit/],
  ['trumps', /trump/],
]) ok(re.test(all1), `the coach explained ${what}: ${all1.slice(0, 200)}`);
await checkDone(0, 'You bid, then made it');
await p.click('#btn-next');
await question(0, 0, 'pass', 'bid:1S', '13 points: enough to open');
await question(0, 1, 'bid:3S', 'bid:2S', 'Worth 8 tricks, not more');
await checkStart(1);
await playLesson(1);
await checkDone(1, 'Partner found');
await p.click('#btn-next');
await question(1, 0, 'call:2H', 'call:KH', 'Highest ♥ you’re missing');
await checkStart(2);
await playLesson(2);
await checkDone(2, 'That’s the whole game');
ok((await p.locator('#result-body button', { hasText: 'Find a game online' }).count()) === 1, 'Find a game online is offered');
await p.click('#btn-next');
await question(2, 0, 'hand:AC', 'hand:4C', 'North is winning: keep ace');

for (const k of ['bid', 'callPartner', 'follow', 'trump', 'lock', 'unlocked', 'reveal', 'pass']) ok(kinds.has(k), `the ${k} picture came up: ${[...kinds]}`);
for (const m of ['lift', 'total', 'key', 'led', 'crown', 'lock', 'unknown', 'slide', 'flip']) ok(seenMarks.has(m), `the table showed ${m}: ${[...seenMarks]}`);
console.log(`words on screen across the three lessons: ${shown}`);

// Then practice hands, with tips on, counted on this device.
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
  await sleep(200);
  ok(await q.isVisible('#practice-bar'), 'in a lesson');
  await go();
  await sleep(200);
  ok(await q.isHidden('#practice-bar'), `${what} ends the lesson`);
  ok(await q.isVisible('#scores'), `${what} is scored`);
  ok((await q.locator('body.lesson, .cue-glow, #cue:visible').count()) === 0, `${what}: no lesson marks left`);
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
ok((await p.textContent('#practice-label strong')) === 'Calling a partner' && (await p.locator('dialog[open]').count()) === 0, 'the menu resumes at lesson 2, on the table');
ok((await p.locator('#btn-guide').count()) === 1, 'still in the menu');

// With "reduce motion": the same marks, and nothing moves.
const ctx4 = await b.newContext({ viewport: { width: 375, height: 667 }, reducedMotion: 'reduce' });
const r = await ctx4.newPage();
r.on('pageerror', (e) => errors.push(e.message));
await r.goto(base);
await r.click('#btn-guide-start');
await r.waitForSelector('.cue-glow');
const still = () => r.evaluate(() => [...document.querySelectorAll('.cue-glow, .slot > *, .seat, .wrong')].flatMap((n) => [getComputedStyle(n).animationName, getComputedStyle(n, '::after').animationName]).filter((a) => a !== 'none'));
ok((await still()).length === 0, `reduce motion: nothing moves (${await still()})`);
let trick = false;
for (let i = 0; i < 200 && !trick; i++) {
  if (await r.isVisible('#cue')) {
    await r.keyboard.press('i');
    await r.keyboard.press('Enter');
  }
  await sleep(100);
  trick = (await r.locator('.slot.won .mark-crown').count()) > 0;
}
ok(trick && (await still()).length === 0, 'a won trick stays put, crowned');
await ctx4.close();

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log(`GUIDE OK (${lines.size} coach lines)`);
await b.close();
server.close();
process.exit(0);
