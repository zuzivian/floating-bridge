// Browser check for inviting friends and taking seats (headless Chromium).
//   node scripts/invite-check.mjs
// - On a phone (touch, navigator.share) the button says "Invite friends" and opens the share sheet
//   with the room link; on a desktop it says "Copy invite link" and copies it.
// - Joining seats you straight away: the 2nd person opposite the 1st, the 3rd and 4th beside.
// - Never bumps anyone: a full table means watching, with a note saying so.
// - An unresolvable seat race stops after 4 tries (one per seat) and shows "Seat taken".
// - Standing up to watch sticks, even after a reload; joining mid-hand doesn't take a seat.
import { createRequire } from 'node:module';
import { startServer } from '../server/local.js';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const ok = (cond, what) => {
  if (!cond) {
    console.error('FAIL:', what);
    process.exit(1);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { server, rooms, port } = await startServer({ port: 0, vapid: null });
const origin = `http://localhost:${port}`;
const base = `${origin}/web/`;
const b = await chromium.launch();
const errors = [];

async function open(name, opts = {}) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, ...opts });
  await ctx.addInitScript(() => {
    window.__shared = [];
    if (matchMedia('(pointer: coarse)').matches) navigator.share = async (data) => void window.__shared.push(data);
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  return { ctx, p };
}
async function join(p, name, code) {
  if (code) {
    await p.goto(`${base}?room=${code}`);
    await sleep(300);
    await p.fill('#start-name', name);
    await p.click('#start-go');
  } else {
    await p.goto(base);
    await p.click('#btn-menu');
    await p.click('#btn-online');
    await p.fill('#online-name', name);
    await p.click('#btn-create');
  }
  await sleep(900);
}

// A phone creates the room and invites through the share sheet.
const phone = await open('phone', { ...devices['iPhone 13'], defaultBrowserType: undefined });
await join(phone.p, 'Ana');
const code = (await phone.p.textContent('#room-code')).trim();
const room = rooms.get(code).room;
const names = () => room.toJSON().seats.map((s) => s?.name ?? null);
ok(names()[0] === 'Ana', `creator seated at once: ${names()}`);
ok(await phone.p.isHidden('#btn-copy'), 'before the deal the way in is on the table, not in the room bar');
ok((await phone.p.textContent('[data-key="share"]')).trim() === 'Share', 'one Share button');
await phone.p.click('[data-key="share"]');
await sleep(200);
const shared = await phone.p.evaluate(() => window.__shared);
ok(shared.length === 1 && shared[0].url === `${origin}/web/?room=${code}` && shared[0].text === `Floating Bridge, room ${code}`, `share sheet with the room link: ${JSON.stringify(shared)}`);

// A desktop copies the link and code instead, and says so.
const desk = await open('desk', { viewport: { width: 1280, height: 860 } });
await desk.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
await join(desk.p, 'Bo', code);
await desk.p.click('[data-key="share"]');
await sleep(200);
ok((await desk.p.evaluate(() => navigator.clipboard.readText())) === `Floating Bridge, room ${code}\n${origin}/web/?room=${code}`, 'desktop copies the link and code');
ok((await desk.p.textContent('[data-key="share"]')).includes('Copied'), 'with a visible "Copied"');
ok(names()[2] === 'Bo', `2nd person opposite the 1st: ${names()}`);

// 3rd and 4th fill beside.
const c3 = await open('c3');
await join(c3.p, 'Cy', code);
const c4 = await open('c4');
await join(c4.p, 'Di', code);
await phone.p.click('[data-key="wait"]'); // four are here: hold the countdown, so this stays between hands
ok(names().every(Boolean) && names()[1] === 'Cy' && names()[3] === 'Di', `then beside: ${names()}`);

// A fifth friend finds the table full: watches, with a note saying why, and nobody is moved.
const fifth = await open('fifth');
await join(fifth.p, 'Fy', code);
ok(!names().includes('Fy') && names().join() === 'Ana,Cy,Bo,Di', `full table: nobody bumped (${names()})`);
ok(await fifth.p.isVisible('#spectator-note'), 'watcher sees a note');
ok((await fifth.p.textContent('#spectator-note')).startsWith('All four seats are taken'), 'the note says the table is full');
ok(await phone.p.isHidden('#spectator-note'), 'no note for seated players');

// Di stands up to watch; a reload keeps Di watching.
await c4.p.click('#btn-stand');
await sleep(400);
ok(names()[3] === null, 'stood up');
await c4.p.reload();
await sleep(1500);
ok(names()[3] === null, `still watching after a reload: ${names()}`);

// Two friends open the link at the same moment with one seat free: one sits, the other watches,
// and neither sees an error.
const g = await open('g');
const hh = await open('h');
await Promise.all([join(g.p, 'Gi', code), join(hh.p, 'Hu', code)]);
await sleep(600);
const sat = ['Gi', 'Hu'].filter((n) => names().includes(n));
ok(sat.length === 1 && names()[3] === sat[0], `race: exactly one took the free seat (${names()})`);
for (const x of [g, hh]) ok(!/Seat taken/.test(await x.p.textContent('body')), 'no "Seat taken" error shown');
await (sat[0] === 'Gi' ? g : hh).p.click('#btn-stand'); // free it again for the mid-hand check
await sleep(400);

// The room bar keeps its invite button once a hand has been dealt.
// Mid-hand: a newcomer watches instead of taking the free seat.
await phone.p.locator('[data-key="deal"]').click(); // Start with bots
await sleep(500);
ok((await phone.p.textContent('#btn-copy')) === 'Invite friends', 'phone: "Invite friends" in the bar');
ok((await desk.p.textContent('#btn-copy')) === 'Copy invite link', 'desktop: "Copy invite link" in the bar');
await desk.p.click('#btn-copy');
await sleep(200);
ok((await desk.p.evaluate(() => navigator.clipboard.readText())).endsWith(`${origin}/web/?room=${code}`), 'which copies the link');
const late = await open('late');
await join(late.p, 'Ed', code);
ok(!names().includes('Ed'), `no auto-sit during a hand: ${names()}`);

// A seat race that never resolves: the server answers every sit with "Seat taken". Auto-sit gives
// up after 4 tries (one per seat) and shows the message, instead of retrying for ever.
{
  const { server: s2, rooms: rooms2, port: port2 } = await startServer({ port: 0, vapid: null });
  const code2 = (await (await fetch(`http://localhost:${port2}/api/rooms`, { method: 'POST' })).json()).code;
  const room2 = rooms2.get(code2).room;
  const real = room2.message.bind(room2);
  let sits = 0;
  room2.message = (id, raw, now) => {
    const msg = JSON.parse(raw);
    if (msg.t === 'sit') {
      sits++;
      return room2.conns.get(id)?.send({ t: 'error', message: 'Seat taken' });
    }
    return real(id, raw, now);
  };
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`race: ${e.message}`));
  await p.goto(`http://localhost:${port2}/web/?room=${code2}`);
  await sleep(300);
  await p.fill('#start-name', 'Ivy');
  await p.click('#start-go');
  // Each refusal is followed by a state message (someone else's broadcast) that triggers a retry.
  for (let i = 0; i < 6; i++) {
    room2.broadcast(Date.now());
    await sleep(250);
  }
  ok(sits === 4, `auto-sit stopped after 4 tries (${sits})`);
  ok((await p.textContent('#spectator-note')).startsWith('Seat taken'), `and says why, where it stays: "${await p.textContent('#spectator-note')}"`);
  await ctx.close();
  s2.close();
}

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('INVITE OK');
await b.close();
server.close();
process.exit(0);
