// WCAG AA contrast check for the UI's text/background pairs.  node scripts/contrast.mjs
// Keep this list in step with the colours in web/style.css.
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
  'void deck (web/style.css)': [
    ['text on terrazzo', '#1c1f26', '#d9d3c7', 4.5],
    ['text on painted plate', '#1c1f26', '#ebe7de', 4.5],
    ['secondary on plate', '#4a4e57', '#ebe7de', 4.5],
    ['text on lit (amber) plate', '#1c1f26', '#f2b04a', 4.5],
    ['page text on night', '#eef1f6', '#262b45', 4.5],
    ['page secondary on night', '#b9bfd0', '#262b45', 4.5],
    ['amber on night (room code)', '#f2b04a', '#30355a', 4.5],
    ['red suit on card', '#b3261e', '#fffdf8', 4.5],
    ['black suit on card', '#1c1f26', '#fffdf8', 4.5],
    ['red suit on unplayable card', '#b3261e', '#dedad1', 4.5],
    ['black suit on unplayable card', '#1c1f26', '#dedad1', 4.5],
    ['disabled bid', '#55534e', '#d3d0c8', 4.5],
    ['red disabled bid', '#7c4a45', '#d3d0c8', 4.5],
    ['BLK plate / panel label / declarer chip', '#ffffff', '#b4553b', 4.5],
    ['partner chip', '#ffffff', '#3f6b52', 4.5],
    ['text on sage button', '#1c1f26', '#7f9a86', 4.5],
    ['message on paper', '#8c3a22', '#f6f3ec', 4.5],
    ['install hint text', '#1c1f26', '#f7c977', 4.5],
    ['result: gain on paper row', '#3f6b52', '#f6f3ec', 4.5],
    ['result: gain on winner row (ink)', '#1c1f26', '#f2b04a', 4.5],
    ['result: text on loss banner', '#1c1f26', '#cfd8d2', 4.5],
    ['result: kicker', '#ffffff', '#1c1f26', 4.5],
    ['four-colour clubs', '#1d6b3f', '#fffdf8', 4.5],
    ['four-colour diamonds', '#1f4fa3', '#fffdf8', 4.5],
    ['four-colour diamonds, unplayable', '#1f4fa3', '#dedad1', 4.5],
    ['ink outline vs terrazzo (UI, 3:1)', '#1c1f26', '#d9d3c7', 3],
    ['focus ring: ink part vs light surfaces (UI, 3:1)', '#1c1f26', '#ebe7de', 3],
    ['focus ring: amber part vs night sky (UI, 3:1)', '#f2b04a', '#262b45', 3],
    ['focus ring: ink vs amber halo (UI, 3:1)', '#1c1f26', '#f2b04a', 3],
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
