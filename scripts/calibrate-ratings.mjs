// Make rates by contract level from bot self-play, used to fit CONTRACT_EDGE in engine/rating.js.
// node scripts/calibrate-ratings.mjs   (about a minute)
import { newGame, applyAction, playerView } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
const stats = {};
for (let seed = 1; seed <= 4000; seed++) {
  let s = newGame({ seed, dealer: seed % 4, config: { washRule: 'off' } });
  let guard = 0;
  while (s.phase !== 'done' && guard++ < 500) {
    s = applyAction(s, botAction(playerView(s, s.turn)));
  }
  if (s.phase !== 'done' || !s.result) continue;
  const r = s.result; const L = r.bid[0] + (r.declarerSide.length === 1 ? 'alone' : '');
  stats[L] ??= { n: 0, made: 0, by: 0 };
  stats[L].n++; stats[L].made += r.made; stats[L].by += r.declarerTricks - r.needed;
}
for (const [L, v] of Object.entries(stats).sort()) console.log(L, v.n, (v.made / v.n).toFixed(2), 'mean margin', (v.by / v.n).toFixed(2), 'implied edge', Math.round(400 * Math.log10(v.made / Math.max(1, v.n - v.made))));
