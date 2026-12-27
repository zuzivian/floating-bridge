// Installable-app check in a real browser (not part of `npm test`).   node scripts/offline-check.cjs
// 1. Chromium's own installability check (no errors means it can be installed).
// 2. Offline: install the worker, cut the network and stop the server, reload, play a whole hand
//    against the bots, and check that online play says "you're offline" instead of hanging.
// 3. Updates: publish a new version; the page offers "Update ready" in the menu and reloads only when
//    tapped, never by itself.
// Runs against a temporary copy of the app so step 3 can change it.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REPO = path.join(__dirname, '..');

async function playHand(page) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (await page.locator('#result-dialog[open]').count()) return true;
    const bid = page.locator('#bid-grid .bid-btn:not([aria-disabled])');
    if (await bid.count()) {
      if (!(await page.locator('.seat-south .seat-bid').count())) await bid.first().click().catch(() => {});
      else await page.locator('.panel-actions button', { hasText: /^Pass$/ }).click().catch(() => {});
    } else if (await page.locator('.partner-cards button.card:not([aria-disabled=true])').count()) {
      await page.locator('.partner-cards button.card:not([aria-disabled=true])').first().click().catch(() => {});
    } else {
      const card = page.locator('#hand.your-turn button.card:not([aria-disabled=true])');
      if (await card.count()) await card.first().click({ position: { x: 10, y: 30 }, timeout: 2000 }).catch(() => {});
    }
    await sleep(120);
  }
  return false;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-pwa-'));
  for (const d of ['web', 'engine', 'server']) fs.cpSync(path.join(REPO, d), path.join(tmp, d), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(tmp, 'package.json'));
  const port = 9400 + Math.floor(Math.random() * 90);
  const start = () => spawn(process.execPath, [path.join(tmp, 'server', 'local.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  let server = start();
  await sleep(700);
  const base = `http://localhost:${port}/web/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    // 1. Installability, as Chromium judges it.
    await page.goto(base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    const cdp = await ctx.newCDPSession(page);
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    console.log('installability errors:', installabilityErrors.length ? JSON.stringify(installabilityErrors) : 'none');
    assert.equal(installabilityErrors.length, 0);
    const { url, errors: mErrors } = await cdp.send('Page.getAppManifest');
    assert.ok(url.endsWith('manifest.webmanifest'));
    assert.deepEqual(mErrors, []);

    // 2. Offline: a whole hand against the bots.
    await page.reload();
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'page is controlled');
    await ctx.setOffline(true);
    server.kill();
    await page.reload();
    await page.waitForSelector('#guide-offer:not([hidden])', { timeout: 10000 });
    // Offline, the start screen says so plainly and points at the bots.
    await page.fill('#start-name', 'Offline');
    await page.click('#start-friends');
    await page.waitForFunction(() => /offline|Can't reach/.test(document.querySelector('#start-note').textContent));
    console.log('play with friends while offline:', await page.textContent('#start-note'));
    assert.match(await page.textContent('#start-note'), /Play bots/);
    assert.equal(await page.evaluate(() => document.querySelector('#btn-guide-skip').classList.contains('primary')), true);
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family))];
    });
    console.log('fonts loaded offline:', fonts.join(', '));
    assert.ok(fonts.includes('Inter') && fonts.includes('Inter Display'));
    await page.click('#btn-guide-skip'); // "Play bots": the bots wait for this choice
    await page.waitForSelector('#hand button.card', { timeout: 10000 });
    assert.ok(await playHand(page), 'a whole hand finished offline');
    console.log('offline hand:', (await page.textContent('#result-body')).replace(/\s+/g, ' ').slice(0, 90));
    await page.click('#btn-next');
    await page.click('#btn-menu');
    await page.click('#btn-online');
    // A failed request says offline-or-unreachable, whatever navigator.onLine claims.
    await page.fill('#online-name', 'Offline');
    await page.click('#btn-create');
    await page.waitForFunction(() => document.querySelector('#online-error').textContent.length > 0);
    console.log('create while offline:', await page.textContent('#online-error'));
    assert.match(await page.textContent('#online-error'), /offline/);
    await page.keyboard.press('Escape');
    // And when the browser knows it's offline, the dialog says so before anything is tried.
    await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }));
    await page.click('#btn-menu');
    await page.click('#btn-online');
    console.log('dialog when navigator.onLine is false:', await page.textContent('#online-error'));
    assert.match(await page.textContent('#online-error'), /^You're offline/);
    await page.evaluate(() => delete navigator.onLine);
    await page.keyboard.press('Escape');

    // 3. Update flow: publish a new version while a hand is being played.
    await ctx.setOffline(false);
    server = start();
    await sleep(700);
    const sw = path.join(tmp, 'web', 'sw.js');
    fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace(/const VERSION = '[^']*';/, "const VERSION = 'fb-next-version';"));
    await page.evaluate(() => (window.__stillHere = true));
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await page.waitForFunction(() => caches.keys().then((k) => k.includes('fb-next-version')) && navigator.serviceWorker.getRegistration().then((r) => !r.installing && !r.waiting), null, { timeout: 15000 });
    await sleep(800);
    assert.equal(await page.isHidden('#btn-update'), true, 'not offered mid-hand');
    assert.equal(await page.evaluate(() => document.querySelector('#btn-menu').classList.contains('has-news')), false);
    // Finish the hand: now it's offered in the menu, with a dot on Menu.
    assert.ok(await playHand(page), 'second hand finished');
    await page.keyboard.press('Escape'); // close the result dialog; the hand stays over
    await page.waitForFunction(() => !document.querySelector('#btn-update').hidden, null, { timeout: 5000 });
    assert.ok(await page.evaluate(() => document.querySelector('#btn-menu').classList.contains('has-news')), 'menu shows a dot');
    assert.ok(await page.evaluate(() => window.__stillHere === true), 'no reload by itself');
    await page.click('#btn-menu');
    console.log('menu offers:', await page.textContent('#btn-update'));
    await Promise.all([page.waitForEvent('load'), page.click('#btn-update')]);
    assert.equal(await page.evaluate(() => window.__stillHere), undefined, 'reloaded after the tap');
    await page.waitForFunction(() => caches.keys().then((k) => k.filter((x) => x.startsWith('fb-')).join() === 'fb-next-version'), null, { timeout: 5000 }); // the old cache goes with the old page
    console.log('after update, only the new cache is left');

    if (errors.length) throw new Error(errors.join('\n'));
    console.log('PWA OK');
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
