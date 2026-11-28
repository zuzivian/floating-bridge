import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView, legalPlays, RulesError } from '../engine/rules.js';
import { botAction, evaluateHand, choosePartnerCard } from '../engine/bots.js';

/** Let four bots play one hand to completion (redealing as needed). */
function botHand(seed, config = {}) {
  let s = newGame({ seed, dealer: seed % 4, config });
  for (let steps = 0; steps < 2000 && s.phase !== 'done'; steps++) {
    let acted = false;
    // Wash requests can come from any seat; otherwise only the seat to act.
    const seats = s.phase === 'partner' ? [s.declarer] : [0, 1, 2, 3];
    for (const p of seats) {
      const a = botAction(playerView(s, p));
      if (a) {
        s = applyAction(s, a);
        acted = true;
        break;
      }
    }
    assert.ok(acted, `no bot could act in phase ${s.phase}`);
  }
  return s;
}

describe('bots', () => {
  test('bots finish hundreds of hands with only legal moves', () => {
    for (let seed = 0; seed < 300; seed++) {
      const configs = [{}, { washRule: 'auto' }, { washRule: 'off', trumpMustBeBroken: false }];
      const s = botHand(seed, configs[seed % 3]);
      assert.equal(s.phase, 'done', `seed ${seed}`);
      assert.equal(s.tricks.length, 13);
      assert.equal(s.tricksWon.reduce((a, b) => a + b), 13);
      assert.ok(s.hands.every((h) => h.length === 0));
      assert.ok(s.partnerRevealed);
      assert.equal(typeof s.result.made, 'boolean');
    }
  });

  test('bot hands are deterministic for a seed', () => {
    assert.deepEqual(botHand(11).events, botHand(11).events);
  });

  test('evaluateHand prefers the long suit and passes weak hands', () => {
    const strong = ['AS', 'KS', 'QS', 'JS', 'TS', '9S', 'AH', 'KH', '2D', '3D', '2C', '3C', '4C'];
    const e = evaluateHand(strong);
    assert.equal(e.strain, 'S');
    assert.ok(e.maxLevel >= 2);
    const weak = ['2S', '3S', '4S', '2H', '3H', '4H', '5H', '2D', '3D', '4D', '2C', '3C', '4C'];
    assert.equal(evaluateHand(weak).maxLevel, 0);
  });

  test('partner card is the top trump the declarer lacks', () => {
    const view = { hand: ['AS', 'KS', '2H'], contract: { strain: 'S' } };
    assert.equal(choosePartnerCard(view), 'QS');
    assert.equal(choosePartnerCard({ hand: ['AS'], contract: { strain: 'NT' } }), 'AH');
  });

  test('bot only plays when it is its turn', () => {
    let s = botHand(3);
    assert.equal(botAction(playerView(s, 0)), null);
    s = newGame({ seed: 3, config: { washRule: 'off' } });
    assert.equal(botAction(playerView(s, (s.turn + 1) % 4)), null);
  });

  test('legalPlays works from a player view', () => {
    let s = newGame({ seed: 9, dealer: 3, config: { washRule: 'off' } });
    s = applyAction(s, { type: 'bid', player: 0, bid: '1NT' });
    for (const p of [1, 2, 3]) s = applyAction(s, { type: 'pass', player: p });
    const card = ['AS', 'AH', 'AD', 'AC', 'KS'].find((c) => !s.hands[0].includes(c));
    s = applyAction(s, { type: 'callPartner', player: 0, card });
    assert.deepEqual(legalPlays(playerView(s, 0), 0), legalPlays(s, 0));
    assert.throws(() => applyAction(s, { type: 'play', player: 1, card: s.hands[1][0] }), RulesError);
  });
});
