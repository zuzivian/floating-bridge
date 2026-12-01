// Wrap OpenType fonts as WOFF 1.0 (zlib per table), with no dependencies.
//   node scripts/make-woff.mjs <in.otf> <out.woff> [...more pairs]
// Also used by scripts/subset-font.mjs, which makes the bundled web/fonts/*.woff.
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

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

const args = import.meta.url === `file://${process.argv[1]}` ? process.argv.slice(2) : [];
for (let i = 0; i < args.length; i += 2) {
  const out = toWoff(readFileSync(args[i]));
  writeFileSync(args[i + 1], out);
  console.log(args[i + 1], out.length);
}
