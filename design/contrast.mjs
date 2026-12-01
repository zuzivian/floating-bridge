// WCAG contrast check for each direction's main text/background pairs.  node design/contrast.mjs
// Body text needs 4.5:1 (AA); large or bold-large text and UI outlines need 3:1.
const hex = (h) => h.replace('#', '').match(/../g).map((x) => parseInt(x, 16) / 255);
const lum = (h) => {
  const [r, g, b] = hex(h).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
// [label, foreground, background, minimum]
const PAIRS = {
  kopitiam: [
    ['text on marble', '#2a211b', '#e6e1d9', 4.5],
    ['muted on marble', '#5f5247', '#e6e1d9', 4.5],
    ['page text', '#f4ead8', '#17110d', 4.5],
    ['page muted', '#c8b49a', '#17110d', 4.5],
    ['red suit on card', '#a3241c', '#fbf9f4', 4.5],
    ['black suit on card', '#1d1915', '#fbf9f4', 4.5],
    ['chit text', '#2a211b', '#f2ead9', 4.5],
    ['chit heading', '#6b3f22', '#f2ead9', 4.5],
    ['struck-out bid', '#6f6357', '#f2ead9', 4.5],
    ['declarer tag', '#fbf3e6', '#6b3f22', 4.5],
    ['partner tag', '#f1fbf5', '#2f7d5b', 4.5],
    ['primary button', '#2a1606', '#f0b45a', 4.5],
    ['four-colour clubs', '#1d6b3f', '#fbf9f4', 4.5],
    ['four-colour diamonds', '#1f4fa3', '#fbf9f4', 4.5],
  ],
  shophouse: [
    ['text on mint', '#26324f', '#cfe3d6', 4.5],
    ['muted on plate', '#5a6178', '#fffaf0', 4.5],
    ['page text', '#26324f', '#f3ebdd', 4.5],
    ['red suit on card', '#b0302a', '#fffaf0', 4.5],
    ['black suit on card', '#26324f', '#fffaf0', 4.5],
    ['red bid on pink column', '#b0302a', '#fbe6dd', 4.5],
    ['disabled bid', '#5f5d59', '#e9e4da', 4.5],
    ['declarer tag', '#ffffff', '#b84a31', 4.5],
    ['partner tag', '#ffffff', '#2c7a78', 4.5],
    ['primary button', '#ffffff', '#2c7a78', 4.5],
    ['four-colour clubs', '#1d6b3f', '#fffaf0', 4.5],
    ['four-colour diamonds', '#1f4fa3', '#fffaf0', 4.5],
  ],
  voiddeck: [
    ['text on terrazzo', '#22252b', '#cfcac0', 4.5],
    ['muted on terrazzo', '#4a4e57', '#cfcac0', 4.5],
    ['page text', '#eef1f6', '#23283a', 4.5],
    ['page muted', '#b7bccb', '#23283a', 4.5],
    ['sign text', '#22252b', '#e9e6df', 4.5],
    ['red suit on card', '#b3261e', '#fdfdfb', 4.5],
    ['black suit on card', '#1c1f24', '#fdfdfb', 4.5],
    ['disabled bid', '#5a5853', '#d3d0c8', 4.5],
    ['panel label', '#ffffff', '#b4553b', 4.5],
    ['partner tag', '#ffffff', '#3f6b52', 4.5],
    ['bot tag', '#ffffff', '#5b6170', 4.5],
    ['primary button', '#2b1a04', '#f2b04a', 4.5],
    ['four-colour clubs', '#1d6b3f', '#fdfdfb', 4.5],
    ['four-colour diamonds', '#1f4fa3', '#fdfdfb', 4.5],
  ],
};
let bad = 0;
for (const [dir, pairs] of Object.entries(PAIRS)) {
  console.log(`\n${dir}`);
  for (const [label, fg, bg, min] of pairs) {
    const r = ratio(fg, bg);
    if (r < min) bad++;
    console.log(`  ${r >= min ? 'ok  ' : 'FAIL'} ${r.toFixed(2).padStart(5)}:1  ${label}`);
  }
}
process.exit(bad ? 1 : 0);
