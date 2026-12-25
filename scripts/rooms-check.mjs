// Browser check: moving between rooms, slow connections, and whose rules a table uses (headless Chromium).
//   node scripts/rooms-check.mjs
// - Coming back online while a connection is still opening leaves one socket, not two; Leave closes it.
// - From one room straight to another: the old room lets go at once and can't draw on the new one.
// - "Next hand" doesn't put the tapper's own rules on the table; changing them in the room does, and
//   everyone's form shows the table's rules. Leaving brings your own back.
// - Two people tapping "Next hand" together see no error.
// - Someone still reading the result card keeps it when another player deals, until they close it or it's
//   their turn; a watcher can close theirs too.
// - On a slow connection, impatient taps send one move, and the page says it's sending.
// - A move that gets no answer at all makes the page check the connection and reconnect.
import { createRequire } from 'node:module';
import { startServer } from '../server/local.js';
import { botAction } from '../engine/bots.js';
import { playerView } from '../engine/rules.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const errors = [];
const only = process.argv[2]; // run one part by name
const fail = (what) => {
  console.error('FAIL:', what, errors.join('; '));
  process.exitCode = 1;
  throw new Error(what);
};
const ok = (cond, what) => cond || fail(what);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 10000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) fail(`timed out: ${what}`);
    await sleep(40);
  }
}
const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();

async function person(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await ctx.addInitScript((n) => localStorage.setItem('fb-name', n), name);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  p.sockets = [];
  p.on('websocket', (ws) => p.sockets.push(ws));
  return p;
}
async function create(p) {
  await p.goto(base);
  await p.click('#btn-menu');
  await p.click('#btn-online');
  await p.click('#btn-create');
  await p.waitForSelector('[data-key="deal"]');
  const code = (await p.textContent('#room-code')).trim();
  const { room } = rooms.get(code);
  // No washes: a weak hand (dealt at random, one deal in ten or so) would redeal in the middle of a check.
  const deal = room.startHand.bind(room);
  room.startHand = (config, now) => deal({ ...config, washRule: 'off' }, now);
  return { code, room };
}
const join = async (p, code) => {
  await p.goto(`${base}?room=${code}`);
  await p.waitForSelector('[data-key="deal"]');
};
const seatOf = (room, n) => room.data.seats.findIndex((s) => s?.name === n);
/** Let the bots finish the hand for everyone, and tell the browsers. */
function finish(room) {
  while (room.data.game.phase !== 'done') {
    const g = room.data.game;
    room.apply(botAction(playerView(g, g.turn)), Date.now());
  }
  room.broadcast(Date.now());
}
const openSockets = (p) => p.sockets.filter((w) => !w.isClosed()).length;

const parts = {
  async sockets() {
    const [a, x] = await Promise.all([person('Ana'), person('Bo')]);
    const { code, room } = await create(a);
    await join(x, code);
    // Two reconnects started close together, as "online" and coming back to the page do.
    await a.evaluate(() => {
      const Real = WebSocket;
      window.WebSocket = function (u) {
        const ws = new Real(u);
        if (!window.__poked) {
          window.__poked = true; // while the first is still connecting, the browser says it's back online
          setTimeout(() => dispatchEvent(new Event('online')), 0);
        }
        return ws;
      };
      Object.assign(window.WebSocket, { OPEN: 1, CONNECTING: 0, CLOSING: 2, CLOSED: 3 });
      dispatchEvent(new Event('offline'));
    });
    for (const [id, c] of [...room.conns]) if (c.name === 'Ana') (room.disconnect(id, Date.now()), c.send = () => {});
    await a.evaluate(() => document.querySelector('#conn-banner-retry').click());
    await sleep(800);
    ok([...room.conns.values()].filter((c) => c.name === 'Ana').length === 1, `Ana has one live connection, not ${[...room.conns.values()].filter((c) => c.name === 'Ana').length}`);
    await a.click('#btn-leave');
    await until('after Leave, Ana is gone from the room', () => ![...room.conns.values()].some((c) => c.name === 'Ana') && seatOf(room, 'Ana') === -1, 3000);
    ok(await a.isHidden('#online-bar'), 'and back at the local table');
  },

  async switching() {
    const [a, x] = await Promise.all([person('Ana'), person('Bo')]);
    const first = await create(a);
    const second = await create(x);
    await a.evaluate((c) => {
      document.querySelector('#btn-online').click(); // the dialog, however it was reached
      document.querySelector('#online-code').value = c;
      document.querySelector('#btn-join').click();
    }, second.code);
    await until('Ana sits in the second room', () => seatOf(second.room, 'Ana') >= 0);
    await until('and has left the first', () => first.room.conns.size === 0 && seatOf(first.room, 'Ana') === -1, 3000);
    ok(openSockets(a) === 1, 'one socket open');
    await a.click('#btn-menu');
    ok(await a.isHidden('#btn-quickmatch'), 'no Quick match while you are at a table');
  },

  async rules() {
    const [a, x] = await Promise.all([person('Ana'), person('Bo')]);
    await a.goto(base);
    const set = (p, sel, v) => p.selectOption(sel, v, { force: true });
    await a.evaluate(() => (document.querySelector('#settings').hidden = false));
    await set(a, '#opt-scoring', 'points');
    await set(a, '#opt-match', '8');
    await a.click('#btn-settings-done');
    await a.click('#btn-menu');
    await a.click('#btn-online');
    await a.click('#btn-create');
    await a.waitForSelector('[data-key="deal"]');
    const code = (await a.textContent('#room-code')).trim();
    const { room } = rooms.get(code);
    await join(x, code);
    await a.click('[data-key="deal"]');
    await until('hand 1', () => room.data.handNo === 1);
    ok(room.data.config.scoring === 'points' && room.data.match.length === 8, "the room starts with its maker's rules");
    await until("Bo's form shows the table's rules", async () => (await x.inputValue('#opt-scoring')) === 'points' && (await x.inputValue('#opt-match')) === '8');
    finish(room);
    await x.waitForSelector('#result-dialog[open]');
    await x.click('#btn-next'); // Bo never touched the rules
    await until('hand 2', () => room.data.handNo === 2);
    ok(room.data.config.scoring === 'points', `Bo's "Next hand" kept the table's scoring (${room.data.config.scoring})`);
    ok(room.data.match.length === 8, 'and its match length');
    // Bo changes a rule on purpose: that does go in.
    finish(room);
    await x.waitForSelector('#result-dialog[open]');
    await x.evaluate(() => {
      document.querySelector('#settings').hidden = false;
      document.querySelector('#result-dialog').close();
    });
    await set(x, '#opt-ntlead', 'left');
    await x.click('[data-key="deal"]');
    await until('hand 3', () => room.data.handNo === 3);
    ok(room.data.config.noTrumpLeader === 'left' && room.data.config.scoring === 'points', 'a rule changed in the room applies, the rest stay');
    await until("Ana's form follows", async () => (await a.inputValue('#opt-ntlead')) === 'left');
    await x.click('#btn-leave');
    ok((await x.inputValue('#opt-scoring')) === 'hands' && (await x.inputValue('#opt-ntlead')) === 'declarer', "leaving brings Bo's own rules back");
  },

  async together() {
    const [a, x] = await Promise.all([person('Ana'), person('Bo')]);
    const { code, room } = await create(a);
    await join(x, code);
    await a.click('[data-key="deal"]');
    await until('hand 1', () => room.data.handNo === 1);
    finish(room);
    await Promise.all([a, x].map((p) => p.waitForSelector('#result-dialog[open]')));
    // Both taps reach the server before either browser hears back.
    const real = room.message.bind(room);
    const held = [];
    room.message = (...m) => {
      if (JSON.parse(m[1]).t !== 'start') return real(...m);
      held.push(m);
      if (held.length === 2) held.forEach((h) => real(...h));
    };
    await Promise.all([a, x].map((p) => p.click('#btn-next')));
    await until('one hand dealt', () => room.data.handNo === 2);
    await sleep(200);
    for (const p of [a, x]) ok((await p.locator('#status .message').count()) === 0, `no error shown for tapping together: "${await p.textContent('#status')}"`);
  },

  async reading() {
    const [a, x, w] = await Promise.all([person('Ana'), person('Bo'), person('Cy')]);
    const { code, room } = await create(a);
    await join(x, code);
    await w.addInitScript((c) => localStorage.setItem(`fb-watching-${c}`, '1'), code);
    await w.goto(`${base}?room=${code}`);
    await a.click('[data-key="deal"]');
    await until('hand 1', () => room.data.handNo === 1);
    const card = '#result-dialog[open]';
    const endHand = async () => {
      finish(room);
      await Promise.all([a, x, w].map((p) => p.waitForSelector(card)));
      room.data.dealer = (seatOf(room, 'Ana') + 2) % 4; // Ana bids first next, then a bot, then Bo
    };
    await endHand();
    await a.click('#btn-next');
    await a.waitForSelector('#bid-grid');
    ok((await a.locator(card).count()) === 0, "the dealer's own card is closed");
    await x.waitForFunction(() => document.querySelector('.seat.active')); // Bo's page has the new hand
    ok((await x.locator(card).count()) === 1, 'Bo is still reading: the card stays');
    await until('and its button goes back to the table', async () => (await x.textContent('#btn-next')).trim() === 'Back to the table', 3000);
    ok((await w.locator(card).count()) === 1, "the watcher's stays too");
    await w.click('#btn-next');
    ok((await w.locator(card).count()) === 0, 'and the watcher can close it');
    await a.click('[data-key="bid:1C"]');
    await until("it closes when it's Bo's turn", async () => (await x.locator(card).count()) === 0 && x.isVisible('#bid-grid'));
    ok(room.data.game.turn === seatOf(room, 'Bo'), "and not before Bo's turn");
    // Closing it early deals nothing and shows no error.
    await endHand();
    await a.click('#btn-next');
    await until('hand 3', () => room.data.handNo === 3);
    await x.waitForFunction(() => document.querySelector('#btn-next').textContent === 'Back to the table');
    await x.click('#btn-next');
    await sleep(300);
    ok((await x.locator(card).count()) === 0 && room.data.handNo === 3, 'closed, still hand 3');
    ok((await x.locator('#status .message').count()) === 0, 'no error');
  },

  async slow() {
    const a = await person('Ana');
    const { room } = await create(a);
    const me = seatOf(room, 'Ana');
    room.data.dealer = (me + 2) % 4; // the next deal has Ana bid first
    const real = room.message.bind(room);
    const sent = [];
    const held = [];
    let holding = true;
    const dead = new Set(); // connections the server no longer hears
    room.message = (...m) => {
      const msg = JSON.parse(m[1]);
      if (msg.t === 'action') sent.push(msg.action);
      if (dead.has(m[0])) return; // nothing gets through
      if (msg.t === 'action' && holding) held.push(m); // on its way, slowly: until the page has said so
      else real(...m);
    };
    await a.click('[data-key="deal"]');
    await a.waitForSelector('#bid-grid');
    const taps = () => a.evaluate(() => {
      for (const k of ['bid:1S', 'bid:2S', 'pass']) document.querySelector(`[data-key="${k}"]`)?.click();
    });
    await taps();
    await sleep(300);
    ok(sent.length === 1 && sent[0].bid === '1S', `three quick taps send one move, the first: ${JSON.stringify(sent)}`);
    await until('the page says it is sending', async () => (await a.textContent('#status')).includes('sending your move'), 3500);
    holding = false;
    for (const m of held) real(...m);
    await until('the bid arrives', () => room.data.game.highBid !== null, 3000);
    await until('and the notice goes', async () => !(await a.textContent('#status')).includes('sending'), 3000);

    // Now the link is dead without either end knowing: the tap finds that out, and the seat is kept.
    room.data.game = null;
    room.data.dealer = (me + 2) % 4;
    room.startHand(null, Date.now());
    room.broadcast(Date.now());
    await a.waitForSelector('#bid-grid');
    const old = a.sockets.length;
    for (const id of room.conns.keys()) dead.add(id);
    await taps();
    await until('a new connection', () => a.sockets.length > old, 15000);
    await until('the seat and the turn are still theirs', () => seatOf(room, 'Ana') === me && a.isVisible('#bid-grid'), 5000);
    await a.waitForFunction(() => !document.body.classList.contains('conn-lost'));
    await taps();
    await until('and they can bid', () => room.data.game.highBid === '1S', 4000);
  },
};

const results = await Promise.allSettled(Object.entries(parts).filter(([n]) => !only || n === only).map(async ([n, f]) => (await f(), console.log(`${n} ok`))));
for (const r of results) if (r.status === 'rejected') (process.exitCode = 1, console.error(r.reason.message.split('\n')[0]));
if (errors.length) (process.exitCode = 1, console.error(`page errors: ${errors.join('; ')}`));
if (!process.exitCode) console.log('ROOMS OK');
await b.close();
server.close();
process.exit();
