// Bot-vs-bot tournament: engine/bots.js against a baseline copy, alternating seats over the same deals.
//   git show <ref>:engine/bots.js > engine/bots.baseline.js     # baseline must live in engine/ (relative imports)
//   node scripts/bot-tourney.mjs [hands=1000]
import { newGame, applyAction, playerView } from '../engine/rules.js';
import * as NEW from '../engine/bots.js';

const OLD = await import('../engine/bots.baseline.js').catch(() => {
  console.error('Missing engine/bots.baseline.js — see the comment at the top of this script.');
  process.exit(1);
});
const N = Number(process.argv[2] || 1000);
let newWins = 0;
let oldWins = 0;
let made = 0;
let hands = 0;
for (let seed = 0; seed < N; seed++) {
  for (const layout of [[NEW, OLD, NEW, OLD], [OLD, NEW, OLD, NEW]]) {
    let s = newGame({ seed: `t${seed}`, dealer: seed % 4, config: { washRule: 'auto' } });
    for (let guard = 0; s.phase !== 'done' && guard < 3000; guard++) {
      for (const p of [0, 1, 2, 3]) {
        const a = layout[p].botAction(playerView(s, p));
        if (a) {
          s = applyAction(s, a);
          break;
        }
      }
    }
    hands++;
    made += s.result.made;
    for (const p of s.result.winners) layout[p] === NEW ? newWins++ : oldWins++;
  }
}
console.log(`${hands} hands · new bots took ${((100 * newWins) / (newWins + oldWins)).toFixed(2)}% of wins (${newWins} vs ${oldWins}) · contracts made ${((100 * made) / hands).toFixed(1)}%`);
