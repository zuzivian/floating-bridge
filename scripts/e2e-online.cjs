// Optional end-to-end check of online rooms in real browsers (not part of `npm test`).
// Needs Playwright with Chromium available:   node scripts/e2e-online.cjs [baseUrl]
// Starts its own local server unless a base URL is given.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function act(page) {
  // Do whatever this page's player is asked to do. Returns true if it acted.
  // The DOM re-renders on every server frame, so clicks may race; treat a miss as "didn't act".
  const tryClick = (loc) => loc.first().click({ timeout: 800 }).then(() => true, () => false);
  const pass = page.locator('.panel-actions button:not([disabled])', { hasText: /^Pass$/ });
  if (await pass.count()) return tryClick(pass);
  const partner = page.locator('.partner-cards button.card:not([aria-disabled=true])');
  if (await partner.count()) return tryClick(partner);
  const card = page.locator('#hand.your-turn button.card:not([aria-disabled=true])');
  // Cards overlap in the hand: tap the visible left edge, as a person would.
  if (await card.count()) return card.first().click({ timeout: 800, position: { x: 10, y: 30 } }).then(() => true, () => false);
  return false;
}

(async () => {
  let server;
  let base = process.argv[2];
  if (!base) {
    const port = 8790 + Math.floor(Math.random() * 100);
    server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'local.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
    base = `http://localhost:${port}`;
    await sleep(500);
  }
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => {
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
  };
  try {
    const ctxA = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const a = await ctxA.newPage();
    watch(a, 'A');
    await a.goto(base + '/');
    await a.click('#btn-menu'); // "Play online" lives in the menu
    await a.click('#btn-online');
    await a.fill('#online-name', 'Ana');
    await a.click('#btn-create');
    await a.waitForSelector('#online-bar:not([hidden])');
    // Creating the room seats Ana straight away (auto-sit).
    await a.waitForFunction(() => document.querySelector('.seat-south .seat-name')?.textContent.startsWith('You'));
    const code = (await a.textContent('#room-code')).trim();
    console.log('room', code);
    await a.waitForSelector('#panel button.primary');

    let b = await ctxB.newPage();
    watch(b, 'B');
    await b.goto(`${base}/?room=${code}`);
    await b.fill('#online-name', 'Ben');
    await b.click('#btn-join');
    // Joining seats Ben straight away, opposite Ana (auto-sit fills opposite the first person first).
    await b.waitForFunction(() => document.querySelector('.seat-south .seat-name')?.textContent.startsWith('You'));
    await a.waitForFunction(() => document.querySelector('.seat-north .seat-name')?.textContent.startsWith('Ben'));
    await a.screenshot({ path: 'e2e-lobby.png' });

    await a.click('#panel button.primary'); // Deal
    await a.waitForSelector('#hand button.card');
    await b.waitForSelector('#hand button.card');

    let reconnected = false;
    let handBefore = null;
    for (let i = 0; i < 1500; i++) {
      if ((await a.locator('#result-dialog[open]').count()) && (await b.locator('#result-dialog[open]').count())) break;
      const tricksPlayed = 13 - (await a.locator('#hand button.card').count());
      if (!reconnected && tricksPlayed >= 4) {
        handBefore = await b.locator('#hand button.card').evaluateAll((els) => els.map((e) => e.dataset.key).sort());
        await b.close();
        await sleep(1500);
        await a.waitForFunction(() => document.querySelector('.seat-north .tag-away'));
        await a.screenshot({ path: 'e2e-away.png' });
        b = await ctxB.newPage(); // same context → same localStorage token
        watch(b, 'B2');
        await b.goto(`${base}/?room=${code}`);
        await b.waitForSelector('#hand button.card');
        const handAfter = await b.locator('#hand button.card').evaluateAll((els) => els.map((e) => e.dataset.key).sort());
        const sameOrFewer = handAfter.every((c) => handBefore.includes(c));
        console.log('reconnected; seat kept:', await b.textContent('.seat-south .seat-name'), 'hand consistent:', sameOrFewer);
        if (!sameOrFewer) throw new Error('hand changed across reconnect: before ' + handBefore.join(',') + ' after ' + handAfter.join(','));
        reconnected = true;
        continue;
      }
      const acted = (await act(a)) || (await act(b));
      if (!acted) await sleep(150);
    }
    await sleep(300);
    await a.screenshot({ path: 'e2e-result-a.png' });
    await b.screenshot({ path: 'e2e-result-b.png' });
    console.log('A:', (await a.textContent('#result-body')).replace(/\s+/g, ' '));
    console.log('B:', (await b.textContent('#result-body')).replace(/\s+/g, ' '));
    // "Why did my rating move?": a short line under each person's change (B's phone is 390 px wide).
    for (const [name, p] of [['A', a], ['B', b]]) {
      await p.waitForSelector('[data-rating-why]', { timeout: 5000 });
      const why = await p.textContent('[data-rating-why]');
      if (!/% chance to make .+\. (Made|Down)/.test(why)) throw new Error(`${name}: rating explanation reads "${why}"`);
      const lines = await p.$eval('[data-rating-why]', (e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)));
      console.log(`${name} why (${lines} lines):`, why);
      if (lines > 3) throw new Error(`${name}: rating explanation wraps to ${lines} lines`);
    }
    // Everyone else's change too: A sees B's, B sees A's (the bots aren't rated).
    for (const [name, p, other] of [['A', a, 'Ben'], ['B', b, 'Ana']]) {
      const others = await p.textContent('[data-others-rating]');
      console.log(`${name} others:`, others);
      if (!new RegExp(`^[^·]*${other} [+−±]\\d+$`).test(others.trim())) throw new Error(`${name}: others' ratings read "${others}"`);
    }
    if (!reconnected) throw new Error('never reconnected');
    if (errors.length) throw new Error('console errors:\n' + errors.join('\n'));
    console.log('E2E OK');
  } finally {
    await browser.close();
    server?.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
