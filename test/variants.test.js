// House-rule variants from the rules research: no-trump opening lead, forced partner reveal,
// doubling-scale points, and the wash threshold.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView, scoreHand, addToTally, canWash, declarerSide } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { Room } from '../server/room.js';

const HANDS = [
  ['AS', 'KS', 'QS', 'JS', 'TS', '9S', '8S', 'AH', 'KH', 'AD', 'KD', 'AC', 'KC'],
  ['QH', 'JH', 'TH', '9H', '8H', '7H', 'QD', 'JD', 'QC', 'JC', 'TC', '9C', '7S'],
  ['6H', '5H', '4H', '3H', '2H', 'TD', '9D', '8D', '7D', '6D', '8C', '7C', '6S'],
  ['5S', '4S', '3S', '2S', '5D', '4D', '3D', '2D', '6C', '5C', '4C', '3C', '2C'],
];
const game = (config = {}, hands = HANDS) => ({
  ...newGame({ seed: 1, dealer: 3, config: { washRule: 'off', ...config } }),
  hands: hands.map((h) => [...h]),
});
/** Seat 0 bids `bid`, everyone passes, seat 0 calls `card`. */
function contract(bid, card, config = {}) {
  let s = applyAction(game(config), { type: 'bid', player: 0, bid });
  for (const p of [1, 2, 3]) s = applyAction(s, { type: 'pass', player: p });
  return applyAction(s, { type: 'callPartner', player: 0, card });
}

describe('no-trump opening lead', () => {
  test('declarer leads by default; "left" makes the left-hand player lead', () => {
    assert.equal(contract('1NT', 'QH').turn, 0);
    assert.equal(contract('1NT', 'QH', { noTrumpLeader: 'left' }).turn, 1);
  });
  test('suit contracts are unaffected', () => {
    assert.equal(contract('1S', 'QH', { noTrumpLeader: 'declarer' }).turn, 1);
    assert.equal(contract('1S', 'QH', { noTrumpLeader: 'left' }).turn, 1);
  });
});

describe('forced partner reveal', () => {
  test('at level 7 the defenders need one trick from the start, so the partner is revealed at once', () => {
    const s = contract('7NT', 'QH', { revealWhenDefendersNeedOne: true });
    assert.equal(s.partnerRevealed, true);
    const e = s.events.at(-1);
    assert.deepEqual(e, { type: 'partnerRevealed', player: 1, forced: true });
    assert.equal(playerView(s, 2).partner, 1);
    assert.equal(playerView(s, 0).partner, 1);
  });

  test('off by default (per the brief): the partner stays hidden until the card is played', () => {
    for (const s of [contract('7NT', 'QH'), contract('7NT', 'QH', { revealWhenDefendersNeedOne: false })]) {
      assert.equal(s.partnerRevealed, false);
      assert.equal(playerView(s, 2).partner, null);
    }
  });

  test('a declarer playing alone has no partner to reveal', () => {
    const s = contract('7NT', 'AS', { allowCallOwnCard: true, revealWhenDefendersNeedOne: true });
    assert.equal(s.partner, 0);
    assert.equal(s.events.filter((e) => e.type === 'partnerRevealed').length, 0);
  });

  test('property: over many bot hands, the reveal happens exactly when the rule says', () => {
    let forced = 0;
    for (let seed = 0; seed < 250; seed++) {
      let s = newGame({ seed: `rv${seed}`, dealer: seed % 4, config: { washRule: 'auto', revealWhenDefendersNeedOne: true } });
      for (let guard = 0; s.phase !== 'done' && guard < 3000; guard++) {
        const before = s;
        for (const p of [0, 1, 2, 3]) {
          const a = botAction(playerView(s, p));
          if (a) {
            s = applyAction(s, a);
            break;
          }
        }
        if (s.phase !== 'play' || s.partner === s.declarer) continue;
        const side = declarerSide(s);
        const def = s.tricksWon.reduce((n, t, p) => (side.includes(p) ? n : n + t), 0);
        const need = 14 - (6 + Number(s.contract.bid[0]));
        const cardPlayed = s.tricks.some((t) => t.cards.some((c) => c.card === s.partnerCard)) || s.trick.some((c) => c.card === s.partnerCard);
        if (def >= need - 1) assert.equal(s.partnerRevealed, true, `seed ${seed}: should be revealed`);
        else assert.equal(s.partnerRevealed, cardPlayed, `seed ${seed}: revealed early`);
        if (!before.partnerRevealed && s.partnerRevealed && !cardPlayed) forced++;
      }
      assert.equal(s.events.filter((e) => e.type === 'partnerRevealed').length <= 1, true, `seed ${seed}: one reveal`);
    }
    assert.ok(forced > 0, 'the forced reveal happened in at least one hand');
  });
});

describe('doubling-scale points', () => {
  const done = (bid, declarer, partner, tricksWon) => ({ contract: { bid }, declarer, partner, tricksWon });

  test('made contracts score 2^(level-1) to each of the declaring side', () => {
    assert.deepEqual(scoreHand(done('1C', 0, 2, [4, 0, 3, 6])).points, [1, 0, 1, 0]);
    assert.deepEqual(scoreHand(done('3S', 1, 3, [2, 5, 2, 4])).points, [0, 4, 0, 4]);
    assert.deepEqual(scoreHand(done('7NT', 0, 1, [7, 6, 0, 0])).points, [64, 64, 0, 0]);
  });

  test('overtricks score nothing extra', () => {
    assert.deepEqual(scoreHand(done('1C', 0, 2, [7, 0, 6, 0])).points, [1, 0, 1, 0]);
  });

  test('defeated contracts score each defender 2^(undertricks-1)', () => {
    assert.deepEqual(scoreHand(done('3S', 0, 2, [5, 1, 3, 4])).points, [0, 1, 0, 1]); // 1 short
    assert.deepEqual(scoreHand(done('3S', 0, 2, [4, 2, 3, 4])).points, [0, 2, 0, 2]); // 2 short
    assert.deepEqual(scoreHand(done('7NT', 0, 2, [5, 3, 5, 0])).points, [0, 4, 0, 4]); // 3 short
  });

  test('playing alone: the lone declarer or all three defenders score', () => {
    assert.deepEqual(scoreHand(done('2H', 1, 1, [2, 8, 2, 1])).points, [0, 2, 0, 0]);
    assert.deepEqual(scoreHand(done('2H', 1, 1, [3, 7, 2, 1])).points, [1, 0, 1, 1]);
  });

  test('session tally follows the scoring mode', () => {
    const result = scoreHand(done('3S', 1, 3, [2, 5, 2, 4]));
    const hands = [0, 0, 0, 0];
    addToTally(hands, { config: { scoring: 'hands' }, result });
    assert.deepEqual(hands, [0, 1, 0, 1]);
    const points = [0, 0, 0, 0];
    addToTally(points, { config: { scoring: 'points' }, result });
    assert.deepEqual(points, [0, 4, 0, 4]);
  });
});

describe('wash threshold', () => {
  const four = [
    ['AS', 'KS', 'QS', 'JS', 'AH', 'KH', 'QH', 'JH', 'AD', 'KD', 'QD', 'JD', 'KC'],
    ['TS', '9S', '8S', '7S', 'TH', '9H', '8H', '7H', 'TD', '9D', '8D', 'AC', 'QC'],
    ['6S', '5S', '4S', '6H', '5H', '4H', '7D', '6D', '5D', 'JC', '7C', '6C', '4C'], // 1 pt
    ['3S', '2S', '3H', '2H', '4D', '3D', '2D', 'TC', '9C', '8C', '5C', '3C', '2C'], // 0 pts
  ];
  four[2] = ['6S', '5S', '4S', '6H', '5H', '4H', '7D', '6D', '5D', 'AC', '7C', '6C', '4C']; // exactly 4 pts
  four[1] = ['TS', '9S', '8S', '7S', 'TH', '9H', '8H', '7H', 'TD', '9D', '8D', 'JC', 'QC'];

  test('a 4-point hand may wash at threshold 4 but not at threshold 3', () => {
    assert.equal(canWash(game({ washRule: 'optional', washThreshold: 4 }, four), 2), true);
    assert.equal(canWash(game({ washRule: 'optional', washThreshold: 3 }, four), 2), false);
    assert.equal(canWash(game({ washRule: 'optional', washThreshold: 3 }, four), 3), true);
  });
});

describe('online rooms accept the new toggles', () => {
  test('valid values are kept and invalid ones dropped', () => {
    const room = Room.create('ABCDE', 0);
    const c = { msgs: [], send: (o) => c.msgs.push(o) };
    room.connect('x', c, 0);
    room.message('x', JSON.stringify({ t: 'hello', name: 'A' }), 0);
    room.message('x', JSON.stringify({ t: 'sit', seat: 0 }), 0);
    room.message('x', JSON.stringify({ t: 'start', config: { washThreshold: 3, noTrumpLeader: 'left', revealWhenDefendersNeedOne: false, scoring: 'points' } }), 0);
    let cfg = c.msgs.at(-1).config;
    assert.deepEqual(
      [cfg.washThreshold, cfg.noTrumpLeader, cfg.revealWhenDefendersNeedOne, cfg.scoring],
      [3, 'left', false, 'points'],
    );
    const r2 = Room.create('FGHJK', 0, { washThreshold: 40, noTrumpLeader: 'east', scoring: 'gold', revealWhenDefendersNeedOne: 'yes' });
    cfg = r2.data.config;
    assert.deepEqual([cfg.washThreshold, cfg.noTrumpLeader, cfg.scoring, cfg.revealWhenDefendersNeedOne], [4, 'declarer', 'hands', false]);
  });
});
