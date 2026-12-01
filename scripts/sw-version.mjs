// Set VERSION in web/sw.js to a hash of every file it precaches.   node scripts/sw-version.mjs
// Run after changing anything under web/ or engine/. test/pwa.test.js fails while it's stale,
// so an installed app can never keep serving old files under an unchanged version.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));

export function shellVersion() {
  const sw = readFileSync(join(WEB, 'sw.js'), 'utf8');
  const list = /const ASSETS = \[([\s\S]*?)\];/.exec(sw)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  const h = createHash('sha256');
  for (const a of list.filter((a) => a !== './').sort()) {
    h.update(a + '\0');
    h.update(readFileSync(join(WEB, a)));
  }
  return `fb-${h.digest('hex').slice(0, 10)}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = join(WEB, 'sw.js');
  const v = shellVersion();
  writeFileSync(file, readFileSync(file, 'utf8').replace(/const VERSION = '[^']*';/, `const VERSION = '${v}';`));
  console.log('web/sw.js VERSION =', v);
}
