// The installable web app: manifest, icons, iOS launch screens, the service worker and the install hint.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';

import { shouldShowInstallHint, shouldKeepAwake } from '../web/install.js';
import { shellVersion } from '../scripts/sw-version.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'web');
const html = readFileSync(join(WEB, 'index.html'), 'utf8');

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file) {
  const b = readFileSync(file);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', `${file} is a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

/** Load web/sw.js in a sandbox with fake caches and fetch, and capture its event handlers. */
function loadWorker({ online = true, origin = 'https://bridge.example' } = {}) {
  const store = new Map(); // cacheName -> Map(url -> body)
  const handlers = {};
  const fetched = [];
  const abs = (u) => new URL(typeof u === 'string' ? u : u.url, `${origin}/web/sw.js`).href;
  const cacheApi = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      addAll: async (urls) => urls.forEach((u) => m.set(abs(u).split('?')[0], `body:${abs(u)}`)),
      put: async (req, res) => m.set(abs(req).split('?')[0], res.body),
      match: async (req) => m.get(abs(req).split('?')[0]),
    };
  };
  const caches = {
    open: async (n) => cacheApi(n),
    keys: async () => [...store.keys()],
    delete: async (n) => store.delete(n),
  };
  const fetch = async (req) => {
    fetched.push(abs(req));
    if (!online) throw new TypeError('offline');
    return { ok: true, body: `net:${abs(req)}`, clone() { return this; } };
  };
  const calls = { skipWaiting: 0 };
  const self = {
    location: new URL(`${origin}/web/sw.js`),
    addEventListener: (type, fn) => (handlers[type] = fn),
    skipWaiting: async () => void calls.skipWaiting++,
    clients: { claim: async () => {} },
  };
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(join(WEB, 'sw.js'), 'utf8'), { self, caches, fetch, URL, Promise, module });
  const run = async (type, extra = {}) => {
    const waits = [];
    let response;
    const event = { ...extra, waitUntil: (p) => waits.push(p), respondWith: (p) => (response = p) };
    handlers[type](event);
    await Promise.all(waits);
    return { responded: response !== undefined, response: await response };
  };
  return { api: module.exports, store, fetched, run, caches, calls };
}

const req = (url, { method = 'GET', mode = 'cors' } = {}) => ({ url, method, mode });

describe('manifest and icons', () => {
  const manifest = JSON.parse(readFileSync(join(WEB, 'manifest.webmanifest'), 'utf8'));

  test('the page links the manifest, icons and theme colour', () => {
    assert.match(html, /<link rel="manifest" href="manifest.webmanifest">/);
    assert.match(html, /<link rel="apple-touch-icon" href="icons\/icon-180.png">/);
    assert.match(html, /viewport-fit=cover/);
    const theme = /<meta name="theme-color" content="([^"]+)">/.exec(html)[1];
    assert.equal(manifest.theme_color, theme);
    assert.equal(manifest.background_color, theme);
  });

  test('standalone, scoped to the app folder, starting at the table', () => {
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, './');
    assert.equal(manifest.scope, './');
    assert.ok(manifest.name && manifest.short_name.length <= 12);
  });

  test('every icon exists at its stated size, including a maskable 512', () => {
    for (const icon of manifest.icons) {
      const [w, h] = pngSize(join(WEB, icon.src));
      assert.equal(`${w}x${h}`, icon.sizes, icon.src);
    }
    assert.ok(manifest.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
    assert.deepEqual(pngSize(join(WEB, 'icons/icon-180.png')), [180, 180]);
  });

  test('each iOS launch screen matches its media query', () => {
    const links = [...html.matchAll(/<link rel="apple-touch-startup-image" href="([^"]+)" media="\(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d)\)/g)];
    assert.ok(links.length >= 6);
    for (const [, href, w, h, d] of links) assert.deepEqual(pngSize(join(WEB, href)), [w * d, h * d], href);
  });
});

describe('service worker', () => {
  const { api } = loadWorker();

  test('precaches exactly the app shell: every page asset, every engine module, nothing missing', () => {
    for (const a of api.ASSETS) if (a !== './') assert.ok(existsSync(join(WEB, a)), `${a} exists`);
    const engine = readdirSync(join(ROOT, 'engine')).filter((f) => f.endsWith('.js')).map((f) => `../engine/${f}`);
    for (const e of engine) assert.ok(api.ASSETS.includes(e), `${e} is precached`);
    for (const f of readdirSync(WEB).filter((f) => /\.(js|css|html|webmanifest)$/.test(f) && f !== 'sw.js')) {
      assert.ok(api.ASSETS.includes(f), `${f} is precached`);
    }
    // Every local file the page and stylesheet reference is cached too.
    const css = readFileSync(join(WEB, 'style.css'), 'utf8');
    for (const [, u] of css.matchAll(/url\('([^']+)'\)/g)) assert.ok(api.ASSETS.includes(u), `${u} (style.css) is precached`);
    // Launch screens are fetched by iOS only when adding to the home screen; don't make every visitor download them.
    assert.ok(!api.ASSETS.some((a) => a.includes('launch-')));
  });

  test('routing decision: cache only same-origin GETs outside /api/', () => {
    assert.equal(api.cacheable(req('https://floating-bridge-rooms.example.workers.dev/api/rooms/ABCDE')), false);
    assert.equal(api.cacheable(req('https://bridge.example/api/rooms', { method: 'POST' })), false);
    assert.equal(api.cacheable(req('https://bridge.example/api/rooms/ABCDE')), false);
    assert.equal(api.cacheable(req('https://bridge.example/web/app.js', { method: 'POST' })), false);
    assert.equal(api.cacheable(req('https://bridge.example/web/app.js')), true);
    assert.equal(api.cacheable(req('https://bridge.example/engine/rules.js')), true);
  });

  test('fonts stay within a 250 KB budget, as WOFF2', () => {
    const files = readdirSync(join(WEB, 'fonts')).filter((f) => /\.(woff2?|otf|ttf)$/.test(f));
    const total = files.reduce((n, f) => n + readFileSync(join(WEB, 'fonts', f)).length, 0);
    assert.ok(total <= 250 * 1024, `web/fonts is ${Math.round(total / 1024)} KB; the budget is 250 KB (see scripts/subset-font.mjs)`);
    for (const f of files) assert.equal(readFileSync(join(WEB, 'fonts', f)).toString('latin1', 0, 4), 'wOF2', `${f} is WOFF2`);
    for (const f of files) assert.ok(api.ASSETS.includes(`fonts/${f}`), `${f} is precached`);
  });

  test('VERSION is the hash of the precached files (run scripts/sw-version.mjs after changing them)', () => {
    assert.equal(api.VERSION, shellVersion(), 'web/sw.js VERSION is stale: run `node scripts/sw-version.mjs`');
  });

  test('install caches the shell and waits; only the player\'s "update" message activates it', async () => {
    const w = loadWorker();
    await w.run('install');
    const cache = w.store.get(w.api.VERSION);
    assert.ok(cache.has('https://bridge.example/web/app.js'));
    assert.ok(cache.has('https://bridge.example/engine/rules.js'));
    assert.equal(w.calls.skipWaiting, 0, 'no automatic takeover (it could reload mid-hand)');
    for (const data of ['SKIP_WAITING', { type: 'something else' }, null, undefined]) await w.run('message', { data });
    assert.equal(w.calls.skipWaiting, 0, 'only { type: "SKIP_WAITING" } activates');
    await w.run('message', { data: { type: 'SKIP_WAITING' } });
    assert.equal(w.calls.skipWaiting, 1);
  });

  test('activate drops older versions of our cache only', async () => {
    const w = loadWorker();
    w.store.set('fb-old', new Map());
    w.store.set('someone-else', new Map());
    await w.run('install');
    await w.run('activate');
    assert.deepEqual([...w.store.keys()].sort(), [w.api.VERSION, 'someone-else'].sort());
  });

  test('offline: pages (any ?room=…) and modules come from the cache, so bots still play', async () => {
    const w = loadWorker({ online: false });
    await w.run('install');
    const page = await w.run('fetch', { request: req('https://bridge.example/web/?room=ABCDE', { mode: 'navigate' }) });
    assert.equal(page.response, 'body:https://bridge.example/web/index.html');
    const mod = await w.run('fetch', { request: req('https://bridge.example/engine/bots.js') });
    assert.equal(mod.response, 'body:https://bridge.example/engine/bots.js');
    assert.equal(w.fetched.length, 0);
  });

  test('the ladder page is itself, not the game, once the worker is running', async () => {
    const w = loadWorker({ online: false });
    await w.run('install');
    for (const q of ['', '?utm=x']) {
      const page = await w.run('fetch', { request: req(`https://bridge.example/web/ladder.html${q}`, { mode: 'navigate' }) });
      assert.equal(page.response, 'body:https://bridge.example/web/ladder.html');
    }
    assert.equal(w.fetched.length, 0);
  });

  test('a version serves only its own files: never another version\'s cache', async () => {
    const w = loadWorker();
    w.store.set('fb-old', new Map([['https://bridge.example/web/app.js', 'OLD']]));
    const out = await w.run('fetch', { request: req('https://bridge.example/web/app.js') });
    assert.notEqual(out.response, 'OLD');
    assert.equal(out.response.body, 'net:https://bridge.example/web/app.js', 'not yet cached: from the network');
  });

  test('room-server and API requests are left to the network, untouched', async () => {
    const w = loadWorker();
    await w.run('install');
    for (const r of [
      req('https://rooms.example.workers.dev/api/rooms', { method: 'POST' }),
      req('https://rooms.example.workers.dev/api/rooms/ABCDE'),
      req('https://rooms.example.workers.dev/api/rooms/ABCDE/ws'),
      req('https://bridge.example/api/rooms/ABCDE'),
      req('https://bridge.example/api/rooms/ABCDE/ws'),
      req('https://bridge.example/api/rooms', { method: 'POST' }),
    ]) {
      const out = await w.run('fetch', { request: r });
      assert.equal(out.responded, false, `${r.method} ${r.url} not intercepted`);
    }
    assert.equal(w.fetched.length, 0);
  });

  test('the deployed room server is cross-origin, so the worker can never cache it', () => {
    const cfg = readFileSync(join(WEB, 'config.js'), 'utf8');
    const url = /DEPLOYED_ROOM_SERVER = '([^']+)'/.exec(cfg)[1];
    assert.notEqual(new URL(url).origin, 'https://bridge.natwong.dev');
    assert.equal(api.cacheable(req(`${url}/api/rooms/ABCDE`)), false);
    assert.equal(api.cacheable(req(`${url}/anything`)), false);
  });
});

describe('install hint', () => {
  const iPhoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const iPhoneChrome = iPhoneSafari.replace('Version/18.1', 'CriOS/131.0.0.0');
  const macSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

  test('shown in iPhone Safari, and iPad Safari (which reports as a Mac with touch)', () => {
    assert.equal(shouldShowInstallHint({ userAgent: iPhoneSafari }), true);
    assert.equal(shouldShowInstallHint({ userAgent: macSafari, platform: 'MacIntel', maxTouchPoints: 5 }), true);
  });

  test('not shown once installed, once dismissed, on desktop, Android, or other iOS browsers', () => {
    assert.equal(shouldShowInstallHint({ userAgent: iPhoneSafari, standalone: true }), false);
    assert.equal(shouldShowInstallHint({ userAgent: iPhoneSafari, displayStandalone: true }), false);
    assert.equal(shouldShowInstallHint({ userAgent: iPhoneSafari, dismissed: true }), false);
    assert.equal(shouldShowInstallHint({ userAgent: macSafari, platform: 'MacIntel', maxTouchPoints: 0 }), false);
    assert.equal(shouldShowInstallHint({ userAgent: android }), false);
    assert.equal(shouldShowInstallHint({ userAgent: iPhoneChrome }), false);
  });
});

describe('screen wake lock', () => {
  test('kept awake while a hand is in play, and on the hot-seat hand-over screen', () => {
    for (const phase of ['bidding', 'partner', 'play']) assert.equal(shouldKeepAwake({ phase, visible: true }), true, phase);
    assert.equal(shouldKeepAwake({ phase: null, handoff: true, visible: true }), true);
  });

  test('released between hands, before any deal, and whenever the app is hidden', () => {
    assert.equal(shouldKeepAwake({ phase: 'done', visible: true }), false);
    assert.equal(shouldKeepAwake({ phase: null, visible: true }), false);
    assert.equal(shouldKeepAwake({ phase: 'play', visible: false }), false);
    assert.equal(shouldKeepAwake({ phase: null, handoff: true, visible: false }), false);
  });
});
