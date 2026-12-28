// The invite QR code (web/qr.js). Known values from the standard for the arithmetic, then a small reader,
// written separately here, that takes a finished symbol apart the way a scanner does (once it has found
// the grid): format bits, mask, zigzag, blocks, error check, then the text.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { qrEncode, qrPath, errorBytes, formatBits, versionBits } from '../web/qr.js';

// Powers of the field's generator, for checking blocks without the encoder's arithmetic.
const EXP = [];
for (let i = 0, x = 1; i < 255; i++, x = (x << 1) ^ (x & 128 ? 0x11d : 0)) EXP.push(x);
const LOG = new Array(256);
EXP.forEach((v, i) => (LOG[v] = i));
const syndrome = (block, k) => block.reduce((acc, b) => (acc ? EXP[(LOG[acc] + k) % 255] : 0) ^ b, 0);

const EC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];

function read({ modules, size }) {
  const version = (size - 17) / 4;
  const at = (x, y) => (modules[y][x] ? 1 : 0);
  // Format bits, from the copy round the top left finder.
  const where = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const format = where.reduce((n, [x, y], i) => n | (at(x, y) << i), 0) ^ 0x5412;
  assert.equal(format >> 13, 0, 'level M');
  const mask = (format >> 10) & 7;
  const flips = [
    (x, y) => (x + y) % 2,
    (x, y) => y % 2,
    (x) => x % 3,
    (x, y) => (x + y) % 3,
    (x, y) => (((y / 2) | 0) + ((x / 3) | 0)) % 2,
    (x, y) => ((x * y) % 2) + ((x * y) % 3),
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2,
  ];
  // Which modules are function patterns.
  const centres = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]][version];
  const end = centres.at(-1);
  const reserved = (x, y) =>
    x === 6 ||
    y === 6 ||
    (x < 9 && (y < 9 || y >= size - 8)) ||
    (x >= size - 8 && y < 9) ||
    (version >= 7 && ((x >= size - 11 && y < 6) || (y >= size - 11 && x < 6))) ||
    centres.some((cx) => centres.some((cy) => Math.abs(x - cx) <= 2 && Math.abs(y - cy) <= 2 && !((cx === 6 && cy === 6) || (cx === 6 && cy === end) || (cx === end && cy === 6))));
  const bits = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let v = 0; v < size; v++) {
      const y = up ? size - 1 - v : v;
      for (const x of [right, right - 1]) if (!reserved(x, y)) bits.push(at(x, y) ^ (flips[mask](x, y) === 0 ? 1 : 0));
    }
  }
  const words = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) words.push(Number.parseInt(bits.slice(i, i + 8).join(''), 2));
  const n = BLOCKS[version];
  const dataTotal = words.length - EC[version] * n;
  const short = Math.floor(dataTotal / n);
  const sizes = Array.from({ length: n }, (_, i) => short + (i >= n - (dataTotal % n) ? 1 : 0));
  const blocks = sizes.map(() => []);
  let w = 0;
  for (let i = 0; i <= short; i++) for (let b = 0; b < n; b++) if (i < sizes[b]) blocks[b].push(words[w++]);
  const data = blocks.flat();
  for (let i = 0; i < EC[version]; i++) for (let b = 0; b < n; b++) blocks[b].push(words[w++]);
  for (const block of blocks) for (let k = 0; k < EC[version]; k++) assert.equal(syndrome(block, k), 0, 'every block passes its error check');
  const stream = data.map((b) => b.toString(2).padStart(8, '0')).join('');
  assert.equal(stream.slice(0, 4), '0100', 'byte mode');
  const count = version < 10 ? 8 : 16;
  const length = Number.parseInt(stream.slice(4, 4 + count), 2);
  const bytes = Array.from({ length }, (_, i) => Number.parseInt(stream.slice(4 + count + i * 8, 12 + count + i * 8), 2));
  return new TextDecoder().decode(new Uint8Array(bytes));
}

describe('QR code', () => {
  test('known values: error bytes, format bits, version bits', () => {
    // "HELLO WORLD" at 1-M, the usual worked example.
    assert.deepEqual(errorBytes([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
    assert.equal(formatBits(0).toString(2).padStart(15, '0'), '101010000010010');
    assert.equal(formatBits(5).toString(2).padStart(15, '0'), '100000011001110');
    assert.equal(versionBits(7).toString(2).padStart(18, '0'), '000111110010010100');
  });

  test('an invite link reads back, at the size a phone camera likes', () => {
    const link = 'https://bridge.natwong.dev/web/?room=K7QMZ';
    const q = qrEncode(link);
    assert.equal(q.version, 3);
    assert.equal(read(q), link);
  });

  test('every version from 1 to 10 reads back, full to the brim', () => {
    const capacity = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
    for (let v = 1; v <= 10; v++) {
      const text = 'https://x.y/?a='.padEnd(capacity[v], 'bridge0123').slice(0, capacity[v]);
      const q = qrEncode(text);
      assert.equal(q.version, v);
      assert.equal(read(q), text, `version ${v}`);
    }
    assert.throws(() => qrEncode('x'.repeat(214)), RangeError);
  });

  test('the three finder patterns, timing and the dark module are where scanners look', () => {
    const { modules: m, size } = qrEncode('floating bridge');
    for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      const rows = Array.from({ length: 7 }, (_, y) => m[oy + y].slice(ox, ox + 7).map((d) => (d ? 1 : 0)).join(''));
      assert.deepEqual(rows, ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']);
    }
    for (let i = 8; i < size - 8; i++) assert.equal(m[6][i], i % 2 === 0);
    assert.equal(m[size - 8][8], true);
  });

  test('the SVG path keeps a quiet zone and draws every dark module once', () => {
    const { modules, size } = qrEncode('K7QMZ');
    const { path, view } = qrPath('K7QMZ');
    assert.equal(view, size + 8);
    const drawn = [...path.matchAll(/M(\d+) (\d+)h(\d+)/g)].reduce((n, m) => n + Number(m[3]), 0);
    assert.equal(drawn, modules.flat().filter(Boolean).length);
    assert.ok([...path.matchAll(/M(\d+) (\d+)/g)].every((m) => Number(m[1]) >= 4 && Number(m[2]) >= 4));
  });
});
