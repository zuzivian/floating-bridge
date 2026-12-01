// Subset a CFF-flavoured OpenType font to the characters this site uses, then wrap it as WOFF2.
// No dependencies.   node scripts/subset-font.mjs <in.otf> <out.woff2>
//
// How it stays safe:
// - Glyph IDs never change. Unused glyphs keep their slot, with an empty outline, so GSUB, GPOS,
//   GDEF and hmtx all stay valid untouched.
// - "Used" is the kept characters' glyphs plus everything the browser's default GSUB features (ccmp,
//   locl, liga, calt…, and every lookup their contextual rules call) can turn them into: single,
//   multiple, alternate, ligature and reverse-chaining outputs, followed to a fixed point and ignoring
//   context, so it is a superset of what can actually appear.
// - The cmap only maps kept characters, so any other character falls back to the next font in the
//   CSS stack instead of rendering blank.
// scripts/check-font-subset.cjs renders sample text with the original and the subset and compares pixels.
import { readFileSync, writeFileSync } from 'node:fs';
import { toWoff2 } from './make-woff.mjs';

export const KEEP_RANGES = [
  [0x20, 0x7e], [0xa0, 0xff], // Basic Latin, Latin-1
  [0x131, 0x131], [0x141, 0x142], [0x152, 0x153], [0x160, 0x161], [0x178, 0x178], [0x17d, 0x17e], // ı Łł Œœ Šš Ÿ Žž
  // Other characters (other accented names, CJK…) fall back to the system font: still shown, just not in Inter.
  [0x2010, 0x2027], [0x2030, 0x203a], [0x2044, 0x2044], [0x20ac, 0x20ac], [0x2122, 0x2122],
  [0x2190, 0x2193], [0x2212, 0x2212], [0x2660, 0x2667], // arrows, minus, card suits
];
const keepCode = (u) => KEEP_RANGES.some(([a, b]) => u >= a && u <= b);

function readTables(font) {
  const n = font.readUInt16BE(4);
  const tables = [];
  for (let i = 0; i < n; i++) {
    const p = 12 + i * 16;
    const off = font.readUInt32BE(p + 8);
    const len = font.readUInt32BE(p + 12);
    tables.push({ tag: font.toString('latin1', p, p + 4), data: Buffer.from(font.subarray(off, off + len)) });
  }
  return { flavor: font.readUInt32BE(0), tables };
}

function writeSfnt(flavor, tables) {
  tables = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const n = tables.length;
  const pad4 = (x) => (x + 3) & ~3;
  let size = 12 + n * 16;
  for (const t of tables) size += pad4(t.data.length);
  const out = Buffer.alloc(size);
  out.writeUInt32BE(flavor, 0);
  out.writeUInt16BE(n, 4);
  const es = Math.floor(Math.log2(n));
  out.writeUInt16BE(2 ** es * 16, 6);
  out.writeUInt16BE(es, 8);
  out.writeUInt16BE(n * 16 - 2 ** es * 16, 10);
  let off = 12 + n * 16;
  tables.forEach((t, i) => {
    const p = 12 + i * 16;
    let sum = 0;
    const padded = Buffer.concat([t.data, Buffer.alloc(pad4(t.data.length) - t.data.length)]);
    for (let k = 0; k < padded.length; k += 4) sum = (sum + padded.readUInt32BE(k)) >>> 0;
    out.write(t.tag, p, 'latin1');
    out.writeUInt32BE(sum, p + 4);
    out.writeUInt32BE(off, p + 8);
    out.writeUInt32BE(t.data.length, p + 12);
    padded.copy(out, off);
    off += padded.length;
  });
  return out;
}

// ---------- cmap ----------

function readCmap(cmap) {
  const n = cmap.readUInt16BE(2);
  const map = new Map();
  for (let i = 0; i < n; i++) {
    const off = cmap.readUInt32BE(4 + i * 8 + 4);
    const fmt = cmap.readUInt16BE(off);
    if (fmt === 4) {
      const segX2 = cmap.readUInt16BE(off + 6);
      const ends = off + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ros = deltas + segX2;
      for (let s = 0; s < segX2 / 2; s++) {
        const end = cmap.readUInt16BE(ends + s * 2), start = cmap.readUInt16BE(starts + s * 2);
        const delta = cmap.readInt16BE(deltas + s * 2), ro = cmap.readUInt16BE(ros + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g;
          if (ro === 0) g = (c + delta) & 0xffff;
          else {
            g = cmap.readUInt16BE(ros + s * 2 + ro + (c - start) * 2);
            if (g) g = (g + delta) & 0xffff;
          }
          if (g) map.set(c, g);
        }
      }
    } else if (fmt === 12) {
      const groups = cmap.readUInt32BE(off + 12);
      for (let k = 0; k < groups; k++) {
        const p = off + 16 + k * 12;
        const a = cmap.readUInt32BE(p), b = cmap.readUInt32BE(p + 4), g0 = cmap.readUInt32BE(p + 8);
        for (let c = a; c <= b; c++) map.set(c, g0 + (c - a));
      }
    }
  }
  return map;
}

/** A cmap with one format-4 subtable (Windows Unicode BMP), for the kept characters only. */
function writeCmap(map) {
  const codes = [...map.keys()].filter((c) => c <= 0xfffe).sort((a, b) => a - b);
  const segs = [];
  for (const c of codes) {
    const g = map.get(c);
    const last = segs[segs.length - 1];
    if (last && c === last.end + 1 && g - c === last.delta) last.end = c;
    else segs.push({ start: c, end: c, delta: g - c });
  }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const segX2 = segs.length * 2;
  const len = 16 + segs.length * 8;
  const sub = Buffer.alloc(len);
  const es = Math.floor(Math.log2(segs.length));
  sub.writeUInt16BE(4, 0);
  sub.writeUInt16BE(len, 2);
  sub.writeUInt16BE(segX2, 6);
  sub.writeUInt16BE(2 ** es * 2, 8);
  sub.writeUInt16BE(es, 10);
  sub.writeUInt16BE(segX2 - 2 ** es * 2, 12);
  segs.forEach((s, i) => {
    sub.writeUInt16BE(s.end, 14 + i * 2);
    sub.writeUInt16BE(s.start, 16 + segX2 + i * 2);
    sub.writeInt16BE(((s.delta + 0x8000) & 0xffff) - 0x8000, 16 + segX2 * 2 + i * 2);
    sub.writeUInt16BE(0, 16 + segX2 * 3 + i * 2);
  });
  const head = Buffer.alloc(12);
  head.writeUInt16BE(0, 0);
  head.writeUInt16BE(1, 2);
  head.writeUInt16BE(3, 4);
  head.writeUInt16BE(1, 6);
  head.writeUInt32BE(12, 8);
  return Buffer.concat([head, sub]);
}

// ---------- GSUB closure ----------

function coverage(t, off) {
  const fmt = t.readUInt16BE(off);
  const out = [];
  if (fmt === 1) for (let i = 0, n = t.readUInt16BE(off + 2); i < n; i++) out.push(t.readUInt16BE(off + 4 + i * 2));
  else
    for (let i = 0, n = t.readUInt16BE(off + 2); i < n; i++) {
      const p = off + 4 + i * 6;
      for (let g = t.readUInt16BE(p); g <= t.readUInt16BE(p + 2); g++) out.push(g);
    }
  return out; // in coverage-index order
}

// Features a browser applies to Latin text without being asked. Nothing in style.css turns on others
// (no font-feature-settings or font-variant), so other features' outputs can go.
export const DEFAULT_FEATURES = ['ccmp', 'locl', 'rlig', 'liga', 'clig', 'calt', 'rclt'];

/** Lookup indices reached from the default features, including lookups that contextual rules call. */
function defaultLookups(t, lookupList) {
  const featureList = t.readUInt16BE(6);
  const wanted = new Set();
  for (let i = 0, n = t.readUInt16BE(featureList); i < n; i++) {
    const rec = featureList + 2 + i * 6;
    if (!DEFAULT_FEATURES.includes(t.toString('latin1', rec, rec + 4))) continue;
    const F = featureList + t.readUInt16BE(rec + 4);
    for (let k = 0, m = t.readUInt16BE(F + 2); k < m; k++) wanted.add(t.readUInt16BE(F + 4 + k * 2));
  }
  // Follow SubstLookupRecords in contextual (5) and chaining contextual (6) subtables.
  const records = (p, count) => Array.from({ length: count }, (_, i) => t.readUInt16BE(p + i * 4 + 2));
  const nested = (ty, S) => {
    const fmt = t.readUInt16BE(S);
    const out = [];
    if (ty === 5 && fmt !== 3) {
      for (let i = 0, n = t.readUInt16BE(S + (fmt === 1 ? 4 : 6)); i < n; i++) {
        const so = t.readUInt16BE(S + (fmt === 1 ? 6 : 8) + i * 2);
        if (!so) continue;
        const set = S + so;
        for (let k = 0, m = t.readUInt16BE(set); k < m; k++) {
          const r = set + t.readUInt16BE(set + 2 + k * 2);
          const gc = t.readUInt16BE(r), sc = t.readUInt16BE(r + 2);
          out.push(...records(r + 4 + (gc - 1) * 2, sc));
        }
      }
    } else if (ty === 5) {
      const gc = t.readUInt16BE(S + 2), sc = t.readUInt16BE(S + 4);
      out.push(...records(S + 6 + gc * 2, sc));
    } else if (ty === 6 && fmt !== 3) {
      const countAt = S + (fmt === 1 ? 4 : 10);
      for (let i = 0, n = t.readUInt16BE(countAt); i < n; i++) {
        const so = t.readUInt16BE(countAt + 2 + i * 2);
        if (!so) continue;
        const set = S + so;
        for (let k = 0, m = t.readUInt16BE(set); k < m; k++) {
          let r = set + t.readUInt16BE(set + 2 + k * 2);
          r += 2 + t.readUInt16BE(r) * 2; // backtrack
          r += 2 + (t.readUInt16BE(r) - 1) * 2; // input (first glyph is implied)
          r += 2 + t.readUInt16BE(r) * 2; // lookahead
          out.push(...records(r + 2, t.readUInt16BE(r)));
        }
      }
    } else if (ty === 6) {
      let r = S + 2;
      r += 2 + t.readUInt16BE(r) * 2;
      r += 2 + t.readUInt16BE(r) * 2;
      r += 2 + t.readUInt16BE(r) * 2;
      out.push(...records(r + 2, t.readUInt16BE(r)));
    }
    return out;
  };
  const queue = [...wanted];
  while (queue.length) {
    const i = queue.pop();
    for (const [ty, S] of lookupSubtables(t, lookupList, i)) {
      for (const j of nested(ty, S)) if (!wanted.has(j)) (wanted.add(j), queue.push(j));
    }
  }
  return wanted;
}

function lookupSubtables(t, lookupList, i) {
  const L = lookupList + t.readUInt16BE(lookupList + 2 + i * 2);
  const out = [];
  const type = t.readUInt16BE(L);
  for (let k = 0, m = t.readUInt16BE(L + 4); k < m; k++) {
    let S = L + t.readUInt16BE(L + 6 + k * 2);
    let ty = type;
    if (ty === 7) {
      ty = t.readUInt16BE(S + 2);
      S = S + t.readUInt32BE(S + 4);
    }
    out.push([ty, S]);
  }
  return out;
}

function gsubClosure(t, keep) {
  const lookupList = t.readUInt16BE(8);
  const subtables = [];
  for (const i of defaultLookups(t, lookupList)) subtables.push(...lookupSubtables(t, lookupList, i));
  let grew = true;
  const add = (g) => {
    if (!keep.has(g)) {
      keep.add(g);
      grew = true;
    }
  };
  while (grew) {
    grew = false;
    for (const [ty, S] of subtables) {
      const fmt = t.readUInt16BE(S);
      if (ty === 1) {
        const cov = coverage(t, S + t.readUInt16BE(S + 2));
        cov.forEach((g, i) => {
          if (!keep.has(g)) return;
          add(fmt === 1 ? (g + t.readInt16BE(S + 4)) & 0xffff : t.readUInt16BE(S + 6 + i * 2));
        });
      } else if (ty === 2 || ty === 3) {
        const cov = coverage(t, S + t.readUInt16BE(S + 2));
        cov.forEach((g, i) => {
          if (!keep.has(g)) return;
          const seq = S + t.readUInt16BE(S + 6 + i * 2);
          for (let k = 0, n = t.readUInt16BE(seq); k < n; k++) add(t.readUInt16BE(seq + 2 + k * 2));
        });
      } else if (ty === 4) {
        const cov = coverage(t, S + t.readUInt16BE(S + 2));
        cov.forEach((g, i) => {
          if (!keep.has(g)) return;
          const set = S + t.readUInt16BE(S + 6 + i * 2);
          for (let k = 0, n = t.readUInt16BE(set); k < n; k++) {
            const lig = set + t.readUInt16BE(set + 2 + k * 2);
            const comps = t.readUInt16BE(lig + 2);
            let all = true;
            for (let c = 0; c < comps - 1; c++) if (!keep.has(t.readUInt16BE(lig + 4 + c * 2))) all = false;
            if (all) add(t.readUInt16BE(lig));
          }
        });
      } else if (ty === 8) {
        const cov = coverage(t, S + t.readUInt16BE(S + 2));
        const back = t.readUInt16BE(S + 4);
        const ahead = t.readUInt16BE(S + 6 + back * 2);
        const subs = S + 8 + back * 2 + ahead * 2;
        cov.forEach((g, i) => keep.has(g) && add(t.readUInt16BE(subs + 2 + i * 2)));
      }
      // Types 5 and 6 only call other lookups, which are all covered above.
    }
  }
  return keep;
}

// ---------- CFF: replace unused charstrings with "endchar" ----------

function cffIndex(c, off) {
  const count = c.readUInt16BE(off);
  if (!count) return { items: [], end: off + 2 };
  const os = c[off + 2];
  const rd = (p) => {
    let v = 0;
    for (let k = 0; k < os; k++) v = v * 256 + c[p + k];
    return v;
  };
  const offs = [];
  for (let i = 0; i <= count; i++) offs.push(rd(off + 3 + i * os));
  const base = off + 3 + (count + 1) * os - 1;
  return { items: offs.slice(0, -1).map((o, i) => c.subarray(base + o, base + offs[i + 1])), end: base + offs[count] };
}

function writeIndex(items) {
  if (!items.length) return Buffer.from([0, 0]);
  const total = items.reduce((a, b) => a + b.length, 0) + 1;
  const os = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4;
  const head = Buffer.alloc(3 + (items.length + 1) * os);
  head.writeUInt16BE(items.length, 0);
  head[2] = os;
  let o = 1;
  const put = (i, v) => head.writeUIntBE(v, 3 + i * os, os);
  items.forEach((it, i) => {
    put(i, o);
    o += it.length;
  });
  put(items.length, o);
  return Buffer.concat([head, ...items]);
}

/** Parse a DICT into [{ op, operandBytes, values }] keeping each entry's raw bytes. */
function parseDict(d) {
  const out = [];
  let p = 0, start = 0, values = [];
  while (p < d.length) {
    const b0 = d[p];
    if (b0 <= 21) {
      let op = b0;
      const opStart = p;
      p++;
      if (b0 === 12) op = 1200 + d[p++];
      out.push({ op, raw: d.subarray(start, opStart), opBytes: d.subarray(opStart, p), values });
      start = p;
      values = [];
    } else if (b0 === 28) { values.push(d.readInt16BE(p + 1)); p += 3; }
    else if (b0 === 29) { values.push(d.readInt32BE(p + 1)); p += 5; }
    else if (b0 === 30) { p++; while (true) { const x = d[p++]; if ((x & 15) === 15 || x >> 4 === 15) break; } values.push(NaN); }
    else if (b0 <= 246) { values.push(b0 - 139); p++; }
    else if (b0 <= 250) { values.push((b0 - 247) * 256 + d[p + 1] + 108); p += 2; }
    else { values.push(-(b0 - 251) * 256 - d[p + 1] - 108); p += 2; }
  }
  return out;
}

const int5 = (v) => {
  const b = Buffer.alloc(5);
  b[0] = 29;
  b.writeInt32BE(v, 1);
  return b;
};

function subsetCff(c, keep) {
  const hdrSize = c[2];
  const name = cffIndex(c, hdrSize);
  const top = cffIndex(c, name.end);
  const strings = cffIndex(c, top.end);
  const gsubrs = cffIndex(c, strings.end);
  const dict = parseDict(top.items[0]);
  const get = (op) => dict.find((e) => e.op === op);
  if (get(1236) || get(1230)) throw new Error('CID-keyed CFF is not supported');
  const charsetOff = get(15).values[0];
  const csOff = get(17).values[0];
  const [privSize, privOff] = get(18).values;
  const charstrings = cffIndex(c, csOff);
  const privDict = parseDict(c.subarray(privOff, privOff + privSize));
  const subrsRel = privDict.find((e) => e.op === 19)?.values[0];
  const privEnd = subrsRel ? cffIndex(c, privOff + subrsRel).end : privOff + privSize;
  // Everything between the global subrs and the charstrings (charset, encoding) is copied as is.
  if (!(charsetOff >= gsubrs.end && charsetOff < csOff && get(16) && get(16).values[0] < csOff)) throw new Error('unexpected CFF layout');
  const between = c.subarray(gsubrs.end, csOff);
  const ENDCHAR = Buffer.from([0x0e]);
  const newCs = writeIndex(charstrings.items.map((cs, gid) => (keep.has(gid) ? cs : ENDCHAR)));
  const tail = c.subarray(privOff, privEnd);

  const build = (offs) =>
    Buffer.concat(
      dict.map((e) => {
        if (e.op === 15) return Buffer.concat([int5(offs.charset), e.opBytes]);
        if (e.op === 16) return Buffer.concat([int5(offs.encoding), e.opBytes]);
        if (e.op === 17) return Buffer.concat([int5(offs.cs), e.opBytes]);
        if (e.op === 18) return Buffer.concat([int5(privSize), int5(offs.priv), e.opBytes]);
        return Buffer.concat([e.raw, e.opBytes]);
      }),
    );
  // Offsets are 5-byte ints, so the Top DICT's size doesn't depend on their values.
  const topLen = writeIndex([build({ charset: 0, encoding: 0, cs: 0, priv: 0 })]).length;
  const start = hdrSize + name.end - hdrSize + topLen + (strings.end - top.end) + (gsubrs.end - strings.end);
  const shift = start - gsubrs.end;
  const offs = {
    charset: charsetOff + shift,
    encoding: get(16).values[0] + shift,
    cs: start + between.length,
    priv: start + between.length + newCs.length,
  };
  return Buffer.concat([
    c.subarray(0, name.end),
    writeIndex([build(offs)]),
    c.subarray(top.end, gsubrs.end),
    between,
    newCs,
    tail,
  ]);
}

export function subsetFont(font) {
  const { flavor, tables } = readTables(font);
  const T = Object.fromEntries(tables.map((t) => [t.tag, t]));
  const cmap = readCmap(T.cmap.data);
  const kept = new Map([...cmap].filter(([u]) => keepCode(u)));
  const keep = new Set([0, ...kept.values()]);
  if (T.GSUB) gsubClosure(T.GSUB.data, keep);
  T['CFF '].data = subsetCff(T['CFF '].data, keep);
  T.cmap.data = writeCmap(kept);
  return { sfnt: writeSfnt(flavor, tables), glyphs: keep.size, total: T.maxp.data.readUInt16BE(4), chars: kept.size };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    const { sfnt, glyphs, total, chars } = subsetFont(readFileSync(args[i]));
    const woff = toWoff2(sfnt);
    writeFileSync(args[i + 1], woff);
    console.log(`${args[i + 1]}: ${chars} characters, ${glyphs}/${total} glyphs kept, ${woff.length} bytes`);
  }
}
