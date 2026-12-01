// Screenshots of the table, bidding and hot-seat hand-over at 390 and 1280 px (not part of `npm test`).
//   node scripts/screenshots.cjs <outDir> [prefix] [repoRoot]
// Uses Playwright's Chromium. Starts the local server from repoRoot (default: this checkout).
// Also checks that, on a phone during play, the trick and your whole hand fit without scrolling.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const [outDir = 'shots', prefix = '', root = path.join(__dirname, '..')] = process.argv.slice(2);
const SIZES = [
  { tag: '390', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
  { tag: '1280', viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function deal(page, base, humans) {
  await page.goto(base + '/web/');
  await page.evaluate((h) => {
    document.querySelector('#opt-humans').value = h;
    document.querySelector('#opt-seed').value = 'design-1';
  }, humans);
  await page.evaluate(() => document.querySelector('#btn-new').click());
}

async function toMidTrick(page) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const bid = page.locator('#bid-grid .bid-btn:not([aria-disabled])');
    if (await bid.count()) {
      if (!(await page.locator('.seat-south .seat-bid').count())) await bid.first().click().catch(() => {});
      else await page.locator('.panel-actions button', { hasText: /^Pass$/ }).click().catch(() => {});
    } else if (await page.locator('.partner-cards button.card:not([aria-disabled=true])').count()) {
      await page.locator('.partner-cards button.card:not([aria-disabled=true])').first().click().catch(() => {});
    } else {
      const card = page.locator('#hand.your-turn button.card:not([aria-disabled=true])');
      if (await card.count()) {
        const left = await page.locator('#hand .card').count();
        if (13 - left >= 3 && (await page.locator('.slot .card').count()) >= 2) return;
        await card.first().click({ position: { x: 10, y: 30 }, timeout: 3000 }).catch(() => {});
      }
    }
    await sleep(120);
  }
  throw new Error('never reached a mid-trick position');
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const port = 9000 + Math.floor(Math.random() * 90);
  const server = spawn(process.execPath, [path.join(root, 'server', 'local.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  const base = `http://localhost:${port}`;
  await sleep(700);
  const browser = await chromium.launch();
  const errors = [];
  try {
    for (const s of SIZES) {
      const ctx = await browser.newContext({ viewport: s.viewport, deviceScaleFactor: s.deviceScaleFactor, reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(`${s.tag}: ${e.message}`));
      const f = (state) => path.join(outDir, `${prefix}${state}-${s.tag}.jpg`);
      await deal(page, base, '1');
      await page.waitForSelector('#bid-grid .bid-btn:not([aria-disabled])', { timeout: 15000 });
      await sleep(300);
      await page.screenshot({ path: f('bidding'), fullPage: true, type: 'jpeg', quality: 86 });
      await toMidTrick(page);
      await sleep(300);
      await page.screenshot({ path: f('table'), fullPage: true, type: 'jpeg', quality: 86 });
      const fit = await page.evaluate(() => {
        const bottom = (sel) => document.querySelector(sel).getBoundingClientRect().bottom;
        return { hand: Math.round(bottom('#hand')), trick: Math.round(bottom('#trick')), vh: innerHeight, scrollY };
      });
      console.log(`${prefix}${s.tag} play fit:`, fit, fit.hand <= fit.vh && fit.scrollY === 0 ? 'fits' : 'NEEDS SCROLL');
      await deal(page, base, '2');
      await page.waitForSelector('#handoff:not([hidden])', { timeout: 15000 });
      await sleep(300);
      await page.screenshot({ path: f('handoff'), type: 'jpeg', quality: 86 });
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.kill();
  }
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
})();
