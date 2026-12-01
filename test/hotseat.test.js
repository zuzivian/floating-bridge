// Hot-seat play: the screen only ever shows the hand of the person whose turn it is, and the
// device is handed over (with every hand hidden) whenever a different person must act.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { seatToAct, nextViewer, needsHandoff, humanSeats } from '../engine/hotseat.js';
import { newGame, applyAction, playerView, legalPlays, legalBids } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';

describe('hot-seat helpers', () => {
  test('humanSeats: 1 to 4 people, opposite seats first, clamped', () => {
    assert.deepEqual(humanSeats(1), [0]);
    assert.deepEqual(humanSeats(2), [0, 2]);
    assert.deepEqual(humanSeats(3), [0, 1, 2]);
    assert.deepEqual(humanSeats(4), [0, 1, 2, 3]);
    assert.deepEqual(humanSeats(0), [0]);
    assert.deepEqual(humanSeats('9'), [0, 1, 2, 3]);
    assert.deepEqual(humanSeats('x'), [0]);
  });

  test('seatToAct follows the turn, the declarer during the partner call, and nobody when done', () => {
    let s = newGame({ seed: 1, dealer: 3, config: { washRule: 'off' } });
    assert.equal(seatToAct(s), 0);
    s = applyAction(s, { type: 'bid', player: 0, bid: '1NT' });
    for (const p of [1, 2, 3]) s = applyAction(s, { type: 'pass', player: p });
    assert.equal(s.phase, 'partner');
    assert.equal(seatToAct(s), 0);
    assert.equal(seatToAct({ phase: 'done', turn: null }), null);
  });

  test('a bot acting keeps the current viewer; a human acting takes the screen', () => {
    const s = { phase: 'play', turn: 1 };
    assert.equal(nextViewer(s, [0, 2], 0), 0, 'seat 1 is a bot');
    assert.equal(nextViewer({ ...s, turn: 2 }, [0, 2], 0), 2);
    assert.equal(needsHandoff({ ...s, turn: 2 }, [0, 2], 0), true);
    assert.equal(needsHandoff({ ...s, turn: 0 }, [0, 2], 0), false);
    assert.equal(needsHandoff({ ...s, turn: 2 }, [0], 0), false, 'one person: never hand over');
    assert.equal(needsHandoff({ ...s, turn: 2 }, [0, 2], null), true, 'nobody holding the device yet');
  });
});

/**
 * Play whole hands the way the UI does: one "screen" that shows playerView(state, viewer), or a
 * spectator view while the device is being handed over. Checks the privacy rule at every step.
 */
function playHotSeat(seed, humans) {
  let s = newGame({ seed, dealer: seed % 4, config: { washRule: 'off' } });
  let viewer = null;
  const screens = [];
  const show = () => {
    if (needsHandoff(s, humans, viewer) || viewer === null) {
      screens.push({ handoff: true, view: playerView(s, null) });
      viewer = nextViewer(s, humans, humans[0]);
    }
    screens.push({ handoff: false, viewer, view: playerView(s, viewer) });
  };
  show();
  for (let step = 0; step < 400 && s.phase !== 'done'; step++) {
    const actor = seatToAct(s);
    let action;
    if (humans.includes(actor)) {
      // A human may only act from their own screen.
      assert.equal(viewer, actor, `seed ${seed}: seat ${actor} acted from seat ${viewer}'s screen`);
      const v = playerView(s, actor);
      if (s.phase === 'bidding') action = s.highBid ? { type: 'pass', player: actor } : { type: 'bid', player: actor, bid: legalBids(v)[0] };
      else if (s.phase === 'partner') action = { type: 'callPartner', player: actor, card: ['AS', 'AH', 'AD', 'AC', 'KS', 'KH'].find((c) => !v.hand.includes(c)) };
      else action = { type: 'play', player: actor, card: legalPlays(v, actor)[0] };
    } else {
      action = botAction(playerView(s, actor));
    }
    s = applyAction(s, action);
    if (s.phase !== 'done') show();
  }
  return { s, screens };
}

describe('hot-seat privacy over whole hands', () => {
  for (const n of [2, 3, 4]) {
    test(`${n} people: every human acts from their own screen; hand-over screens show no hand`, () => {
      const humans = humanSeats(n);
      let handoffs = 0;
      for (let seed = 0; seed < 30; seed++) {
        const { s, screens } = playHotSeat(seed, humans);
        assert.equal(s.phase, 'done', `seed ${seed}`);
        for (const sc of screens) {
          if (sc.handoff) {
            handoffs++;
            assert.deepEqual(sc.view.hand, [], 'hand-over screen shows no cards');
            assert.equal(sc.view.partner === null || s.partnerRevealed || sc.view.phase === 'done', true);
          } else {
            assert.ok(humans.includes(sc.viewer), 'only humans ever hold the screen');
            assert.deepEqual(sc.view.hand, sc.view.hand.filter((c) => !s.hands.some((h, p) => p !== sc.viewer && h.includes(c))));
          }
        }
      }
      assert.ok(handoffs > 30, `the device changed hands (${handoffs} times)`);
    });
  }

  test('one person: never a hand-over', () => {
    const { screens } = playHotSeat(5, [0]);
    assert.equal(screens.filter((x) => x.handoff).length, 1, 'only the initial screen');
  });
});
