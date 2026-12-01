// Wrap OpenType fonts as WOFF 1.0 (zlib per table), with no dependencies.
//   node scripts/make-woff.mjs <in.otf> <out.woff> [...more pairs]
// Also used by scripts/subset-font.mjs, which makes the bundled web/fonts/*.woff.
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, brotliCompressSync, constants as zc } from 'node:zlib';

export function toWoff(sfnt) {
  const flavor = sfnt.readUInt32BE(0);
  const numTables = sfnt.readUInt16BE(4);
  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const p = 12 + i * 16;
    const tag = sfnt.readUInt32BE(p);
    const checksum = sfnt.readUInt32BE(p + 4);
    const offset = sfnt.readUInt32BE(p + 8);
    const length = sfnt.readUInt32BE(p + 12);
    const data = sfnt.subarray(offset, offset + length);
    const z = deflateSync(data, { level: 9 });
    tables.push({ tag, checksum, length, data: z.length < length ? z : data });
  }
  const pad4 = (n) => (n + 3) & ~3;
  const headerLen = 44 + numTables * 20;
  let total = headerLen;
  for (const t of tables) total += pad4(t.data.length);
  const out = Buffer.alloc(total);
  out.writeUInt32BE(0x774f4646, 0); // 'wOFF'
  out.writeUInt32BE(flavor, 4);
  out.writeUInt32BE(total, 8);
  out.writeUInt16BE(numTables, 12);
  out.writeUInt16BE(0, 14);
  let sfntSize = 12 + numTables * 16;
  for (const t of tables) sfntSize += pad4(t.length);
  out.writeUInt32BE(sfntSize, 16);
  out.writeUInt16BE(1, 20); // version
  // metadata and private blocks: none (fields stay 0)
  let off = headerLen;
  tables.forEach((t, i) => {
    const p = 44 + i * 20;
    out.writeUInt32BE(t.tag, p);
    out.writeUInt32BE(off, p + 4);
    out.writeUInt32BE(t.data.length, p + 8);
    out.writeUInt32BE(t.length, p + 12);
    out.writeUInt32BE(t.checksum, p + 16);
    t.data.copy(out, off);
    off += pad4(t.data.length);
  });
  return out;
}

// WOFF 2.0 with the null transform for every table, which is what CFF-flavoured fonts use (there is
// no glyf/loca to transform). Tables are concatenated in directory order and Brotli-compressed as one
// stream, as the spec requires.
const KNOWN = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT',
  'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT',
  'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty',
  'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

function base128(n) {
  const bytes = [n & 0x7f];
  for (n = Math.floor(n / 128); n > 0; n = Math.floor(n / 128)) bytes.unshift(0x80 | (n & 0x7f));
  return Buffer.from(bytes);
}

export function toWoff2(sfnt) {
  const flavor = sfnt.readUInt32BE(0);
  if (flavor !== 0x4f54544f) throw new Error('only CFF-flavoured (OTTO) fonts are supported');
  const n = sfnt.readUInt16BE(4);
  const tables = [];
  for (let i = 0; i < n; i++) {
    const p = 12 + i * 16;
    const tag = sfnt.toString('latin1', p, p + 4);
    const off = sfnt.readUInt32BE(p + 8);
    tables.push({ tag, data: sfnt.subarray(off, off + sfnt.readUInt32BE(p + 12)) });
  }
  tables.sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const dir = Buffer.concat(
    tables.map((t) => {
      const k = KNOWN.indexOf(t.tag);
      const head = k >= 0 ? Buffer.from([k]) : Buffer.concat([Buffer.from([63]), Buffer.from(t.tag, 'latin1')]);
      return Buffer.concat([head, base128(t.data.length)]); // transform version 0 = null for non-glyf tables
    }),
  );
  const stream = Buffer.concat(tables.map((t) => t.data));
  const compressed = brotliCompressSync(stream, {
    params: { [zc.BROTLI_PARAM_QUALITY]: 11, [zc.BROTLI_PARAM_LGWIN]: 24, [zc.BROTLI_PARAM_SIZE_HINT]: stream.length, [zc.BROTLI_PARAM_MODE]: zc.BROTLI_MODE_FONT },
  });
  const pad4 = (x) => (x + 3) & ~3;
  const length = pad4(48 + dir.length + compressed.length);
  const out = Buffer.alloc(length);
  out.writeUInt32BE(0x774f4632, 0); // 'wOF2'
  out.writeUInt32BE(flavor, 4);
  out.writeUInt32BE(length, 8);
  out.writeUInt16BE(n, 12);
  out.writeUInt32BE(12 + 16 * n + tables.reduce((a, t) => a + pad4(t.data.length), 0), 16); // totalSfntSize
  out.writeUInt32BE(compressed.length, 20);
  out.writeUInt16BE(1, 24); // version 1.0
  dir.copy(out, 48);
  compressed.copy(out, 48 + dir.length);
  return out;
}

const args = import.meta.url === `file://${process.argv[1]}` ? process.argv.slice(2) : [];
for (let i = 0; i < args.length; i += 2) {
  const out = toWoff(readFileSync(args[i]));
  writeFileSync(args[i + 1], out);
  console.log(args[i + 1], out.length);
}
