// Paired A/B test for bot changes: for every deal and every seat, play the hand twice, once with
// four baseline bots and once with the new bot in just that seat, and compare that seat's result.
// Same cards and same opponents, so the difference is the bot. (bot-tourney.mjs alternates
// new/old seats, which floating partners mostly cancel out.)
//   git show <ref>:engine/bots.js > engine/bots.baseline.js
//   node scripts/bot-ab.mjs [deals=5000]
// Reports, for the seat that changed: hands won, points on the doubling scale, and the same split
// by hand strength (weak hands are where the discard and bidding changes should show).
import { newGame, applyAction, playerView } from '../engine/rules.js';
import { handPoints } from '../engine/cards.js';
import * as NEW from '../engine/bots.js';

const OLD = await import('../engine/bots.baseline.js').catch(() => {
  console.error('Missing engine/bots.baseline.js: see the comment at the top of this script.');
  process.exit(1);
});
const N = Number(process.argv[2] || 5000);

function play(seed, dealer, bots) {
  let s = newGame({ seed, dealer, config: { washRule: 'off', scoring: 'points' } });
  for (let guard = 0; s.phase !== 'done' && guard < 3000; guard++) {
    for (const p of [0, 1, 2, 3]) {
      const a = bots[p].botAction(playerView(s, p));
      if (a) {
        s = applyAction(s, a);
        break;
      }
    }
  }
  return s;
}

const acc = () => ({ n: 0, dWin: 0, dPts: 0, sq: 0 });
const all = acc();
const byBand = { weak: acc(), mid: acc(), strong: acc() };
const made = { old: [0, 0], new: [0, 0] };
for (let i = 0; i < N; i++) {
  const seed = `ab${i}`;
  const dealer = i % 4;
  const dealt = newGame({ seed, dealer, config: { washRule: 'off' } }).hands;
  const base = play(seed, dealer, [OLD, OLD, OLD, OLD]);
  for (let p = 0; p < 4; p++) {
    const bots = [OLD, OLD, OLD, OLD];
    bots[p] = NEW;
    const g = play(seed, dealer, bots);
    const win = (st) => (st.result.winners.includes(p) ? 1 : 0);
    const dWin = win(g) - win(base);
    const dPts = g.result.points[p] - base.result.points[p] - ((g.result.points.reduce((a, b) => a + b, 0) - g.result.points[p]) / 3 - (base.result.points.reduce((a, b) => a + b, 0) - base.result.points[p]) / 3);
    const hp = handPoints(dealt[p]);
    const band = hp <= 7 ? 'weak' : hp <= 13 ? 'mid' : 'strong';
    for (const a of [all, byBand[band]]) {
      a.n++;
      a.dWin += dWin;
      a.dPts += dPts;
      a.sq += dWin * dWin;
    }
    if (g.declarer === p) (made.new[0]++, (made.new[1] += g.result.made));
    if (base.declarer === p) (made.old[0]++, (made.old[1] += base.result.made));
  }
}
const fmt = (a) => {
  const mean = a.dWin / a.n;
  const se = Math.sqrt(Math.max(0, a.sq / a.n - mean * mean) / a.n);
  return `${a.n} seat-hands · win rate ${mean >= 0 ? '+' : ''}${(100 * mean).toFixed(2)} pts (±${(196 * se).toFixed(2)} at 95%) · points ${a.dPts >= 0 ? '+' : ''}${(a.dPts / a.n).toFixed(3)}/hand vs the others`;
};
console.log(`all    ${fmt(all)}`);
for (const b of ['weak', 'mid', 'strong']) console.log(`${b.padEnd(6)} ${fmt(byBand[b])}`);
console.log(`declaring: new made ${((100 * made.new[1]) / made.new[0]).toFixed(1)}% of ${made.new[0]} · old made ${((100 * made.old[1]) / made.old[0]).toFixed(1)}% of ${made.old[0]}`);
