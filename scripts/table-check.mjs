// Browser check: four people, four browsers, one whole online match (headless Chromium).
//   node scripts/table-check.mjs
// The things real tables do, in one match:
// - four people join at the same moment, so two reach for the same seat;
// - someone refreshes mid-hand; someone has the game open in two tabs and plays from both;
// - a phone is locked for a minute; a watcher joins late; someone leaves for good, mid-hand;
// - the match ends with one person gone, and the rest play again.
// Throughout, every message each browser receives is checked: no cards but your own and those already
// played, no partner's name before it's public, and the same results for everyone.
import { createRequire } from 'node:module';
import { startServer } from '../server/local.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const errors = [];
const fail = (what) => {
  console.error('FAIL:', what, errors.length ? `page errors: ${errors.join('; ')}` : '');
  process.exit(1);
};
const ok = (cond, what) => cond || fail(what);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) fail(`timed out: ${what}`);
    await sleep(50);
  }
}

let skew = 0; // the server's clock runs ahead by this much, so a minute away needn't take one
const { server, rooms, port } = await startServer({ port: 0, vapid: null, now: () => Date.now() + skew });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();

// ---------- what each browser is told ----------

const dealt = new Map(); // `${handNo}` -> every hand dealt under it (redeals included): [[cards of seat 0], …]
let messages = 0;
/** Every card named in a message, wherever it is. Bids look like cards ("2C"), so those fields are skipped. */
function cardsIn(x, out = new Set(), key = '') {
  if (typeof x === 'string') {
    if (!/^(bid|highBid)$/.test(key) && /^[2-9TJQKA][CDHS]$/.test(x)) out.add(x);
  } else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) cardsIn(v, out, Array.isArray(x) ? key : k);
  return out;
}
function audit(who, m) {
  if (m.t !== 'state' || !m.view) return;
  messages++;
  const v = m.view;
  ok(!('hands' in v) && !('seed' in v), `${who} was sent every hand, or the seed`);
  const open = new Set([v.partnerCard, ...v.events.filter((e) => e.type === 'play').map((e) => e.card)]);
  const deals = dealt.get(m.handNo) || [];
  const mine = new Set(m.you === null ? [] : deals.flatMap((hands) => hands[m.you]));
  for (const c of cardsIn(m)) ok(open.has(c) || mine.has(c), `${who} (seat ${m.you}) was sent the ${c}, which isn't theirs and hasn't been played (hand ${m.handNo})`);
  if (m.you === null) ok(v.hand.length === 0, `${who} is watching but was sent a hand`);
  const shown = v.phase === 'done' || v.events.some((e) => e.type === 'partnerRevealed');
  ok(v.partner === null || shown || v.partner === m.you, `${who} was told who the partner is before it showed`);
}

/** Plays for whoever is at this page, by tapping what the page offers: quick, legal, not clever. */
function autopilot() {
  setInterval(() => {
    if (!window.__auto || document.querySelector('dialog[open]')) return;
    const tap = (sel) => {
      const n = document.querySelector(sel);
      n?.click();
      return !!n;
    };
    const bids = document.querySelector('#bid-grid .bid-btn:not([aria-disabled])');
    if (bids) return document.querySelector('.seat-bid .bid') ? tap('[data-key="pass"]') : bids.click();
    tap('.partner-cards button.card:not([aria-disabled="true"])') || tap('#hand.your-turn button.card:not([aria-disabled="true"])');
  }, 60);
}

async function browser(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await ctx.addInitScript(autopilot);
  await ctx.addInitScript((n) => localStorage.getItem('fb-name') || localStorage.setItem('fb-name', n), name);
  const me = { name, ctx, last: null };
  me.tab = async () => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    p.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const m = JSON.parse(payload);
      audit(name, m);
      if (m.t === 'state') me.last = p.__last = m;
    }));
    return p;
  };
  me.p = await me.tab();
  return me;
}
const auto = (pages, on = true) => Promise.all(pages.map((p) => p.evaluate((v) => (window.__auto = v), on)));

// ---------- the match ----------

const [ana, bo, cy, di] = await Promise.all(['Ana', 'Bo', 'Cy', 'Di'].map(browser));
await ana.p.goto(base);
await ana.p.click('#btn-menu');
await ana.p.click('#btn-online');
await ana.p.click('#btn-create');
const code = await until('the room opens', async () => (await ana.p.textContent('#room-code')).trim());
const link = `${base}?room=${code}`;
await until('Ana sits', () => ana.last?.you != null);
const room = rooms.get(code).room;
const seatOf = (n) => room.data.seats.findIndex((s) => s?.name === n);
const start = room.startHand.bind(room);
const note = () => {
  const n = room.data.handNo;
  const hands = room.data.game.hands;
  if (hands.every((h) => h.length === 13)) dealt.set(n, [...(dealt.get(n) || []), hands]);
};
room.startHand = (...a) => (start(...a), note());
const apply = room.apply.bind(room);
room.apply = (...a) => (apply(...a), note());

const everyone = [ana, bo, cy, di];
const done = () => room.data.game?.phase === 'done';
const played = () => room.data.game?.events.filter((e) => e.type === 'play').length ?? 0;
/** After a hand: everyone was told the same result and the same standings. */
async function agree(people, what) {
  await until(`${what}: everyone hears the hand is over`, () => people.every((x) => x.last?.view?.phase === 'done' && x.last.handNo === room.data.handNo), 60000);
  const told = people.map((x) => JSON.stringify([x.last.view.result, x.last.tally, x.last.match]));
  ok(new Set(told).size === 1, `${what}: the browsers disagree: ${told.join(' / ')}`);
  await Promise.all(people.map((x) => x.p.waitForSelector('#result-dialog[open]', { timeout: 5000 }).catch(() => fail(`${what}: no result card for ${x.name}`))));
  const cards = await Promise.all(people.map((x) => x.p.$$eval('.result-standings strong', (n) => n.map((e) => e.textContent).join())));
  ok(new Set(cards).size === 1, `${what}: result cards show different totals: ${cards.join(' / ')}`);
}

// Three friends open the link at the same moment: hold their requests until all three have asked for a
// seat, so all three ask for the same one.
const handle = room.message.bind(room);
const asks = [];
room.message = (...a) => {
  if (!asks.done && JSON.parse(a[1]).t === 'sit') {
    asks.push(a);
    if (asks.length < 3) return;
    asks.done = true;
    for (const x of asks) handle(...x);
  } else handle(...a);
};
await Promise.all([bo, cy, di].map((x) => x.p.goto(link)));
await until('all four sit', () => everyone.every((x) => x.last?.you != null));
ok(new Set(everyone.map((x) => x.last.you)).size === 4, 'four people, four seats');
console.log('seated:', room.data.seats.map((s) => s.name).join(', '));

// Hand 1: Bo refreshes twice mid-hand.
await ana.p.click('[data-key="deal"]');
await auto(everyone.map((x) => x.p));
for (const at of [6, 25]) {
  await until(`${at} cards down`, () => played() >= at, 60000);
  const seat = seatOf('Bo');
  await bo.p.reload();
  await until('Bo is back in the same seat with the same cards', () => bo.last.you === seat && JSON.stringify(bo.last.view.hand) === JSON.stringify(room.data.game.hands[seat]));
  await auto([bo.p]);
}
await agree(everyone, 'hand 1');
console.log('hand 1: refresh ok');

// Hand 2: Ana has two tabs and plays from both; Cy's phone is locked for over a minute.
const ana2 = await ana.tab();
await ana2.goto(link);
await until('Ana, second tab, same seat', () => ana2.__last?.you === seatOf('Ana'));
await bo.p.click('#btn-next');
await until('hand 2 is on', () => room.data.handNo === 2);
await auto([ana2]);
await until('8 cards down', () => played() >= 8, 60000);
// The same update, by its number: the two tabs get each one a moment apart.
let pair;
await until("both of Ana's tabs have the same update", () => (pair = [ana.p.__last, ana2.__last])[0].seq === pair[1].seq);
ok(JSON.stringify(pair[0].view) === JSON.stringify(pair[1].view), "Ana's tabs were sent the same table");
// And both pages show it: a tab stuck on an old hand never matches, since the hand only gets smaller.
const onScreen = (p) => p.$$eval('#hand .card', (n) => n.map((c) => c.dataset.key.slice(5)).join());
for (const [which, p] of [['first', ana.p], ['second', ana2]]) await until(`Ana's ${which} tab shows the hand as it is now`, async () => (await onScreen(p)) === room.data.game.hands[seatOf('Ana')].join(), 5000);
await auto([cy.p], false); // locked: no taps; its socket dies, as a frozen phone's does
const cyId = [...room.conns.entries()].find(([, c]) => c.name === 'Cy')[0];
await until("it's Cy's turn, or the hand is over", () => done() || room.data.game.turn === seatOf('Cy'), 30000);
room.disconnect(cyId, Date.now() + skew);
await sleep(300);
skew += 70_000;
const before = played();
await sleep(500);
ok(played() === before, 'Cy is 70 seconds away: nobody plays for them yet');
await cy.p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // unlocked
await until('Cy is back in their seat', () => room.isConnected(room.data.seats[seatOf('Cy')].token), 10000);
await auto([cy.p]);
await agree(everyone, 'hand 2');
await ana2.close();
await sleep(200);
ok(room.isConnected(room.data.seats[seatOf('Ana')].token), 'closing one tab keeps the seat');
console.log('hand 2: two tabs, locked phone ok');

// Hand 3: Eve joins late and watches; Di leaves for good mid-hand. Nobody is kept waiting for Di.
await cy.p.click('#btn-next');
await until('hand 3 is on', () => room.data.handNo === 3);
const eve = await browser('Eve');
await eve.p.goto(link);
await until('Eve watches', () => eve.last?.view && eve.last.you === null);
await until('4 cards down', () => played() >= 4, 60000);
await auto([di.p], false);
await until("Di's turn", () => done() || room.data.game.turn === seatOf('Di'), 30000);
const at = played();
await di.p.click('#btn-leave');
await until('the table plays on within 5 seconds of Di leaving', () => played() > at, 5000);
await agree([ana, bo, cy], 'hand 3');
console.log('hand 3: watcher, leaver ok');

// Hand 4 ends the match. Bo has gone when the vote comes: the two still here play again.
await until("Eve, who was watching, gets Di's seat", () => eve.last.you !== null, 5000);
const di2 = await di.ctx.newPage(); // Di opens the link again: the table is full, so Di watches
await di2.goto(link);
await until('Di is told the table is full', async () => (await di2.textContent('#spectator-note')).includes('All four seats are taken'), 5000);
await di2.close();
await ana.p.click('#btn-next');
await until('hand 4 is on', () => room.data.handNo === 4);
await auto([eve.p]);
await agree([ana, bo, cy, eve], 'hand 4');
ok(room.data.match.hands === 4 && ana.last.match.over, 'four hands make the match');
await bo.ctx.close();
await sleep(300);
for (const x of [ana, cy, eve]) await x.p.click('#btn-next');
await until('the rematch starts without Bo', () => room.data.handNo === 5, 5000);
ok(room.data.match.hands === 0, 'as a new match');
// Bo's seat is held for 90 seconds, then the bot plays it and the hand goes on.
await until("it's Bo's turn", () => room.data.game.turn === seatOf('Bo'), 30000);
const waiting = room.data.game.events.length;
skew += 90_000;
await ana.p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // any message re-arms the local server's timer
await until("the bot plays Bo's seat", () => room.data.game.events.length > waiting, 5000);
console.log('rematch with someone gone ok');

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log(`TABLE OK (${messages} messages checked)`);
await b.close();
server.close();
process.exit(0);
