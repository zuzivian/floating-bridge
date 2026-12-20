// Builds the static web front for Vercel: copies exactly what the browser loads into dist/.
//   node scripts/build-site.mjs [outDir=dist]
// That's the root redirect (index.html), web/ and engine/ (web/ imports ../engine/*.js), at the same
// paths as in the repo, so relative imports, the service worker's scope (/web/) and its ASSETS list
// work unchanged. Nothing else is published: no server/, test/, scripts/, docs or notes. No
// dependencies and no network, so Vercel needs no install step.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, process.argv[2] || 'dist');

// The browser-facing folders, as server/local.js serves them, plus the root redirect.
export const PUBLISHED = ['index.html', 'web', 'engine'];
// Never published even inside those folders (local-only or generated files).
const SKIP = [/\.DS_Store$/, /^engine\/bots\.baseline\.js$/, /\.log$/];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
let files = 0;
const copy = (rel) => {
  const src = join(root, rel);
  if (statSync(src).isDirectory()) return readdirSync(src).forEach((f) => copy(join(rel, f)));
  if (SKIP.some((re) => re.test(rel.split('\\').join('/')))) return;
  mkdirSync(dirname(join(out, rel)), { recursive: true });
  cpSync(src, join(out, rel));
  files++;
};
for (const p of PUBLISHED) {
  if (!existsSync(join(root, p))) throw new Error(`missing ${p}`);
  copy(p);
}
console.log(`site built: ${files} files in ${relative(root, out) || '.'}/`);
