// Browser check for turn notifications (headless Chromium, no real push service).
// node scripts/push-check.mjs
// - Runs the local server in-process with throwaway VAPID keys and a fake push service that records requests.
// - Stubs PushManager.subscribe with a real-format subscription (headless Chromium has no push service).
// - Checks the menu toggle, that hiding the page on your turn sends one push, that a reload re-sends the
//   subscription, and that the service worker shows the right notification for a CDP-delivered push
//   (showNotification is recorded, since headless Chromium never grants the worker notification permission).
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
import { startServer } from '../server/local.js';
const ok = (cond, what) => { if (!cond) { console.error('FAIL:', what); process.exit(1); } };
const subtle = crypto.subtle; const e = (b) => Buffer.from(b).toString('base64url');
const vp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
const vapid = { publicKey: e(new Uint8Array(await subtle.exportKey('raw', vp.publicKey))), privateKey: (await subtle.exportKey('jwk', vp.privateKey)).d, subject: '' };
const up = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const fakeSub = { endpoint: 'https://fcm.googleapis.com/fcm/send/test-endpoint', keys: { p256dh: e(new Uint8Array(await subtle.exportKey('raw', up.publicKey))), auth: e(crypto.getRandomValues(new Uint8Array(16))) } };
const posts = [];
const { server, rooms, port } = await startServer({ port: 0, vapid, pushFetch: async (url, init) => (posts.push(url), { status: 201 }) });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await ctx.grantPermissions(['notifications'], { origin: `http://localhost:${port}` });
await ctx.addInitScript((sub) => {
  // Headless Chromium has no push service: stand in a subscription with real-format keys.
  const fake = { endpoint: sub.endpoint, toJSON: () => sub, unsubscribe: async () => true };
  PushManager.prototype.subscribe = async function () { sessionStorage.setItem('sub', '1'); return fake; };
  PushManager.prototype.getSubscription = async function () { return sessionStorage.getItem('sub') ? fake : null; };
  let hidden = false;
  Object.defineProperty(document, 'hidden', { get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
  window.__setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
}, fakeSub);
const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', (x) => pageErrors.push(x.message));
await p.goto(`http://localhost:${port}/web/`);
await p.click('#btn-menu'); await p.click('#btn-online');
await p.fill('#online-name', 'Ana'); await p.click('#btn-create'); await p.waitForTimeout(800);
const code = await p.textContent('#room-code');
// Creating the room seats Ana (auto-sit). Stand up to check the option needs a seat, then sit again.
await p.click('#btn-stand'); await p.waitForTimeout(400);
ok(await p.isHidden('#btn-push'), 'no notify option while not seated');
await p.locator('button.sit').first().click(); await p.waitForTimeout(400);
await p.click('#btn-menu');
ok((await p.textContent('#btn-push')) === 'Notify me on my turn', 'menu offers notifications');
if (process.argv.includes('--shots')) await p.screenshot({ path: 'docs/push/menu-390.png' });
await p.click('#btn-push'); await p.waitForTimeout(500);
await p.click('#btn-menu');
ok((await p.textContent('#btn-push')) === 'Turn notifications off' && (await p.getAttribute('#btn-push', 'aria-pressed')) === 'true', 'toggle shows on');
await p.keyboard.press('Escape');
const room = rooms.get(code).room;
ok(!!room.toJSON().seats.find((s) => s?.push), 'server stored the subscription');
room.data.dealer = 2; // so the seat we sat in might bid first; find our seat
const me = room.toJSON().seats.findIndex((s) => s?.push);
room.data.dealer = (me + 2) % 4;
await p.locator('#panel button.primary').click(); await p.waitForTimeout(600);
ok(room.toJSON().game.turn === me && posts.length === 0, 'no push while the game is on screen');
await p.evaluate(() => window.__setHidden(true)); await p.waitForTimeout(600);
ok(posts.length === 1 && posts[0] === fakeSub.endpoint, 'one push after hiding on my turn');
// Reload: the device re-sends its subscription automatically.
await p.evaluate(() => window.__setHidden(false));
room.data.seats[me].push = null;
await p.reload(); await p.waitForTimeout(1500);
ok(!!room.toJSON().seats[me].push, 'subscription re-sent after reload');
// Service worker: deliver a push over CDP and read the notification it shows.
const cdp = await ctx.newCDPSession(p);
await cdp.send('ServiceWorker.enable');
const regs = [];
cdp.on('ServiceWorker.workerRegistrationUpdated', (ev) => regs.push(...ev.registrations));

await p.waitForTimeout(1500);

const regId = regs.find((r) => !r.isDeleted)?.registrationId;
ok(regId != null, 'service worker registered');
await p.evaluate(() => navigator.serviceWorker.ready);
const swk = ctx.serviceWorkers()[0];
await swk.evaluate(() => { self.__shown = []; self.registration.showNotification = (title, opts) => (self.__shown.push({ title, ...opts }), Promise.resolve()); });
await cdp.send('ServiceWorker.deliverPushMessage', { origin: `http://localhost:${port}`, registrationId: regId, data: JSON.stringify({ title: 'Your turn', body: `Floating Bridge, room ${code}: your bid.`, room: code, tag: `fb-${code}` }) });
await p.waitForTimeout(800);
const shown = await swk.evaluate(() => self.__shown);
ok(shown.length === 1 && shown[0].title === 'Your turn' && shown[0].tag === `fb-${code}` && shown[0].data.room === code, 'service worker shows the turn notification');
await cdp.send('ServiceWorker.deliverPushMessage', { origin: `http://localhost:${port}`, registrationId: regId, data: 'not json' });
await cdp.send('ServiceWorker.deliverPushMessage', { origin: `http://localhost:${port}`, registrationId: regId, data: JSON.stringify({ title: 'x', room: '../evil' }) });
await p.waitForTimeout(600);
const rest = (await swk.evaluate(() => self.__shown)).slice(1);
ok(rest.length === 2 && rest.every((n) => n.data.room === null && n.tag === 'fb-turn'), 'bad payloads fall back safely');
ok(pageErrors.length === 0, 'page errors: ' + pageErrors.join('; '));
console.log('PUSH OK');
await b.close(); server.close(); process.exit(0);
