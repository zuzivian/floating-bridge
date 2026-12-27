// Shared by the coach and lesson tests: replay a hand as the local table plays it.
import assert from 'node:assert/strict';
import { newGame, applyAction, playerView, DEFAULT_CONFIG } from '../../engine/rules.js';
import { botAction } from '../../engine/bots.js';
import { coach } from '../../web/coach.js';

/**
 * Play a hand as the local table does: South (0) makes the coach's move, the three bots their own
 * (a bot may call a wash out of turn). Returns the moments seen, every coach line, and the end state.
 */
export function replay(seed, dealer, config = DEFAULT_CONFIG, onMove = null) {
  let s = newGame({ seed, dealer, config: { ...config } });
  const seen = new Set();
  const lines = [];
  for (let i = 0; i < 600 && s.phase !== 'done'; i++) {
    let a = null;
    if (s.turn === 0 || (s.phase === 'partner' && s.declarer === 0)) {
      const c = coach(playerView(s, 0), 0);
      assert.ok(c && c.text, `a line at every move of South's (step ${i}, ${s.phase})`);
      lines.push(c.text);
      onMove?.(playerView(s, 0), c);
      if (c.moment) seen.add(c.moment);
      a = c.action;
    } else {
      for (const p of [1, 2, 3]) {
        const b = botAction(playerView(s, p));
        if (b && (b.type === 'wash' || p === s.turn || (s.phase === 'partner' && p === s.declarer))) {
          a = b;
          break;
        }
      }
    }
    assert.ok(a, `someone moves (step ${i})`);
    s = applyAction(s, a);
  }
  if (s.events.some((e) => e.type === 'play' && e.card === s.partnerCard)) seen.add('reveal');
  return { s, seen, lines };
}
