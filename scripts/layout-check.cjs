// Layout check across iPhone/iPad sizes and text sizes (not part of `npm test`).
//   node scripts/layout-check.cjs [--report] [--only "iPhone SE"]
// For each viewport, in the middle of a trick (the first one, and a late one: seats are tallest late,
// once tricks, roles and the partner reveal show): the trick and the whole hand must be on screen without
// scrolling (at the default text size; with larger text, only screens 800 px or taller), nothing may overflow sideways, buttons must be at least 44 px tall (Apple's minimum tap
// target), and each card in your hand must show at least 24 px to tap. Also run at 125%, 150% and 200% text
// size, which is how iOS Dynamic Type reaches the page (see the font-size rule in style.css).
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');

const report = process.argv.includes('--report');
// --only "iPhone SE" runs one viewport (handy while fixing a layout).
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const VIEWPORTS = [
  ['iPhone SE', 375, 667],
  ['iPhone 14', 390, 844],
  ['iPhone 15', 393, 852],
  ['iPhone 15 Pro Max', 430, 932],
  ['iPhone SE landscape', 667, 375],
  ['iPhone 15 landscape', 852, 393],
  ['iPad mini', 744, 1133],
  ['iPad landscape', 1180, 820],
  ['desktop', 1280, 860],
  ['laptop', 1280, 760],
  ['short laptop', 1280, 599],
];
const TEXT = [1, 1.25, 1.5, 2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Play on until it's your turn mid-trick, with at least `played` of your cards already played. */
async function toMidTrick(page, played = 1) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const bid = page.locator('#bid-grid .bid-btn:not([aria-disabled])');
    if (await bid.count()) {
      if (!(await page.locator('.seat-south .seat-bid').count())) await bid.first().click({ timeout: 2000 }).catch(() => {});
      else await page.locator('.panel-actions button', { hasText: /^Pass$/ }).click({ timeout: 2000 }).catch(() => {});
    } else if (await page.locator('.partner-cards button.card:not([aria-disabled=true])').count()) {
      await page.locator('.partner-cards button.card:not([aria-disabled=true])').first().click({ timeout: 2000 }).catch(() => {});
    } else {
      const card = page.locator('#hand.your-turn button.card:not([aria-disabled=true])');
      if (await card.count()) {
        // Mid-trick: others have played to it (two for the first trick; late on, any).
        if (13 - (await page.locator('#hand .card').count()) >= played && (await page.locator('.slot .card').count()) >= (played > 1 ? 1 : 2)) return;
        await card.first().click({ position: { x: 8, y: 30 }, timeout: 2000 }).catch(() => {});
      }
    }
    await sleep(100);
  }
  throw new Error('never reached a mid-trick position');
}

(async () => {
  const port = 9500 + Math.floor(Math.random() * 90);
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'local.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  await sleep(700);
  const browser = await chromium.launch();
  let bad = 0;
  try {
    for (const [name, width, height] of VIEWPORTS.filter(([n]) => !only || n === only)) {
      for (const scale of TEXT) {
        const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1200, reducedMotion: 'reduce' });
        const page = await ctx.newPage();
        await page.addInitScript((s) => {
          // Simulate a larger iOS text size: the page's root font size follows it.
          if (s !== 1) document.addEventListener('DOMContentLoaded', () => (document.documentElement.style.fontSize = `${s * 100}%`));
        }, scale);
        await page.goto(`http://localhost:${port}/web/`);
        await page.evaluate(() => {
          document.querySelector('#opt-seed').value = 'layout-1';
          document.querySelector('#btn-new').click();
        });
        // Lesson 1's bidding and partner call, with the coach's tip up: you can't choose a bid, or a card to
        // call, from a hand you can't see. (Phones held sideways still scroll here.)
        if (scale === 1 && height >= 590) {
          await page.evaluate(() => document.querySelector('#btn-guide').click());
          await page.click('#btn-lesson-start');
          await page.click('[data-key="bid:1D"]', { timeout: 15000 });
          await page.waitForFunction(() => document.querySelector('.seat-south .seat-bid') && document.querySelector('#bid-grid'), null, { timeout: 15000 });
          for (const stage of ['bidding', 'partner call']) {
            await page.evaluate(() => scrollTo(0, 0));
            await sleep(200);
            const m = await page.evaluate(() => ({ hand: Math.round(document.querySelector('#hand').getBoundingClientRect().bottom), vh: innerHeight, coach: !document.querySelector('#coach').hidden, bid: Math.round(Math.min(44, ...[...document.querySelectorAll('.bid-btn')].map((b) => b.getBoundingClientRect().height))) }));
            const fails = [];
            if (!m.coach) fails.push('no coach tip to measure with');
            if (m.hand > m.vh) fails.push(`hand ends at ${m.hand} > ${m.vh}`);
            if (m.bid < 40) fails.push(`bid buttons ${m.bid}px tall < 40`);
            // Every bid is one tap away, and calling a partner starts at the trump suit the coach talks about.
            if (stage === 'bidding') {
              await page.locator('[data-key="more-bids"]').click({ timeout: 1000 }).catch(() => {});
              if ((await page.locator('[data-key="bid:7NT"]').count()) !== 1) fails.push('7NT cannot be reached');
            } else if ((await page.getAttribute('[data-key="suit:D"]', 'aria-selected')) !== 'true') fails.push('the partner cards do not open on the trump suit');
            if (fails.length) bad++;
            console.log(`${fails.length ? 'FAIL' : 'ok  '} ${name} ${width}x${height} ${stage}${fails.length ? ': ' + fails.join('; ') : ''}`);
            if (stage === 'bidding') {
              await page.click('[data-key="bid:2D"]');
              await page.waitForSelector('#partner-cards', { timeout: 15000 });
            }
          }
          await page.reload(); // out of the lesson
          await page.evaluate(() => {
            document.querySelector('#opt-seed').value = 'layout-1';
            document.querySelector('#btn-new').click();
          });
        }
        // The first trick, then (at the two smaller text sizes) a late trick, 7 or more cards in.
        const stages = scale <= 1.25 ? [['first trick', 1], ['late trick', 7]] : [['first trick', 1]];
        for (const [stage, played] of stages) {
          try {
            await toMidTrick(page, played);
          } catch {
            bad++;
            console.log(`FAIL ${name} ${width}x${height} text ${scale * 100}% ${stage}: could not play to a mid-trick position`);
            break;
          }
          await page.evaluate(() => scrollTo(0, 0)); // as the player sees it: no scrolling
          await sleep(200);
          const m = await page.evaluate(() => {
            const r = (sel) => document.querySelector(sel).getBoundingClientRect();
            const cards = [...document.querySelectorAll('#hand .card')].map((c) => c.getBoundingClientRect());
            const strips = cards.map((c, i) => (i + 1 < cards.length ? cards[i + 1].left - c.left : c.width));
            const buttons = [...document.querySelectorAll('button')].filter((b) => b.offsetParent && !b.closest('.hand, .trick, .partner-cards, .bid-grid, dialog, .menu'));
            const small = buttons.map((b) => [b.id || b.textContent.trim().slice(0, 16), Math.round(b.getBoundingClientRect().height)]).filter(([, h]) => h < 44);
            return {
              handBottom: Math.round(r('#hand').bottom),
              trickTop: Math.round(r('#trick').top),
              vh: innerHeight,
              overflowX: document.documentElement.scrollWidth - innerWidth,
              minStrip: Math.round(Math.min(...strips)),
              small,
            };
          });
          const fails = [];
          // Everything must fit at the default text size. With larger text, short screens may scroll
          // (iOS does the same in its own apps), as may any screen at the 200% accessibility size, but nothing
          // may overflow sideways or shrink below tap size.
          const mustFit = scale === 1 || (height >= 800 && scale <= 1.5);
          if (mustFit && m.handBottom > m.vh) fails.push(`hand ends at ${m.handBottom} > ${m.vh}`);
          if (mustFit && m.trickTop < 0) fails.push(`trick starts at ${m.trickTop} (scrolled off the top)`);
          if (m.overflowX > 0) fails.push(`${m.overflowX}px sideways overflow`);
          if (m.minStrip < 24) fails.push(`card strip ${m.minStrip}px < 24`);
          if (m.small.length) fails.push(`buttons under 44px: ${m.small.map(([n, h]) => `${n}=${h}`).join(', ')}`);
          if (fails.length) bad++;
          console.log(`${fails.length ? 'FAIL' : 'ok  '} ${name} ${width}x${height} text ${scale * 100}% ${stage}${fails.length ? ': ' + fails.join('; ') : ''}`);

        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
    server.kill();
  }
  if (bad && !report) process.exit(1);
  console.log(bad ? `${bad} layout problems` : 'LAYOUT OK');
})();
