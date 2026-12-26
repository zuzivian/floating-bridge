// The Vercel build (vercel.json + scripts/build-site.mjs) publishes exactly the browser files.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));

const walk = (dir, base = dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p, base) : [p.slice(base.length + 1).split('\\').join('/')];
  });

describe('static site build (Vercel)', () => {
  const out = mkdtempSync(join(tmpdir(), 'fb-site-'));
  execFileSync(process.execPath, [join(root, 'scripts/build-site.mjs'), out], { cwd: root });
  const files = walk(out);

  test('vercel.json builds with the script, into dist, with no framework', () => {
    assert.equal(vercel.buildCommand, 'node scripts/build-site.mjs dist');
    assert.equal(vercel.outputDirectory, 'dist');
    assert.equal(vercel.framework, null);
  });

  test('publishes the root redirect, the game, the ladder and the lessons', () => {
    for (const f of ['index.html', 'web/index.html', 'web/ladder.html', 'web/lessons.js', 'web/sw.js', 'web/manifest.webmanifest', 'engine/rules.js']) assert.ok(files.includes(f), f);
  });

  test('every file the service worker precaches is published at the same path', () => {
    const sw = readFileSync(join(root, 'web/sw.js'), 'utf8');
    const assets = JSON.parse(sw.match(/const ASSETS = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
    for (const a of assets) {
      const p = a === './' ? 'web/index.html' : posix.normalize(posix.join('web', a));
      assert.ok(existsSync(join(out, p)), `${a} → ${p}`);
    }
  });

  // Follow Vercel's own rules for a request: a trailingSlash setting redirects first, then `redirects`. With
  // trailingSlash false, /web/ went to /web, which our redirect sent back to /web/, for ever. A browser with
  // an old saved copy never noticed, but new visitors got nothing and no update could install.
  function visit(path, cfg = vercel) {
    for (let hops = 0; hops < 10; hops++) {
      let to = null;
      if (cfg.trailingSlash === false && path !== '/' && path.endsWith('/')) to = path.slice(0, -1);
      else if (cfg.trailingSlash === true && !path.endsWith('/') && !posix.extname(path)) to = `${path}/`;
      else to = cfg.redirects.find((r) => r.source === path)?.destination ?? null;
      if (to === null) return path;
      path = to;
    }
    return 'loop';
  }

  test('every way in, and every file the worker installs, arrives without a redirect loop', () => {
    assert.equal(visit('/'), '/web/');
    assert.equal(visit('/web'), '/web/');
    assert.equal(visit('/web/'), '/web/');
    assert.equal(visit('/ladder'), '/web/ladder.html');
    assert.equal(visit('/web/', { ...vercel, trailingSlash: false }), 'loop', 'the check sees the loop we had');
    const sw = readFileSync(join(root, 'web/sw.js'), 'utf8');
    const assets = JSON.parse(sw.match(/const ASSETS = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
    for (const a of [...assets, 'sw.js']) {
      const path = posix.join('/web/', a);
      assert.equal(visit(path), path, `${path} is served directly`);
    }
  });

  test('nothing else: no server, tests, scripts, notes or config', () => {
    const extra = files.filter((f) => !(f === 'index.html' || f.startsWith('web/') || f.startsWith('engine/')));
    assert.deepEqual(extra, []);
    assert.ok(!files.some((f) => /\.md$|wrangler|\.env|\.test\.js$/.test(f)), 'no docs, secrets or tests');
  });

  test('the service worker is never cached stale; no secrets or IDs in vercel.json', () => {
    const sw = vercel.headers.find((h) => h.source === '/web/sw.js');
    assert.equal(sw.headers.find((x) => x.key === 'Cache-Control').value, 'no-cache');
    assert.doesNotMatch(JSON.stringify(vercel), /token|secret|prj_|team_|orgId|projectId/i);
  });

  test('parity with the old deploy: / → /web/, and the old security headers', () => {
    assert.ok(vercel.redirects.some((r) => r.source === '/' && r.destination === '/web/' && r.permanent === false));
    const all = Object.fromEntries(vercel.headers.find((h) => h.source === '/(.*)').headers.map((x) => [x.key, x.value]));
    assert.equal(all['Referrer-Policy'], 'no-referrer');
    assert.equal(all['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()');
    assert.equal(all['Strict-Transport-Security'], 'max-age=31536000');
    assert.equal(all['X-Content-Type-Options'], 'nosniff');
  });

  test('cleanup', () => rmSync(out, { recursive: true, force: true }));
});
