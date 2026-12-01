// Screenshots for the visual-direction proposal (design/DIRECTIONS.md). Not part of `npm test`.
//   node design/shoot.cjs                 → every direction, plus the current look
//   node design/shoot.cjs kopitiam        → one direction
// Each direction is a stylesheet layered over web/style.css. Its art files (design/directions/art/*.svg)
// are inlined as data URIs, so nothing loads from outside the page.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, 'directions');
const OUT = path.join(__dirname, 'shots');
const ALL = ['current', 'kopitiam', 'shophouse', 'voiddeck'];
const SIZES = [
  { tag: '390', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
  { tag: '1280', viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
];
const SEED = 'design-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cssFor(name) {
  if (name === 'current') return '';
  let css = fs.readFileSync(path.join(DIR, `${name}.css`), 'utf8');
  return css.replace(/url\(["']?art\/([\w.-]+\.svg)["']?\)/g, (_, f) => {
    const svg = fs.readFileSync(path.join(DIR, 'art', f), 'utf8');
    return `url("data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}")`;
  });
}

async function setup(page, base, name, opts = {}) {
  await page.goto(base + '/web/');
  const css = cssFor(name);
  if (css) await page.addStyleTag({ content: css });
  await page.evaluate(([n, chatter]) => {
    document.documentElement.dataset.direction = n;
    if (chatter) document.documentElement.dataset.chatter = 'on';
  }, [name, !!opts.chatter]);
  // The Rules panel is collapsed; set its fields directly, then deal.
  await page.evaluate(([humans, seed]) => {
    document.querySelector('#opt-humans').value = humans;
    document.querySelector('#opt-seed').value = seed;
  }, [opts.humans || '1', SEED]);
  await page.click('#btn-new');
}

// Mock of the optional Singlish table-talk (off by default). Purely visual for the proposal.
async function addChatter(page, text) {
  await page.evaluate((t) => {
    const seat = document.querySelector('.seat-west');
    const b = document.createElement('div');
    b.className = 'chatter';
    b.textContent = t;
    seat.append(b);
  }, text);
}

async function shotBidding(page, file) {
  await page.waitForSelector('#bid-grid .bid-btn:not([aria-disabled])', { timeout: 15000 });
  await sleep(300);
  await page.screenshot({ path: file, fullPage: true, type: 'jpeg', quality: 86 });
}

/** Win the auction cheaply, call a partner, then play until the table shows a part-played trick on our turn. */
async function shotTable(page, file, chatter) {
  const deadline = Date.now() + 60000;
  let tricksSeen = 0;
  while (Date.now() < deadline) {
    const bid = page.locator('#bid-grid .bid-btn:not([aria-disabled])');
    if (await bid.count()) {
      const hi = await page.locator('.seat-bid').count();
      // Bid once, then pass, so the auction ends quickly.
      if (!hi || !(await page.locator('.seat-south .seat-bid').count())) await bid.first().click().catch(() => {});
      else await page.locator('.panel-actions button', { hasText: /^Pass$/ }).click().catch(() => {});
      await sleep(150);
      continue;
    }
    const call = page.locator('.partner-cards button.card:not([aria-disabled=true])');
    if (await call.count()) {
      await call.first().click().catch(() => {});
      await sleep(150);
      continue;
    }
    const card = page.locator('#hand.your-turn button.card:not([aria-disabled=true])');
    if (await card.count()) {
      const onTable = await page.locator('.slot .card').count();
      tricksSeen = await page.evaluate(() => 13 - document.querySelectorAll('#hand .card').length);
      if (tricksSeen >= 3 && onTable >= 2) {
        if (chatter) await addChatter(page, chatter);
        await sleep(250);
        await page.screenshot({ path: file, fullPage: true, type: 'jpeg', quality: 86 });
        return;
      }
      await card.first().click().catch(() => {});
    }
    await sleep(120);
  }
  throw new Error('never reached a mid-trick position');
}

async function shotHandoff(page, file) {
  await page.waitForSelector('#handoff:not([hidden])', { timeout: 15000 });
  await sleep(300);
  await page.screenshot({ path: file, fullPage: false, type: 'jpeg', quality: 86 });
}

(async () => {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
  const port = 8900 + Math.floor(Math.random() * 90);
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'local.js')], {
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  const base = `http://localhost:${port}`;
  await sleep(600);
  const browser = await chromium.launch();
  const errors = [];
  try {
    for (const name of names) {
      const chatter = { kopitiam: 'Wah, trump already ah?', voiddeck: 'Steady lah, partner.' }[name];
      for (const s of SIZES) {
        const ctx = await browser.newContext({ viewport: s.viewport, deviceScaleFactor: s.deviceScaleFactor, reducedMotion: 'reduce' });
        const page = await ctx.newPage();
        page.on('pageerror', (e) => errors.push(`${name}/${s.tag}: ${e.message}`));
        const f = (state) => path.join(OUT, `${name}-${state}-${s.tag}.jpg`);
        await setup(page, base, name);
        await shotBidding(page, f('bidding'));
        await shotTable(page, f('table'), chatter);
        await setup(page, base, name, { humans: '2' });
        await shotHandoff(page, f('handoff'));
        await ctx.close();
        console.log('shot', name, s.tag);
      }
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
