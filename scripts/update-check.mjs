// Browser check: a returning player gets the newest version (headless Chromium, real old builds from git).
//   node scripts/update-check.mjs           (needs the full git history)
// Each old build is installed as a player's browser would have it, then the site is switched to this
// working tree and the player comes back. Checked for each:
// - how many visits until the game, and the ladder, are the new version (at most two);
// - no page ever loads files from two versions (every file it's sent is compared with both builds);
// - a page already open keeps its hand and its own version's files while a second tab gets the new one;
// - "Update ready" in an old page still works, and the game still opens offline afterwards.
// Then from this version to the next: an untouched page updates itself on the same visit, and one
// being played is left alone (so is one at an online table: test/pwa.test.js).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const REPO = new URL('..', import.meta.url).pathname;
const OLD = [
  ['5 Dec (#53)', 'e6992bc'],
  ['17 Dec (#79)', 'cd6e007'],
  ['24 Dec (#88)', 'c62e151'],
  ['25 Dec (#94)', '017227e'],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, what) => {
  if (!cond) throw new Error(what);
};
async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

// ---------- builds ----------
const tmp = mkdtempSync(join(tmpdir(), 'fb-update-'));
const builds = {};
for (const [, sha] of OLD) {
  const dir = (builds[sha] = join(tmp, sha));
  mkdirSync(dir);
  execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['-C', REPO, 'archive', sha, 'web', 'engine'], { maxBuffer: 1 << 28 }) });
}
const copyTree = (name) => {
  const dir = (builds[name] = join(tmp, name));
  for (const d of ['web', 'engine', 'scripts']) cpSync(join(REPO, d), join(dir, d), { recursive: true });
  return dir;
};
copyTree('new');
const next = copyTree('next');
for (const f of ['web/index.html', 'web/ladder.html', 'web/style.css', 'web/app.js', 'web/ladder.js', 'engine/rules.js']) {
  appendFileSync(join(next, f), f.endsWith('.html') ? '<!-- next -->\n' : '/* next */\n');
}
execFileSync(process.execPath, [join(next, 'scripts/sw-version.mjs')]);

// ---------- a site that can be switched, with the live site's caching ----------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
function site(build) {
  const s = { build };
  s.server = createServer((req, res) => {
    let path = new URL(req.url, 'http://x').pathname;
    if (path === '/ladder') return res.writeHead(307, { location: '/web/ladder.html' }).end();
    if (path.endsWith('/')) path += 'index.html';
    const file = join(builds[s.build], path);
    if (path.startsWith('/api/') || path.includes('..') || !existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': /fonts|icons|art/.test(path) ? 'public, max-age=86400' : 'no-cache' });
    res.end(readFileSync(file));
  });
  return new Promise((r) => s.server.listen(0, () => ((s.base = `http://localhost:${s.server.address().port}`), r(s))));
}

const b = await chromium.launch();
/** Which builds a page's files could be from, given what it was sent: never none (that would be a mix). */
const matches = (files, among) => among.filter((n) => files.every(([path, body]) => existsSync(join(builds[n], path)) && readFileSync(join(builds[n], path)).equals(body)));
async function browser(s) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 760 } });
  const me = { ctx, errors: [] };
  me.tab = async () => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => me.errors.push(e.message));
    p.on('request', (r) => r.isNavigationRequest() && r.frame() === p.mainFrame() && (p.files = []));
    p.on('response', (r) => {
      const path = new URL(r.url()).pathname;
      if (r.status() !== 200 || !/^\/(web|engine)\//.test(path)) return;
      const files = p.files;
      files?.push(r.body().then((body) => [path.endsWith('/') ? `${path}index.html` : path, body], () => null));
    });
    /** The build this page is, from every file it was sent; fails on a mix. */
    p.version = async (among) => {
      const files = (await Promise.all(p.files)).filter(Boolean);
      ok(files.length > 8 || /ladder/.test(p.url()), `the page's files were seen (${files.length})`);
      // An old worker answers the ladder's address with the game (#88): the page is then index.html.
      const isGame = await p.evaluate(() => !!document.querySelector('#hand'));
      const seen = files.map(([f, body]) => [f.endsWith('ladder.html') && isGame ? '/web/index.html' : f, body]);
      const m = matches(seen, among);
      ok(m.length, `a page mixed files from ${among.join(' and ')}`);
      return m[0];
    };
    /** What the worker gives this page now, for files it already has: must still be its own version. */
    p.nowGiven = async (n) => {
      for (const f of ['app.js', 'style.css', '../engine/rules.js']) {
        const text = await p.evaluate((u) => fetch(u).then((r) => r.text()), f);
        ok(text === readFileSync(join(builds[n], 'web', f), 'utf8'), `an open ${n} page is given ${f} from another version`);
      }
    };
    return p;
  };
  me.p = await me.tab();
  return me;
}
const settled = (p) => p.evaluate(() => navigator.serviceWorker.ready.then(() => true));
const workerIs = (p, n) => p.evaluate(() => caches.keys()).then((k) => k.includes(/VERSION = '([^']+)'/.exec(readFileSync(join(builds[n], 'web/sw.js'), 'utf8'))[1]));
/** Resolves once build n's worker has taken over (it's active, nothing is installing or waiting). */
const tookOver = (p, n) => until(`${n} takes over`, async () => (await workerIs(p, n)) && (await p.evaluate(() => navigator.serviceWorker.getRegistration('/web/').then((r) => !!r?.active && r.active.state === 'activated' && !r.installing && !r.waiting))));
/** A browser that has played build n before, more than once. */
async function player(s) {
  const me = await browser(s);
  for (let i = 0; i < 2; i++) {
    await me.p.goto(`${s.base}/web/`);
    await settled(me.p);
    await sleep(300);
  }
  ok(await me.p.evaluate(() => !!navigator.serviceWorker.controller), 'the worker runs the page');
  return me;
}

const report = [];
async function fromOld(label, sha) {
  for (const [what, path] of [['game', '/web/'], ['ladder', '/ladder']]) {
    const s = await site(sha);
    const me = await player(s);
    s.build = 'new';
    let visits = 0;
    let waited = 0;
    for (let v = null; v !== 'new'; ) {
      ok(++visits <= 3, `${label}: the ${what} is still the old version after 3 visits`);
      await me.p.goto(s.base + path);
      await me.p.waitForLoadState('networkidle');
      const opened = Date.now();
      v = await me.p.version([sha, 'new']);
      // A visit lasts at least until the browser has looked for a new worker and installed it. (The browser
      // decides when to look, a second or so after a page opens; a shorter visit only puts it off.)
      if (v !== 'new') await tookOver(me.p, 'new').then(() => (waited = Math.max(waited, Date.now() - opened)));
    }
    ok(visits <= 2, `${label}: ${what} took ${visits} visits`);
    if (what === 'ladder') ok(await me.p.locator('#ladder-body').count(), `${label}: /ladder shows the ladder`);
    else {
      ok(await me.p.locator('#btn-quickmatch').count(), `${label}: the new menu is there`);
      await me.ctx.setOffline(true);
      s.server.closeAllConnections();
      await me.p.reload();
      ok((await me.p.version([sha, 'new'])) === 'new' && (await me.p.locator('#hand .card').count()) === 13, `${label}: opens and deals offline`);
      const kept = (await me.p.evaluate(() => caches.keys())).filter((k) => k.startsWith('fb-'));
      ok(kept.length === 1, `${label}: old caches gone once nobody uses them (${kept})`);
    }
    report.push(`${label}: ${what} is new on visit ${visits}${waited ? ` (the new worker took over ${(waited / 1000).toFixed(1)} s into the first)` : ''}`);
    ok(!me.errors.length, `${label}: page errors ${me.errors.join('; ')}`);
    await me.ctx.close();
    s.server.close();
  }

  // A hand being played in an old page when the new version arrives, and a second tab.
  const s = await site(sha);
  const me = await player(s);
  const hand = () => me.p.$$eval('#hand .card', (n) => n.map((c) => c.dataset.key).join());
  await me.p.click('#btn-guide-skip', { timeout: 500 }).catch(() => {});
  // A deal in which nobody is weak enough to call a wash, so the cards change only if the page does.
  await me.p.evaluate(() => {
    document.querySelector('#opt-seed').value = 'visit-0';
    document.querySelector('#btn-new').click();
  });
  await me.p.evaluate(() => (window.__mine = true));
  s.build = 'new';
  const cards = await hand();
  const other = await me.tab();
  await other.goto(`${s.base}/web/`);
  await tookOver(other, 'new');
  await other.goto(`${s.base}/web/`);
  await other.waitForLoadState('networkidle');
  ok((await other.version([sha, 'new'])) === 'new', `${label}: the second tab is new`);
  await sleep(500);
  ok((await me.p.evaluate(() => window.__mine)) && (await hand()) === cards, `${label}: the hand being played is untouched`);
  await me.p.nowGiven(sha);
  await other.nowGiven('new');
  // The old page's own "Update ready" (normally shown after a hand): the player asked, so it reloads.
  await Promise.all([me.p.waitForEvent('load', { timeout: 10000 }), me.p.evaluate(() => document.querySelector('#btn-update').click())]);
  await me.p.waitForLoadState('networkidle');
  ok((await me.p.version([sha, 'new'])) === 'new', `${label}: tapping Update ready gives the new version`);
  ok(!me.errors.length, `${label}: page errors ${me.errors.join('; ')}`);
  await me.ctx.close();
  s.server.close();
  console.log(`${label}: ok`);
}

async function fromNow() {
  // Untouched: the same visit updates itself. The ladder too.
  for (const path of ['/web/', '/ladder']) {
    const s = await site('new');
    const me = await player(s);
    s.build = 'next';
    await me.p.goto(s.base + path);
    await until(`${path} updates itself`, async () => {
      await me.p.waitForLoadState('networkidle').catch(() => {});
      return (await me.p.version(['new', 'next']).catch((e) => (/mixed/.test(e.message) ? Promise.reject(e) : null))) === 'next';
    });
    let loads = 0;
    me.p.on('load', () => loads++);
    await sleep(1500);
    ok(loads === 0, `${path}: and then stays put`);
    report.push(`from this version on: ${path === '/web/' ? 'game' : 'ladder'} is new on visit 1`);
    await me.ctx.close();
    s.server.close();
  }
  // Touched before the update lands: left alone, offered after the hand, new on the next visit.
  const s = await site('new');
  const me = await player(s);
  await me.p.reload();
  await me.p.click('#btn-guide-skip');
  await me.p.evaluate(() => (window.__mine = true));
  s.build = 'next';
  await me.p.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
  await tookOver(me.p, 'next');
  await sleep(800);
  ok(await me.p.evaluate(() => window.__mine), 'a page being played is not reloaded');
  ok(await me.p.isHidden('#btn-update'), 'nor told mid-hand');
  await me.p.nowGiven('new');
  await me.p.reload();
  await me.p.waitForLoadState('networkidle');
  ok((await me.p.version(['new', 'next'])) === 'next', 'a plain reload is the new version');
  ok(!me.errors.length, `page errors ${me.errors.join('; ')}`);
  await me.ctx.close();
  s.server.close();
  console.log('from this version on: ok');
}

let failed = false;
const only = process.argv[2];
const jobs = [...OLD.map(([l, sha]) => [l, () => fromOld(l, sha)]), ['now', fromNow]].filter(([l]) => !only || l.startsWith(only));
await Promise.all(jobs.map(([l, f]) => f().catch((e) => ((failed = true), console.error(`FAIL ${l}: ${e.message.split('\n')[0]}`)))));
console.log(report.sort().join('\n'));
if (!failed) console.log('UPDATE OK');
await b.close();
rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
