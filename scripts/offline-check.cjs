// Offline check in a real browser (not part of `npm test`).   node scripts/offline-check.cjs
// Loads the app once so the service worker installs, cuts the network, reloads, and plays
// against the bots until tricks are being played. Also checks that "Play online" fails gracefully.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const port = 9400 + Math.floor(Math.random() * 90);
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'local.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  await sleep(700);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`http://localhost:${port}/web/`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now controlled by the worker
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'page is controlled');
    const cached = await page.evaluate(async () => (await (await caches.open((await caches.keys())[0])).keys()).length);
    console.log('cached files:', cached);

    await ctx.setOffline(true);
    server.kill(); // really gone, not just blocked
    await page.reload();
    await page.waitForSelector('#hand button.card', { timeout: 10000 });
    const fontOk = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family);
    });
    console.log('fonts loaded offline:', [...new Set(fontOk)].join(', ') || 'none');

    // Play against the bots: bid once, pass after, call a partner if we win, play legal cards.
    const deadline = Date.now() + 60000;
    let played = 0;
    while (Date.now() < deadline && played < 3) {
      const bid = page.locator('#bid-grid .bid-btn:not([aria-disabled])');
      if (await bid.count()) {
        if (!(await page.locator('.seat-south .seat-bid').count())) await bid.first().click().catch(() => {});
        else await page.locator('.panel-actions button', { hasText: /^Pass$/ }).click().catch(() => {});
      } else if (await page.locator('.partner-cards button.card:not([aria-disabled=true])').count()) {
        await page.locator('.partner-cards button.card:not([aria-disabled=true])').first().click().catch(() => {});
      } else {
        const card = page.locator('#hand.your-turn button.card:not([aria-disabled=true])');
        if (await card.count()) {
          await card.first().click({ position: { x: 10, y: 30 }, timeout: 2000 }).then(() => played++, () => {});
        }
      }
      await sleep(150);
    }
    assert.ok(played >= 3, `played ${played} cards offline`);

    // Online play needs the network: it should say so, not hang or crash.
    await page.click('#btn-menu');
    await page.click('#btn-online');
    await page.fill('#online-name', 'Offline');
    await page.click('#btn-create');
    await page.waitForFunction(() => document.querySelector('#online-error').textContent.length > 0, null, { timeout: 10000 });
    console.log('online while offline says:', await page.textContent('#online-error'));

    if (errors.length) throw new Error(errors.join('\n'));
    console.log('OFFLINE OK');
  } finally {
    await browser.close();
    server.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
