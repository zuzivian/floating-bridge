// Proof that the bundled font subsets render exactly like the originals (not part of `npm test`).
//   node scripts/check-font-subset.cjs [/path/to/original/otf/dir]
// Draws every kept character, every string in the UI, and text that triggers contextual alternates,
// once with the original OTF and once with the bundled WOFF, and compares the pixels.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const ORIG = process.argv[2] || '/usr/share/fonts/opentype/inter';
const WEB = path.join(__dirname, '..', 'web');
const FONTS = [
  ['Inter-Regular', 400],
  ['Inter-SemiBold', 600],
  ['InterDisplay-Black', 900],
];

// The UI's own text: visible text in index.html and string literals in the scripts.
const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const uiText = html.replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('&'));
const literals = [];
for (const f of ['app.js', '../engine/cards.js']) {
  const src = fs.readFileSync(path.join(WEB, f), 'utf8');
  for (const m of src.matchAll(/(['`])((?:(?!\1)[^\\\n]|\\.){2,120})\1/g)) literals.push(m[2].replace(/\$\{[^}]*\}/g, 'North'));
}
const range = (a, b) => String.fromCodePoint(...Array.from({ length: b - a + 1 }, (_, i) => a + i));
const SAMPLES = [
  range(0x21, 0x7e),
  range(0xa1, 0xff),
  'ı Ł ł Œ œ Š š Ÿ Ž ž',
  '— – … · − → ← ↑ ↓ ‘’ “” • ‰ € ™ ♠ ♥ ♦ ♣',
  '-> <- => <= -- --- ... 1:2 12:30 A:B 2x3 3×4 (A) [B] {C} A-B Hand-over @you #1 ffi fl fi',
  'BLK 13 Floating Bridge  CONTRACT 1♥ TRUMPS not broken  PARTNER CARD K♠ secret  0/7',
  ...uiText,
  ...literals,
].filter((s, i, a) => a.indexOf(s) === i);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 900, height: 200 } });
  let bad = 0;
  for (const [file, weight] of FONTS) {
    const orig = fs.readFileSync(path.join(ORIG, `${file}.otf`)).toString('base64');
    const sub = fs.readFileSync(path.join(WEB, 'fonts', `${file}.woff2`)).toString('base64');
    await page.setContent(`<style>
      @font-face{font-family:O;src:url(data:font/otf;base64,${orig})}
      @font-face{font-family:S;src:url(data:font/woff2;base64,${sub}) format('woff2')}
      body{margin:0} p{margin:0;padding:6px;font-size:22px;line-height:1.4;white-space:pre-wrap;width:880px;font-weight:${weight}}
      .o{font-family:O,serif}.s{font-family:S,serif}
    </style><p id=t></p>`);
    await page.evaluate(() => document.fonts.load('22px O').then(() => document.fonts.load('22px S')));
    let same = 0;
    for (const text of SAMPLES) {
      const shots = [];
      for (const cls of ['o', 's']) {
        await page.evaluate(([c, t]) => {
          const p = document.getElementById('t');
          p.className = c;
          p.textContent = t;
        }, [cls, text]);
        shots.push(await page.locator('#t').screenshot());
      }
      if (shots[0].equals(shots[1])) same++;
      else {
        bad++;
        console.log(`DIFF ${file}: ${JSON.stringify(text.slice(0, 80))}`);
      }
    }
    console.log(`${file}: ${same}/${SAMPLES.length} samples identical`);
  }
  await browser.close();
  if (bad) process.exit(1);
  console.log('SUBSET OK');
})();
