// Matches of N scored hands (rules catalogue case 49).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { newMatch, recordHand, matchOver, standings, matchWinners, cleanMatchLength, DEFAULT_MATCH_LENGTH } from '../engine/match.js';

function playHand(seed, config = { washRule: 'off' }) {
  let s = newGame({ seed, dealer: 3, config });
  for (let i = 0; i < 400 && s.phase !== 'done'; i++) {
    for (const p of [0, 1, 2, 3]) {
      const a = botAction(playerView(s, p));
      if (a && (p === s.turn || (s.phase === 'partner' && p === s.declarer))) {
        s = applyAction(s, a);
        break;
      }
    }
  }
  assert.equal(s.phase, 'done');
  return s;
}

const fakeDone = (winners, points = [0, 0, 0, 0], scoring = 'hands') => ({ phase: 'done', config: { scoring }, result: { winners, points } });

describe('matches', () => {
  test('lengths: 4 by default, 0 means a running tally, anything else falls back', () => {
    assert.equal(DEFAULT_MATCH_LENGTH, 4);
    assert.equal(newMatch().length, 4);
    assert.equal(cleanMatchLength(8), 8);
    assert.equal(cleanMatchLength('0'), 0);
    assert.equal(cleanMatchLength(5), 4);
    assert.equal(cleanMatchLength(undefined), 4);
  });

  test('four scored hands end the match; the tally matches the hands', () => {
    let m = newMatch(4);
    for (const seed of ['m1', 'm2', 'm3']) {
      m = recordHand(m, playHand(seed));
      assert.equal(matchOver(m), false);
      assert.deepEqual(matchWinners(m), []);
    }
    m = recordHand(m, playHand('m4'));
    assert.equal(m.hands, 4);
    assert.equal(matchOver(m), true);
    assert.equal(m.tally.reduce((a, b) => a + b, 0) >= 4 * 2, true, 'each hand gives every winner a point');
    assert.ok(matchWinners(m).length >= 1);
    const before = m;
    assert.equal(recordHand(m, playHand('m5')), before, 'a finished match takes no more hands');
  });

  test('a running tally (length 0) never ends', () => {
    let m = newMatch(0);
    for (let i = 0; i < 10; i++) m = recordHand(m, fakeDone([0, 2]));
    assert.equal(matchOver(m), false);
    assert.deepEqual(m.tally, [10, 0, 10, 0]);
  });

  test('ties share first place, and ranks skip after a tie', () => {
    let m = newMatch(4);
    for (const w of [[0, 2], [1, 3], [0, 1], [2, 3]]) m = recordHand(m, fakeDone(w));
    assert.deepEqual(m.tally, [2, 2, 2, 2]);
    assert.deepEqual(matchWinners(m), [0, 1, 2, 3]);
    let n = newMatch(4);
    for (const w of [[0, 2], [0, 2], [0, 1], [3]]) n = recordHand(n, fakeDone(w));
    assert.deepEqual(n.tally, [3, 1, 2, 1]);
    assert.deepEqual(standings(n).map((s) => [s.seat, s.rank]), [[0, 1], [2, 2], [1, 3], [3, 3]]);
    assert.deepEqual(matchWinners(n), [0]);
  });

  test('points scoring adds points, not hands', () => {
    let m = newMatch(4);
    m = recordHand(m, fakeDone([0, 2], [4, 0, 4, 0], 'points'));
    m = recordHand(m, fakeDone([1, 3], [0, 1, 0, 1], 'points'));
    assert.deepEqual(m.tally, [4, 1, 4, 1]);
  });

  test('only finished hands can be recorded (washes and pass-outs never finish)', () => {
    assert.throws(() => recordHand(newMatch(), { phase: 'bidding' }));
    assert.throws(() => recordHand(newMatch(), null));
  });
});
