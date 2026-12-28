// Browser check for playing with friends: four separate browsers, from opening the site to the first
// deal, counting taps (headless Chromium).
//   node scripts/friends-check.mjs            (--shots also saves docs/start/*.png; name a part to run one)
// - Taps: host 2 (Play with friends, Share), a returning friend 0, a new friend 1 (Join, after typing a
//   name); then the countdown deals by itself, once, and still does if the host's phone is asleep.
// - Someone leaving stops the countdown; Wait holds it; a fifth person watches; three people can start
//   with bots and never do by themselves; a reload keeps the seat; a wrong code; offline; going back to
//   the last room; a bot hand in progress is offered again.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { botAction } from '../engine/bots.js';
import { playerView } from '../engine/rules.js';
// FB_SERVER points at another build's server/local.js, to try this page on an older room server.
const { startServer } = await import(process.env.FB_SERVER || '../server/local.js');

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const shots = process.argv.includes('--shots');
const only = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (shots) mkdirSync('docs/start', { recursive: true });
const errors = [];
const fail = (what) => {
  console.error('FAIL:', what, errors.join('; '));
  process.exit(1);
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

/** A server per part, so the room-creation limit of one doesn't stop another. */
async function site() {
  const { rooms, port } = await startServer({ port: 0, vapid: null });
  const origin = `http://localhost:${port}`;
  return { rooms, origin, base: `${origin}/web/` };
}
const b = await chromium.launch();
const PHONE = { ...devices['iPhone SE'], viewport: { width: 375, height: 667 }, defaultBrowserType: undefined };

/** One person's own browser; `name` stored means they've played before. Every real tap is counted. */
async function person(name = null, opts = PHONE) {
  const ctx = await b.newContext({ ...opts, deviceScaleFactor: shots ? 2 : 1 });
  await ctx.addInitScript((n) => {
    if (n && !localStorage.getItem('fb-name')) localStorage.setItem('fb-name', n);
    window.__shared = [];
    if (matchMedia('(pointer: coarse)').matches) navigator.share = async (d) => void window.__shared.push(d);
    addEventListener('click', (e) => e.isTrusted && e.detail > 0 && sessionStorage.setItem('taps', Number(sessionStorage.getItem('taps') || 0) + 1), true);
  }, name);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  return p;
}
const taps = (p) => p.evaluate(() => Number(sessionStorage.getItem('taps') || 0));
const counting = (p) => p.evaluate(() => document.querySelector('[data-countdown]')?.textContent ?? null);
const seated = (room) => room.data.seats.filter(Boolean).map((s) => s.name);
const seatOf = (room, n) => room.data.seats.findIndex((s) => s?.name === n);

/** The host taps Play with friends; returns their page, the room and its code. */
async function host({ base, rooms }, name = 'Ana', opts) {
  const a = await person(name, opts);
  await a.goto(base);
  await a.click('#start-friends');
  await a.waitForSelector('[data-key="share"]');
  await until('the host is seated', async () => (await a.textContent('.seat-south')).includes('You'));
  const code = (await a.textContent('#room-code')).trim();
  const { room } = rooms.get(code);
  const starts = [];
  const real = room.message.bind(room);
  room.message = (id, raw, now) => {
    if (JSON.parse(raw).t === 'start') starts.push(room.conns.get(id)?.token);
    return real(id, raw, now);
  };
  return { a, code, room, starts };
}
/** A friend opens the link (and, the first time, types a name and taps Join). */
async function friend({ base }, code, name, { returning = true } = {}) {
  const p = await person(returning ? name : null);
  await p.goto(`${base}?room=${code}`);
  if (!returning) {
    await p.fill('#start-name', name);
    await p.click('#start-go');
  }
  return p;
}
async function four(s) {
  const h = await host(s);
  const bo = await friend(s, h.code, 'Bo');
  await until('Bo sits', () => seated(h.room).length === 2);
  const cy = await friend(s, h.code, 'Cy');
  await until('Cy sits', () => seated(h.room).length === 3);
  const di = await friend(s, h.code, 'Di');
  await until('four sit', () => seated(h.room).length === 4);
  const pages = [h.a, bo, cy, di];
  await Promise.all(pages.map((p) => p.waitForSelector('[data-countdown]')));
  return { ...h, pages, bo, cy, di };
}
const dealt = (pages) => until('cards on every screen', async () => (await Promise.all(pages.map((p) => p.locator('#hand .card').count()))).every((n) => n === 13));

const parts = {
  async taps(s) {
    const { base, origin } = s;
    const h = await host(s, 'Ana');
    if (shots) await h.a.screenshot({ path: 'docs/start/waiting-375.png' });
    await h.a.click('[data-key="share"]');
    const shared = await h.a.evaluate(() => window.__shared);
    ok(shared[0]?.url === `${origin}/web/?room=${h.code}` && shared[0].text === `Floating Bridge, room ${h.code}`, `shared: ${JSON.stringify(shared)}`);
    ok((await taps(h.a)) === 2, `host: ${await taps(h.a)} taps to make the room and share it`);
    const bo = await friend(s, h.code, 'Bo');
    await until('Bo sits', () => seated(h.room).length === 2);
    const cy = await friend(s, h.code, 'Cy', { returning: false });
    await until('Cy sits', () => seated(h.room).length === 3);
    await until('names fill in on the seats', async () => ['Bo', 'Cy'].every((n) => seated(h.room).includes(n)) && (await h.a.textContent('.table')).includes('Cy') && (await h.a.textContent('.table')).includes('Bo'));
    await sleep(6000);
    ok(h.room.data.handNo === 0 && (await counting(h.a)) === null, 'three people: nothing starts by itself');
    const di = await friend(s, h.code, 'Di');
    await di.waitForSelector('[data-countdown]');
    const began = Date.now();
    if (shots) await h.a.screenshot({ path: 'docs/start/countdown-375.png' });
    ok(/^[1-5]$/.test(await counting(h.a)), `a visible countdown: ${await counting(h.a)}`);
    await dealt([h.a, bo, cy, di]);
    const took = Date.now() - began;
    ok(took > 3500 && took < 8000, `about five seconds: ${took} ms`);
    await sleep(3000); // the others' later turns to send have passed
    ok(h.room.data.handNo === 1 && h.starts.length === 1, `exactly one deal (${h.starts.length} sent)`);
    ok((await taps(bo)) === 0, `returning friend: ${await taps(bo)} taps`);
    ok((await taps(cy)) === 1, `new friend: ${await taps(cy)} tap`);
    ok((await taps(di)) === 0 && (await taps(h.a)) === 2, 'and nobody tapped to deal');
    console.log(`taps to the first deal: host ${await taps(h.a)}, returning friend ${await taps(bo)}, new friend ${await taps(cy)} (plus a name)`);
  },

  async asleep(s) {
    const { base, origin } = s;
    const t = await four(s);
    // The host's phone sleeps: nothing from it reaches the server, though its socket looks open.
    const token = t.room.data.seats[seatOf(t.room, 'Ana')].token;
    const real = t.room.message.bind(t.room);
    t.room.message = (id, raw, now) => (t.room.conns.get(id)?.token === token ? undefined : real(id, raw, now));
    await dealt([t.bo, t.cy, t.di]);
    await sleep(3000);
    ok(t.room.data.handNo === 1 && t.starts.length === 1, `one deal without the host (${t.starts.length})`);
  },

  async leaves(s) {
    const { base, origin } = s;
    const t = await four(s);
    await t.di.click('#btn-leave');
    await until('the countdown stops everywhere', async () => (await Promise.all([t.a, t.bo, t.cy].map(counting))).every((c) => c === null));
    await sleep(7000);
    ok(t.room.data.handNo === 0 && t.starts.length === 0, 'and nothing is dealt');
    ok(await t.di.isVisible('#guide-offer'), 'the leaver is back at the start screen');
    await t.di.waitForSelector('#start-back:not([hidden])');
    ok((await t.di.textContent('#start-back')).includes(t.code), 'which offers the room again');
    await t.di.click('#start-back');
    await dealt([t.a, t.bo, t.cy, t.di]);
    ok(t.room.data.handNo === 1 && t.starts.length === 1, 'back in one tap: a new countdown, one deal');
  },

  async wait(s) {
    const { base, origin } = s;
    const t = await four(s);
    await t.cy.click('[data-key="wait"]');
    await until('held everywhere', async () => (await Promise.all(t.pages.map(counting))).every((c) => c === null));
    ok((await t.a.textContent('.wr-held')).includes('Cy'), 'and says who asked');
    ok((await t.a.locator('.react-bubble').count()) === 0, 'no reaction bubble');
    await sleep(7000);
    ok(t.room.data.handNo === 0 && t.starts.length === 0, 'nothing is dealt while waiting');
    await t.bo.click('[data-key="deal"]');
    await dealt(t.pages);
    ok(t.room.data.handNo === 1, 'until someone taps Deal');
  },

  async fifth(s) {
    const { base, origin } = s;
    const t = await four(s);
    const ed = await friend(s, t.code, 'Ed');
    await ed.waitForSelector('#spectator-note:not([hidden])');
    ok((await ed.locator('[data-key="wait"], [data-key="deal"]').count()) === 0, 'a watcher has no buttons to deal or hold');
    ok((await counting(t.a)) !== null, 'and the countdown goes on');
    await dealt(t.pages);
    await sleep(2500);
    ok(t.room.data.handNo === 1 && !seated(t.room).includes('Ed') && t.starts.length === 1, 'one deal, four seats');
  },

  async bots(s) {
    const { base, origin } = s;
    const h = await host(s, 'Ana', { viewport: { width: 1280, height: 599 } });
    const bo = await friend(s, h.code, 'Bo');
    const cy = await friend(s, h.code, 'Cy');
    await until('three sit', () => seated(h.room).length === 3);
    await until('the button', async () => (await h.a.textContent('[data-key="deal"]')).trim() === 'Start with bots');
    if (shots) await h.a.screenshot({ path: 'docs/start/waiting-1280.png' });
    await sleep(6000);
    ok(h.room.data.handNo === 0 && h.starts.length === 0, 'bots only when asked');
    await h.a.click('[data-key="deal"]');
    await dealt([h.a, bo, cy]);
    ok(seated(h.room).length === 3, 'a bot plays the fourth seat');
    const di = await friend(s, h.code, 'Di');
    await di.waitForSelector('#spectator-note:not([hidden])');
    while (h.room.data.game.phase !== 'done') h.room.apply(botAction(playerView(h.room.data.game, h.room.data.game.turn)), Date.now());
    h.room.broadcast(Date.now());
    await until('Di takes the bot seat between hands', () => seated(h.room).length === 4);
    await sleep(6500);
    ok(h.room.data.handNo === 1, 'no countdown between hands: Deal next hand is one tap, as before');
  },

  async reload(s) {
    const { base, origin } = s;
    const t = await four(s);
    const seat = seatOf(t.room, 'Bo');
    await t.bo.reload();
    await dealt(t.pages);
    ok(seatOf(t.room, 'Bo') === seat && t.room.data.handNo === 1 && t.starts.length === 1, `a reload mid-countdown keeps the seat, one deal (${t.starts.length})`);
    const h = await host(s, 'Ed');
    const fy = await friend(s, h.code, 'Fy');
    await until('Fy sits', () => seated(h.room).length === 2);
    const at = seatOf(h.room, 'Fy');
    await fy.reload();
    await h.a.reload();
    await h.a.waitForSelector('[data-key="share"]');
    await sleep(500);
    ok(seatOf(h.room, 'Fy') === at && seated(h.room).length === 2 && (await h.a.textContent('#room-code')).trim() === h.code, 'reloads mid-wait keep the room and the seats');
    await h.a.goto(base);
    await h.a.waitForSelector('#start-back:not([hidden])');
    await h.a.click('#start-back');
    await h.a.waitForSelector('[data-key="share"]');
    ok((await h.a.textContent('#room-code')).trim() === h.code, 'the start screen goes back to the last room');
  },

  async codes(s) {
    const { base, origin } = s;
    const h = await host(s);
    const p = await person('Bo');
    await p.goto(base);
    if (shots) await p.screenshot({ path: 'docs/start/start-375.png' });
    await p.fill('#start-code', h.code === 'ZZZZZ' ? 'YYYYY' : 'ZZZZZ');
    await until('a wrong code says so', async () => /^No room /.test(await p.textContent('#start-note')));
    ok(await p.isVisible('#guide-offer'), 'and stays on the start screen');
    await p.fill('#start-code', '');
    await p.locator('#start-code').pressSequentially(h.code.toLowerCase()); // the fifth letter joins by itself
    await until('Bo joins', () => seated(h.room).length === 2);
    const c = await person(null);
    await c.goto(base);
    await c.fill('#start-code', `${base}?room=${h.code}`); // a whole link pasted, with no name yet
    ok((await c.inputValue('#start-code')) === h.code && (await c.textContent('#start-note')).startsWith('Your name first'), 'asks for the name right there');
    await c.fill('#start-name', 'Cy');
    await c.press('#start-name', 'Enter');
    await until('Cy joins', () => seated(h.room).length === 3);
    const d = await person('Di');
    await d.goto(`${base}?room=QQQQQ`);
    await until('a dead link says so', async () => (await d.textContent('#start-note')) === 'No room QQQQQ.');
    const e = await person(null);
    await e.goto(`${base}?room=${h.code}`);
    ok((await e.isHidden('#start-friends')) && (await e.isHidden('#start-more')) && (await e.isHidden('#install-hint')), 'a new friend sees only the code, a name and Join');
    if (shots) await e.screenshot({ path: 'docs/start/join-375.png' });
  },

  async layout(s) {
    const { base, origin } = s;
    // Start, join, waiting and countdown screens at both sizes: no scrolling, 44 px buttons, and nothing
    // sideways with text at twice the size.
    for (const size of [{ width: 375, height: 667 }, { width: 1280, height: 599 }]) {
      const at = `${size.width}x${size.height}`;
      const fits = async (p, what) => {
        const m = await p.evaluate(() => ({
          tall: document.documentElement.scrollHeight - innerHeight,
          wide: document.documentElement.scrollWidth - innerWidth,
          small: [...document.querySelectorAll('button, input')].filter((n) => n.checkVisibility() && n.closest('#guide-offer, #panel') && n.getBoundingClientRect().height < 44).map((n) => n.id || n.textContent),
        }));
        ok(m.tall <= 0 && m.wide <= 0 && !m.small.length, `${at} ${what}: ${JSON.stringify(m)}`);
        await p.evaluate(() => (document.documentElement.style.fontSize = '200%'));
        const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        ok(wide <= 0, `${at} ${what}, text 200%: ${wide}px sideways`);
        await p.evaluate(() => (document.documentElement.style.fontSize = ''));
      };
      const first = await person(null, { viewport: size });
      await first.goto(base);
      await fits(first, 'first visit');
      const h = await host(s, 'Ana', { viewport: size });
      await fits(h.a, 'waiting');
      await first.goto(`${base}?room=${h.code}`);
      await fits(first, 'joining by link');
      await h.a.goto(base);
      await h.a.waitForSelector('#start-back:not([hidden])');
      await fits(h.a, 'returning');
      await h.a.click('#start-back');
      for (const n of ['Bartholomew Jones', 'WWWWWWWWWWWW', 'Di']) await friend(s, h.code, n);
      await h.a.waitForSelector('[data-countdown]');
      await h.a.click('[data-key="wait"]');
      await fits(h.a, 'four seated');
    }
  },

  async offline(s) {
    const { base, origin } = s;
    const p = await person('Ana');
    await p.goto(base);
    await p.context().setOffline(true);
    await p.click('#start-friends');
    await until('says so', async () => (await p.textContent('#start-note')) === "You're offline. Play bots.");
    ok(await p.evaluate(() => document.querySelector('#btn-guide-skip').classList.contains('primary')), 'and offers bots');
    await p.context().setOffline(false);
    await p.route('**/api/rooms', (r) => r.abort());
    await p.click('#start-friends');
    await until('an unreachable server too', async () => (await p.textContent('#start-note')) === "Can't reach the room server. Play bots.");
    await p.click('#btn-guide-skip');
    await p.waitForSelector('#bid-grid, .seat-bid');
    // A bot hand you've played in is offered again, not lost.
    await p.waitForSelector('#bid-grid .bid-btn:not([aria-disabled])', { timeout: 20000 });
    await p.locator('.panel-actions button', { hasText: /^Pass$/ }).click();
    const cards = () => p.$$eval('#hand .card', (n) => n.map((c) => c.dataset.key).join());
    const before = await cards();
    await p.reload();
    ok((await p.textContent('#btn-guide-skip')) === 'Continue hand', 'Continue hand');
    await p.click('#btn-guide-skip');
    ok((await cards()) === before, 'the same hand');
    // A time per move chosen on purpose is kept; others get 20.
    ok((await p.inputValue('#opt-turn')) === '20', '20 seconds unless chosen');
    await p.evaluate(() => (document.querySelector('#settings').hidden = false));
    await p.selectOption('#opt-turn', '45');
    await p.reload();
    ok((await p.inputValue('#opt-turn')) === '45', 'a choice is kept');
  },
};

await Promise.all(Object.entries(parts).filter(([n]) => !only || n === only).map(async ([n, f]) => (await f(await site()), console.log(`${n} ok`))));
ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('FRIENDS OK');
await b.close();
process.exit(0);
