// Keyboard and screen-reader smoke check in a real browser (not part of `npm test`).
//   node scripts/keyboard-check.cjs
// Covers: the menu (open, Escape, focus return), every accessibility action still reachable,
// the H/T/I shortcuts, keyboard bidding in the roving grid, and the hot-seat hand-over focus.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const said = (page) => page.waitForFunction(() => document.querySelector('#announcer').textContent.length > 0).then(() => page.textContent('#announcer'));

(async () => {
  const port = 9300 + Math.floor(Math.random() * 90);
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'local.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  await sleep(700);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset?.key || document.activeElement?.tagName);
  try {
    await page.goto(`http://localhost:${port}/web/`);
    // The start screen, by keyboard: name, Play with friends, the code, bots, learn, in that order; the
    // game's shortcuts do nothing behind it.
    await page.waitForSelector('#guide-offer:not([hidden])');
    await page.focus('#start-name');
    const order = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      order.push(await active());
    }
    assert.deepEqual(order, ['start-friends', 'start-code', 'btn-guide-skip', 'btn-guide-start']);
    for (const [sel, name] of [['#start-name', 'Your name'], ['#start-code', "Friend's room code, or paste their invite link"]]) assert.equal(await page.getAttribute(sel, 'aria-label'), name);
    await page.keyboard.press('p');
    await page.keyboard.press('i');
    assert.equal(await page.isVisible('#guide-offer'), true, 'shortcuts are quiet');
    // A name then Enter makes a room: the waiting room's Share and Start are buttons, and the code is read.
    await page.fill('#start-name', 'Kay');
    await page.press('#start-name', 'Enter');
    await page.waitForSelector('[data-key="share"]');
    await page.focus('[data-key="share"]');
    await page.keyboard.press('Tab');
    assert.equal(await active(), 'deal');
    assert.match(await page.textContent('.wr .wr-code'), /^Room code [A-Z0-9]{5}$/);
    assert.equal(await page.getAttribute('.wr-qr', 'role'), 'img');
    await page.click('#btn-leave');
    await page.waitForSelector('#guide-offer:not([hidden])');
    await page.evaluate(() => (document.querySelector('#opt-seed').value = 'kbd-1'));
    await page.evaluate(() => document.querySelector('#btn-new').click());
    await page.waitForSelector('#bid-grid');

    // Tab order starts with the header actions.
    // (A fresh load puts the first Tab on Hint; here a scripted click moved the start point, so begin there.)
    await page.focus('#btn-hint');
    await page.keyboard.press('Tab');
    assert.equal(await active(), 'btn-menu');

    // Menu: Enter opens and focuses the first item; Escape closes and returns focus.
    await page.keyboard.press('Enter');
    assert.equal(await page.getAttribute('#btn-menu', 'aria-expanded'), 'true');
    assert.equal(await active(), 'btn-home');
    const items = await page.$$eval('#menu button', (bs) => bs.map((b) => b.id));
    for (const id of ['btn-new', 'btn-online', 'btn-read-hand', 'btn-describe', 'btn-settings', 'btn-help']) assert.ok(items.includes(id), `menu has ${id}`);
    await page.keyboard.press('Escape');
    assert.equal(await page.isHidden('#menu'), true);
    assert.equal(await active(), 'btn-menu');

    // Describe table from the menu: announced, menu closed, focus back on Menu.
    await page.keyboard.press('Enter');
    await page.focus('#btn-describe');
    await page.evaluate(() => (document.querySelector('#announcer').textContent = ''));
    await page.keyboard.press('Enter');
    assert.match(await said(page), /Bidding|High bid|No bids/);
    assert.equal(await page.isHidden('#menu'), true);
    assert.equal(await active(), 'btn-menu');

    // Shortcuts still work.
    for (const [key, re] of [['h', /^Your hand, 13 cards/], ['t', /Bidding/], ['i', /^Hint:|^Nothing to do/]]) {
      await page.evaluate(() => (document.querySelector('#announcer').textContent = ''));
      await page.keyboard.press(key);
      assert.match(await said(page), re, `shortcut ${key}`);
    }

    // Keyboard bidding: reach the grid, move with arrows, choose with Enter.
    await page.waitForSelector('#bid-grid .bid-btn:not([aria-disabled])');
    await page.focus('#bid-grid [tabindex="0"]');
    const before = await active();
    await page.keyboard.press('ArrowDown');
    const after = await active();
    assert.notEqual(before, after, 'arrow keys move within the bid grid');
    const auctionBefore = await page.$$eval('#auction li', (l) => l.length);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.waitForFunction((n) => document.querySelectorAll('#auction li').length > n, auctionBefore);

    // The seat plate carries "to act" for screen readers, once.
    const southText = await page.textContent('.seat-south .seat-name');
    assert.ok(!/Your turn/.test(await page.textContent('#status')), 'no duplicate turn prompt in the status line');
    console.log('south seat reads:', JSON.stringify(southText));

    // Hot-seat hand-over: the button is focused and everything behind it is inert.
    await page.evaluate(() => {
      document.querySelector('#opt-humans').value = '2';
      document.querySelector('#btn-new').click();
    });
    await page.waitForSelector('#handoff:not([hidden])');
    assert.equal(await active(), 'btn-handoff');
    assert.equal(await page.evaluate(() => document.querySelector('.layout').inert), true);
    assert.equal(await page.evaluate(() => document.querySelector('.topbar').inert), true);

    if (errors.length) throw new Error(errors.join('\n'));
    console.log('KEYBOARD OK');
  } finally {
    await browser.close();
    server.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
