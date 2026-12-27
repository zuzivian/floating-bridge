// Browser check: the small things a new player trips over (headless Chromium).
//   node scripts/basics-check.mjs
// - Hint says what it means in words, online too, not only with an outline.
// - The start screen fits a short window.
// - Rules and display fits a phone, and closes with Done, Escape or Menu, and Menu then works at the first tap.
// - Who won each trick is said on screen, also when you win it with the coach on, on a short screen.
// - While you bid with the coach, the points on your cards add up to the number in its tip, and none is
//   covered by the next card.
// - Defending, the partner's label says whose partner it is, and it fits the seat.
// - The contract panel and the end of a hand say what they mean, with no "?" or "contract defeated".
import { createRequire } from 'node:module';
import { startServer } from '../server/local.js';
import { botAction } from '../engine/bots.js';
import { playerView } from '../engine/rules.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const problems = [];
const ok = (cond, what) => cond || problems.push(what);
async function open(width, height, name = '', text = 1) {
  const ctx = await b.newContext({ viewport: { width, height } });
  // Larger text, as a phone's text-size setting gives it.
  if (text !== 1) await ctx.addInitScript((t) => document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = `${t * 100}%`)), text);
  if (name) await ctx.addInitScript((n) => localStorage.setItem('fb-name', n), name);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(e.message));
  return p;
}

async function settings() {
  const p = await open(1280, 599);
  await p.goto(base);
  const hand = await p.evaluate(() => document.querySelector('#hand').getBoundingClientRect().bottom);
  const start = await p.evaluate(() => ({ bottom: document.querySelector('#btn-guide-skip').getBoundingClientRect().bottom, tall: document.documentElement.scrollHeight }));
  ok((await p.isVisible('#guide-offer')) && start.bottom <= 599 && start.tall <= 599, `the start screen fits without scrolling (${JSON.stringify(start)})`);
  await p.click('#btn-guide-skip');
  const rules = async () => {
    await p.click('#btn-menu');
    await p.click('#btn-settings');
    ok(await p.isVisible('#opt-wash'), 'Rules and display opens');
  };
  await rules();
  await p.keyboard.press('Escape');
  ok(await p.isHidden('#settings'), 'Escape closes Rules and display');
  await p.evaluate(() => (document.querySelector('#settings').hidden = true));
  await rules();
  await p.click('#btn-settings-done', { timeout: 1000 }).catch(() => ok(false, 'a Done button'));
  ok(await p.isHidden('#settings'), 'Done closes it');
  await p.evaluate(() => (document.querySelector('#settings').hidden = true));
  await rules();
  await p.click('#btn-menu');
  ok((await p.isHidden('#settings')) && (await p.isHidden('#menu')), 'the first tap on Menu closes it');
  await p.click('#btn-menu');
  ok(await p.isVisible('#menu'), 'and the next opens the menu');
  await p.keyboard.press('Escape');
  await p.setViewportSize({ width: 375, height: 667 });
  await rules();
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(wide <= 0, `Rules and display fits a phone's width (${wide}px over)`);
}

/** Lesson 1, played by the hints, until you have won a trick. */
async function tricks(width, height) {
  const at = `${width}x${height}`;
  const p = await open(width, height);
  await p.goto(base);
  const first = await p.evaluate(() => document.querySelector('#btn-guide-start').getBoundingClientRect().bottom);
  ok(first <= height, `${at}: the start screen shows Learn without scrolling (${Math.round(first)})`);
  await p.click('#btn-guide-start');
  await p.waitForSelector('#bid-grid .cue-glow');
  const pts = await p.evaluate(() => {
    const cards = [...document.querySelectorAll('#hand .card')];
    const seen = cards.map((c, i) => [c.querySelector('.points'), cards[i + 1]]).filter(([n]) => n);
    return { sum: seen.reduce((t, [n]) => t + Number(n.textContent), 0), covered: seen.filter(([n, next]) => next && n.getBoundingClientRect().right > next.getBoundingClientRect().left + 0.5).length, tip: document.querySelector('#coach').textContent, total: document.querySelector('.seat-total').textContent };
  });
  ok(pts.sum === 15 && pts.total === '15 pts' && pts.tip.includes('You have 15 points') && pts.covered === 0, `${at}: the points on the cards: ${JSON.stringify(pts)}`);
  // Everything said while each finished trick is showing.
  await p.evaluate(() => {
    window.__said = [];
    setInterval(() => {
      const won = document.querySelector('.slot.won');
      const s = document.querySelector('#status');
      if (won) window.__said.push(`${won.dataset.pos}:${s.checkVisibility() ? s.textContent.trim() : '(nothing)'}`);
    }, 50);
  });
  let panel = '';
  for (let i = 0; i < 300; i++) {
    if ((await p.evaluate(() => window.__said)).some((x) => x.startsWith('0:'))) break;
    if (await p.isVisible('#cue')) {
      await p.keyboard.press('i');
      await p.keyboard.press('Enter');
    }
    if (await p.locator('.meter').count()) panel ||= await p.evaluate(() => [...document.querySelectorAll('.chip-note, .meter-label, .meter-count')].map((n) => n.textContent).join(' | '));
    await p.waitForTimeout(100);
  }
  await p.waitForTimeout(400);
  const said = [...new Set(await p.evaluate(() => window.__said))];
  ok(said.includes('0:You won the trick.'), `${at}: says when you win a trick: ${said.join(' / ')}`);
  ok(said.some((x) => /^[123]:(West|North|East) won the trick\.$/.test(x)), `${at}: says when someone else does: ${said.join(' / ')}`);
  ok(/holder is secret/.test(panel) && /You \+ partner/.test(panel) && /0\+ · need 8/.test(panel) && !panel.includes('?'), `${at}: the panel in words: ${panel}`);
}

/** Lesson 3's bidding: every point in your hand is numbered, in plain sight, at every text size. */
async function numbered(width, height, text) {
  const at = `${width}x${height} text ${text * 100}%`;
  const p = await open(width, height, '', text);
  await p.addInitScript(() => localStorage.setItem('fb-lessons', '2'));
  await p.goto(base);
  await p.evaluate(() => document.querySelector('#btn-guide').click());
  await p.waitForSelector('#bid-grid');
  const got = await p.evaluate(() => {
    document.querySelector('#hand').scrollIntoView({ block: 'end' });
    return [...document.querySelectorAll('#hand .card .points')].map((n) => {
      const r = n.getBoundingClientRect();
      const seen = [r.left + 2, r.right - 2].every((x) => n.contains(document.elementFromPoint(x, (r.top + r.bottom) / 2)));
      return `${n.closest('.card').dataset.key.slice(5)}${n.textContent}${seen ? '' : ' covered'}`;
    }).join(', ');
  });
  ok(got === 'JS+1, QH+2, AD+4, KD+3, JD+1, 5D+1', `${at}: the points in lesson 3: ${got}`);
  ok(await p.isVisible('#points-key'), `${at}: and what they mean`);
  // While West calls a partner, nothing sets you that task: the heading is the lesson's, and no cue asks.
  await p.evaluate(() => {
    window.__labels = new Set();
    setInterval(() => window.__labels.add([...document.querySelectorAll('#practice-label strong, #cue:not([hidden]) .cue-label')].map((n) => n.textContent).join(': ')), 30);
  });
  for (let i = 0; i < 100 && !(await p.evaluate(() => !!document.querySelector('.slot .card'))); i++) {
    if (await p.isVisible('#bid-grid')) await p.keyboard.press('p');
    await p.waitForTimeout(80);
  }
  const labels = await p.evaluate(() => [...window.__labels].join(' / '));
  ok(labels.includes('Trick play') && !/partner/i.test(labels), `${at}: headings in lesson 3: ${labels}`);
}

/** Lesson 3, where you defend, until the other side's partner shows. */
async function defending(width, height) {
  const p = await open(width, height);
  await p.addInitScript(() => localStorage.setItem('fb-lessons', '2'));
  await p.goto(base);
  await p.evaluate(() => document.querySelector('#btn-guide').click());
  let before = '';
  for (let i = 0; i < 400 && !(await p.locator('.role-partner').count()); i++) {
    if (!before && (await p.locator('.role-unknown').count())) before = await p.evaluate(() => [...document.querySelectorAll('.role-unknown')].map((n) => `${n.closest('.seat').querySelector('.who').textContent}: ${n.textContent}`).sort().join(', '));
    if (await p.isVisible('#cue')) {
      await p.keyboard.press('i');
      await p.keyboard.press('Enter');
    }
    await p.waitForTimeout(100);
  }
  ok(before === 'East: Side unknown, North: Side unknown', `${width}x${height}: before that, plainly unknown: ${before}`);
  const m = await p.evaluate(() =>
    [...document.querySelectorAll('.seat')].flatMap((seat) => [...seat.querySelectorAll('.role')].map((n) => {
      const [a, b] = [n, seat].map((x) => x.getBoundingClientRect());
      return `${seat.querySelector('.who').textContent}: ${n.textContent}${a.left >= b.left && a.right <= b.right ? '' : ' (does not fit)'}`;
    })).sort().join(', '),
  );
  const colour = await p.evaluate(() => Object.fromEntries(['declarer', 'partner', 'side'].map((k) => [k, getComputedStyle(document.querySelector(`.role-${k}`)).backgroundColor])));
  ok(colour.partner === colour.declarer && colour.side !== colour.declarer, `${width}x${height}: colour goes by side: ${JSON.stringify(colour)}`);
  ok(m === "East: West's partner, North: Your side, West: Declarer", `${width}x${height}: the sides, once known: ${m}`);
}

async function online() {
  const p = await open(390, 844, 'Ana');
  await p.goto(base);
  await p.click('#btn-menu');
  await p.click('#btn-online');
  await p.click('#btn-create');
  await p.waitForSelector('[data-key="deal"]');
  const { room } = rooms.get((await p.textContent('#room-code')).trim());
  const w = await open(390, 844, 'Bo');
  await w.addInitScript((c) => localStorage.setItem(`fb-watching-${c}`, '1'), room.data.code);
  await w.goto(`${base}?room=${room.data.code}`);
  room.data.dealer = (room.data.seats.findIndex((s) => s) + 2) % 4; // Ana bids first
  await p.click('[data-key="deal"]');
  await p.waitForSelector('#bid-grid');
  await p.click('#btn-hint');
  ok((await p.isVisible('#coach')) && /^Hint: (bid|pass|your hand)/.test(await p.textContent('#coach')), `online, Hint is in words: "${await p.textContent('#coach')}"`);
  while (room.data.game.phase !== 'done') {
    const g = room.data.game;
    room.apply(botAction(playerView(g, g.turn)), Date.now());
  }
  const r = room.data.game.result;
  room.broadcast(Date.now());
  for (const x of [p, w]) await x.waitForSelector('#result-dialog[open]');
  const title = await w.textContent('#result-title');
  ok(title.endsWith(r.made ? 'made their bid' : 'missed their bid'), `a watcher is told the result plainly: "${title}"`);
  const sub = await p.textContent('#result-sub');
  ok(sub.includes(r.made ? `made it: took ${r.declarerTricks} tricks (needed ${r.needed})` : `but took only ${r.declarerTricks} of the ${r.needed} tricks needed`), `and a player: "${sub}"`);
}

await Promise.all([settings(), tricks(1280, 599), tricks(375, 667), numbered(1280, 599, 1), numbered(390, 844, 1.5), numbered(375, 667, 1.25), defending(1280, 599), defending(375, 667), online()].map((x) => x.catch((e) => problems.push(e.message.split('\n')[0]))));
for (const x of problems) console.error('FAIL:', x);
if (!problems.length) console.log('BASICS OK');
await b.close();
server.close();
process.exit(problems.length ? 1 : 0);
