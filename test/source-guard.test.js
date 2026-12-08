// Cheap guards over the source itself, so `npm test` catches what no unit test would:
// - every script in web/, engine/, server/ and scripts/ parses (`node --check`). Nothing imports
//   web/app.js under node, so a syntax error there used to pass npm test and show up only in a browser.
// - no tracked text file holds a leftover merge-conflict marker.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const SCRIPT_DIRS = ['web', 'engine', 'server', 'scripts'];
const scripts = SCRIPT_DIRS.flatMap((d) =>
  readdirSync(join(root, d))
    .filter((f) => /\.(m|c)?js$/.test(f))
    .map((f) => join(d, f)),
);

/** Lines that look like a conflict marker: 7 of <, = or > at the start of a line (and | for diff3). */
export function conflictLines(text) {
  return text.split('\n').flatMap((line, i) => (/^(<{7}|={7}|>{7}|\|{7})( |$)/.test(line) ? [i + 1] : []));
}

describe('source guards', () => {
  test(`every script parses (${scripts.length} files in ${SCRIPT_DIRS.join(', ')})`, () => {
    assert.ok(scripts.includes('web/app.js') && scripts.length > 20, 'found the scripts');
    const broken = [];
    for (const f of scripts) {
      try {
        execFileSync(process.execPath, ['--check', join(root, f)], { stdio: 'pipe' });
      } catch (e) {
        broken.push(`${f}: ${String(e.stderr).split('\n').find((l) => /Error/.test(l)) || 'does not parse'}`);
      }
    }
    assert.deepEqual(broken, [], `scripts that don't parse:\n${broken.join('\n')}`);
  });

  test('no tracked file holds a merge-conflict marker', () => {
    const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
    const found = [];
    for (const f of files) {
      if (/\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|otf|pdf|zip)$/i.test(f)) continue;
      let text;
      try {
        text = readFileSync(join(root, f), 'utf8');
      } catch {
        continue; // deleted in the working tree
      }
      const lines = conflictLines(text);
      if (lines.length) found.push(`${f}: line ${lines.join(', ')}`);
    }
    assert.deepEqual(found, [], `conflict markers left in:\n${found.join('\n')}`);
  });

  test('the marker check itself: catches all four markers, not ordinary text', () => {
    const marker = (c) => c.repeat(7);
    const sample = [`${marker('<')} HEAD`, 'ours', marker('|') + ' base', marker('='), 'theirs', `${marker('>')} branch`].join('\n');
    assert.deepEqual(conflictLines(sample), [1, 3, 4, 6]);
    assert.deepEqual(conflictLines('a <<<<<<< in the middle\n========== a markdown rule\n<<<<<<<<< eight'), []);
  });

  test('the parse check itself: a broken file fails node --check', () => {
    assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '--check'], { input: 'export const x = ;', stdio: 'pipe' }));
  });
});
