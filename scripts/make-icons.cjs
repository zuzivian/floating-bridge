// Render the PWA icons and iOS launch screens from web/art/icon.svg (not part of `npm test`).
//   node scripts/make-icons.cjs
// Writes web/icons/*.png. Re-run after changing the icon or the colours.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const OUT = path.join(WEB, 'icons');
const svg = fs.readFileSync(path.join(WEB, 'art', 'icon.svg'), 'utf8');
const blocks = fs.readFileSync(path.join(WEB, 'art', 'blocks.svg'), 'utf8');
const font = fs.readFileSync(path.join(WEB, 'fonts', 'InterDisplay-Black.woff2')).toString('base64');
const uri = (s) => `data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}`;
// Maskable: the same art scaled into the 80% safe zone on a full-bleed background.
const maskable = svg.replace('<g id="art">', '<g id="art" transform="translate(51.2 40) scale(0.8)">');

// iPhone portrait launch screens: CSS size and pixel ratio. (iPads fall back to the background colour.)
const SPLASH = [
  [375, 667, 2], [390, 844, 3], [393, 852, 3], [402, 874, 3], [428, 926, 3], [430, 932, 3], [440, 956, 3],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const shot = async (html, w, h, dpr, file) => {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(OUT, file), type: 'png' });
    await page.close();
    console.log(file);
  };
  const icon = (src, size) => `<style>html,body{margin:0}img{display:block;width:${size}px;height:${size}px}</style><img src="${uri(src)}">`;
  for (const size of [32, 180, 192, 512]) await shot(icon(svg, size), size, size, 1, `icon-${size}.png`);
  await shot(icon(maskable, 512), 512, 512, 1, 'maskable-512.png');

  for (const [w, h, dpr] of SPLASH) {
    const html = `<style>
      @font-face{font-family:D;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:900}
      html,body{margin:0;height:100%}
      body{background:url(${uri(blocks)}) center bottom / auto 46% repeat-x,#262b45;display:grid;place-items:center;font-family:D,sans-serif}
      .c{display:grid;justify-items:center;gap:22px;margin-bottom:28vh}
      img{width:${Math.round(w * 0.42)}px;height:auto;border-radius:22%;border:5px solid #1c1f26;box-shadow:0 8px 0 #1c1f26}
      h1{margin:0;color:#ebe7de;font-weight:900;font-size:${Math.round(w * 0.085)}px;letter-spacing:-0.01em}
    </style><div class="c"><img src="${uri(svg)}"><h1>Floating Bridge</h1></div>`;
    await shot(html, w, h, dpr, `launch-${w * dpr}x${h * dpr}.png`);
  }
  await browser.close();
})();
