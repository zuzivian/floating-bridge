// The 49-case rules test catalogue (ops-bus research/bridge/test-catalogue.md, 29 Nov 2026),
// one test per case, numbered as in the catalogue. Where this engine's defaults differ from the
// catalogue's *proposed* defaults, the case is tested under the matching setting and the
// difference is named; cases for features we don't have are marked todo (none are left). Behaviour is unchanged.
//
// Seats: 0 = South, 1 = West, 2 = North, 3 = East (clockwise: S → W → N → E).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  newGame,
  applyAction,
  dealHands,
  canWash,
  legalBids,
  legalPlays,
  trickWinnerIndex,
  scoreHand,
  playerView,
  RulesError,
} from '../engine/rules.js';
import { handPoints, fullDeck } from '../engine/cards.js';
import { newMatch, recordHand, matchOver, matchWinners } from '../engine/match.js';

const S = 0;
const W = 1;
const N = 2;
const E = 3;

const HANDS = [
  ['AS', 'KS', 'QS', 'JS', 'TS', '9S', '8S', 'AH', 'KH', 'AD', 'KD', 'AC', 'KC'],
  ['QH', 'JH', 'TH', '9H', '8H', '7H', 'QD', 'JD', 'QC', 'JC', 'TC', '9C', '7S'],
  ['6H', '5H', '4H', '3H', '2H', 'TD', '9D', '8D', '7D', '6D', '8C', '7C', '6S'],
  ['5S', '4S', '3S', '2S', '5D', '4D', '3D', '2D', '6C', '5C', '4C', '3C', '2C'],
];
const game = (config = {}, hands = HANDS, dealer = E) => ({
  ...newGame({ seed: 1, dealer, config: { washRule: 'off', ...config } }),
  hands: hands.map((h) => [...h]),
});
const act = (s, ...as) => as.reduce((st, a) => applyAction(st, a), s);
const P = (player) => ({ type: 'pass', player });
const B = (player, bid) => ({ type: 'bid', player, bid });
const play = (player, card) => ({ type: 'play', player, card });
/** `declarer` wins with `bid` (everyone else passes) and calls `card`. Dealer is East, so South bids first. */
function contract(declarer, bid, card, config = {}, hands = HANDS) {
  let s = game(config, hands);
  for (let p = S; p !== declarer; p = (p + 1) % 4) s = act(s, P(p));
  s = act(s, B(declarer, bid));
  for (let i = 1; i <= 3; i++) s = act(s, P((declarer + i) % 4));
  return act(s, { type: 'callPartner', player: declarer, card });
}

describe('catalogue: setup and wash', () => {
  // Every hand ≥ 4 points; North holds exactly 4.
  const ALL_FOUR_PLUS = [
    ['AS', 'KS', 'QS', 'TS', 'AH', 'KH', 'QH', 'JH', 'AD', 'KD', 'TC', '9C', '8C'],
    ['JS', '9S', '8S', '7S', 'TH', '9H', '8H', '7H', 'TD', '9D', '8D', 'QD', 'JD'],
    ['AC', '6S', '5S', '4S', '6H', '5H', '4H', '7D', '6D', '5D', '7C', '6C', '4C'],
    ['KC', 'QC', 'JC', '3S', '2S', '3H', '2H', '4D', '3D', '2D', '5C', '3C', '2C'],
  ];

  test('1. deal: 13 cards each, all 52 unique', () => {
    const hands = dealHands(29);
    assert.deepEqual(hands.map((h) => h.length), [13, 13, 13, 13]);
    assert.equal(new Set(hands.flat()).size, 52);
  });

  test('2. A, K, Q, J with no length count 10', () => {
    assert.equal(handPoints(['AS', 'KH', 'QD', 'JC', '2S', '3H', '4D', '5C', '6S', '7H', '8D', '9C', '2D']), 10);
  });

  test('3. a six-card suit adds 2 length points', () => {
    assert.equal(handPoints(['2S', '3S', '4S', '5S', '6S', '7S', '2H', '3H', '4H', '2D', '3D', '2C', '3C']), 2);
  });

  test('4. a four-card suit adds nothing', () => {
    assert.equal(handPoints(['2S', '3S', '4S', '5S', '2H', '3H', '4H', '2D', '3D', '4D', '2C', '3C', '4C']), 0);
  });

  test('5. all hands ≥ 4 (one exactly 4): bidding allowed — at washThreshold 3', () => {
    // DIFFERENCE: our default washes at 4 or fewer (Nat's brief), so by default North's 4-point hand
    // could call a wash. The catalogue's "below 4" is our washThreshold: 3 setting.
    assert.equal(new Set(ALL_FOUR_PLUS.flat()).size, 52);
    assert.deepEqual(ALL_FOUR_PLUS.map(handPoints).map((p) => p >= 4), [true, true, true, true]);
    assert.equal(handPoints(ALL_FOUR_PLUS[N]), 4);
    const s = game({ washRule: 'optional', washThreshold: 3 }, ALL_FOUR_PLUS);
    for (const p of [S, W, N, E]) assert.equal(canWash(s, p), false);
    assert.ok(legalBids(s).length > 0);
    assert.equal(canWash(game({ washRule: 'optional' }, ALL_FOUR_PLUS), N), true, 'default threshold 4 differs');
  });

  test('6. a 3-point hand is washed before bidding — at washThreshold 3', () => {
    // Automatic washing never leaves a hand of 3 or fewer. (No session count: see case 49.)
    for (let seed = 0; seed < 100; seed++) {
      const s = newGame({ seed: `w${seed}`, config: { washRule: 'auto', washThreshold: 3 } });
      for (const h of s.hands) assert.ok(handPoints(h) >= 4, `seed ${seed}`);
      assert.equal(s.phase, 'bidding');
      assert.equal(s.highBid, null);
    }
  });

  test('7. 3 high-card points plus one length point make 4: not washed — at washThreshold 3', () => {
    const hand = ['QS', 'JS', '2S', '3S', '4S', '2H', '3H', '4H', '2D', '3D', '4D', '2C', '3C'];
    assert.equal(handPoints(hand), 4);
    const hands = [...ALL_FOUR_PLUS];
    hands[N] = hand;
    assert.equal(canWash(game({ washRule: 'optional', washThreshold: 3 }, hands), N), false);
  });

  test('8. a wash keeps the same dealer', () => {
    const weak = [...ALL_FOUR_PLUS];
    let s = { ...newGame({ seed: 8, dealer: N, config: { washRule: 'optional' } }), hands: weak.map((h) => [...h]) };
    assert.equal(canWash(s, N), true);
    s = act(s, { type: 'wash', player: N });
    assert.equal(s.dealer, N);
    assert.equal(s.dealNumber, 1);
    // "Scored-deal count unchanged": we don't count sessions (see case 49), so nothing to change.
  });
});

describe('catalogue: auction', () => {
  test('9. dealer North: East acts first, then clockwise', () => {
    let s = game({}, HANDS, N);
    assert.equal(s.turn, E);
    s = act(s, P(E));
    assert.equal(s.turn, S);
    s = act(s, P(S));
    assert.equal(s.turn, W);
  });

  test('10. four passes with no bid: redeal, no contract', () => {
    const s = act(game(), P(S), P(W), P(N), P(E));
    assert.equal(s.phase, 'bidding');
    assert.equal(s.contract, null);
    assert.equal(s.dealNumber, 1);
    assert.equal(s.result, null);
  });

  test('11. over 1♠, 1♥ is rejected and the high bid is unchanged', () => {
    const s = act(game(), B(S, '1S'));
    assert.throws(() => act(s, B(W, '1H')), RulesError);
    assert.equal(s.highBid, '1S');
  });

  test('12. over 1♠, 1NT is accepted', () => {
    assert.equal(act(game(), B(S, '1S'), B(W, '1NT')).highBid, '1NT');
  });

  test('13. over 1NT, 2♣ is accepted', () => {
    assert.equal(act(game(), B(S, '1NT'), B(W, '2C')).highBid, '2C');
  });

  test('14. repeating 2♦ is rejected', () => {
    assert.throws(() => act(game(), B(S, '2D'), B(W, '2D')), RulesError);
  });

  test('15. over 7♠, 7NT is accepted and nothing is higher', () => {
    const s = act(game(), B(S, '7S'), B(W, '7NT'));
    assert.equal(s.highBid, '7NT');
    assert.deepEqual(legalBids(s), []);
  });

  test('16. levels 0 and 8 are rejected', () => {
    assert.throws(() => act(game(), B(S, '0S')), RulesError);
    assert.throws(() => act(game(), B(S, '8C')), RulesError);
  });

  test('17. double and redouble are rejected', () => {
    const s = act(game(), B(S, '1C'));
    assert.throws(() => act(s, { type: 'double', player: W }), RulesError);
    assert.throws(() => act(s, { type: 'redouble', player: W }), RulesError);
  });

  test('18. a new bid after two passes resets the pass count', () => {
    const s = act(game(), B(S, '1C'), P(W), P(N), B(E, '1D'));
    assert.equal(s.passesSinceBid, 0);
    assert.equal(s.phase, 'bidding');
  });

  test('19. South holds the high bid; three passes make South declarer', () => {
    const s = act(game(), B(S, '2S'), P(W), P(N), P(E));
    assert.equal(s.phase, 'partner');
    assert.equal(s.declarer, S);
  });

  test('20. North named hearts first; South, with the highest heart bid, is declarer', () => {
    const s = act(game(), P(S), P(W), B(N, '1H'), P(E), B(S, '2H'), P(W), P(N), P(E));
    assert.equal(s.declarer, S);
    assert.equal(s.contract.bid, '2H');
  });

  test('21. a weak but playable hand may bid (no 13-point opening minimum)', () => {
    // The engine never checks strength to bid; East's 1-point hand shows it.
    assert.ok(handPoints(HANDS[E]) <= 4);
    const s = act(game(), P(S), P(W), P(N), B(E, '1C'));
    assert.equal(s.highBid, '1C');
  });
});

describe('catalogue: partner call and reveal', () => {
  test('22. calling a card you hold is rejected (default)', () => {
    let s = act(game(), B(S, '1S'), P(W), P(N), P(E));
    assert.throws(() => act(s, { type: 'callPartner', player: S, card: 'AS' }), /Cannot call/);
  });

  test('23. the holder of the called card is the hidden partner; the other two defend', () => {
    // The catalogue uses AH; in this fixture West holds QH, so QH plays the same role.
    const s = contract(S, '1S', 'QH');
    assert.equal(s.partner, W);
    const r = scoreHand({ ...s, tricksWon: [7, 0, 6, 0] });
    assert.deepEqual(r.declarerSide, [S, W]);
    assert.deepEqual(r.defenders, [N, E]);
  });

  test('24. only the partner can identify the partnership; hands stay hidden', () => {
    const s = contract(S, '1S', 'QH');
    assert.equal(playerView(s, W).partner, W);
    for (const p of [S, N, E]) assert.equal(playerView(s, p).partner, null);
    for (const p of [S, W, N, E]) assert.equal(playerView(s, p).hands, undefined);
  });

  test('25. a helpful card from the partner is not an official reveal', () => {
    let s = contract(S, '1S', 'QH'); // West leads
    s = act(s, play(W, 'QD'));
    assert.equal(s.partnerRevealed, false);
    assert.equal(playerView(s, N).partner, null);
  });

  test('26. playing the called card reveals the partner to everyone; the card plays normally', () => {
    let s = contract(S, '1S', 'QH');
    s = act(s, play(W, 'QH'));
    assert.equal(s.partnerRevealed, true);
    for (const p of [S, N, E]) assert.equal(playerView(s, p).partner, W);
    assert.deepEqual(s.trick, [{ player: W, card: 'QH' }]);
  });

  test('27. no forced reveal when defenders are one trick from victory (default)', () => {
    // At level 7 the defenders need one trick from the start.
    const s = contract(S, '7NT', 'QH');
    assert.equal(s.partnerRevealed, false);
    assert.equal(playerView(s, E).partner, null);
  });
});

describe('catalogue: trick play and trumps', () => {
  test('28. suit contract by South: West leads', () => {
    assert.equal(contract(S, '1S', 'QH').turn, W);
  });

  test('29. no-trump by South: South leads', () => {
    assert.equal(contract(S, '1NT', 'QH').turn, S);
  });

  test('30. holding a heart, you may not trump a heart lead', () => {
    // North declares spades; South wins trick 1 and leads a heart. West holds hearts and the 7♠.
    let t = contract(N, '1S', 'AC');
    t = act(t, play(E, '5D'), play(S, 'KD'), play(W, 'JD'), play(N, '7D'));
    t = act(t, play(S, 'KH'));
    assert.throws(() => act(t, play(W, '7S')), /follow suit/);
  });

  test('31. void in the led suit: discarding instead of trumping is allowed', () => {
    let s = contract(N, '1S', 'AC');
    s = act(s, play(E, '5D'), play(S, 'KD'), play(W, 'JD'), play(N, '7D'));
    s = act(s, play(S, 'KH'), play(W, 'QH'), play(N, '6H'));
    // East has no hearts but holds spades: a club discard is legal.
    assert.ok(legalPlays(s, E).includes('2C'));
    s = act(s, play(E, '2C'));
    assert.equal(s.trumpBroken, false);
  });

  test('32. spades trump, hearts led: 2♠ beats K♥', () => {
    assert.equal(trickWinnerIndex(['5H', 'KH', '2S', '3H'], 'S'), 2);
  });

  test('33. no-trump, hearts led: K♥ beats an off-suit A♣', () => {
    assert.equal(trickWinnerIndex(['5H', 'AC', 'KH', '3H'], null), 2);
  });

  test('34. trumps unbroken: leading a trump with other suits in hand is rejected', () => {
    const s = contract(W, '1H', 'AS'); // North leads; holds hearts and other suits
    assert.equal(s.turn, N);
    assert.throws(() => act(s, play(N, '6H')), /not been broken/);
  });

  test('35. trumps unbroken: a hand of only trumps may lead one', () => {
    const solid = [
      ['AS', 'KS', 'QS', 'JS', 'TS', '9S', '8S', '7S', '6S', '5S', '4S', '3S', '2S'],
      ['AH', 'KH', 'QH', 'JH', 'TH', '9H', '8H', '7H', '6H', '5H', '4H', '3H', '2H'],
      ['AD', 'KD', 'QD', 'JD', 'TD', '9D', '8D', '7D', '6D', '5D', '4D', '3D', '2D'],
      ['AC', 'KC', 'QC', 'JC', 'TC', '9C', '8C', '7C', '6C', '5C', '4C', '3C', '2C'],
    ];
    const s = contract(E, '1S', 'AH', {}, solid); // South (all spades) leads
    assert.equal(s.turn, S);
    assert.ok(act(s, play(S, '2S')).trumpBroken);
  });

  test('36. a trump played when void breaks trumps; a later trump lead is allowed', () => {
    let s = contract(S, '1S', 'QH'); // West leads
    s = act(s, play(W, 'QH'), play(N, '2H'), play(E, '2S'), play(S, 'AH')); // East ruffs
    assert.equal(s.trumpBroken, true);
    assert.equal(s.tricks[0].winner, E);
    assert.ok(legalPlays(s, E).includes('5S'));
  });

  test('37. no-trump: no breaking restriction on any lead', () => {
    const s = contract(W, '1NT', 'AS'); // West leads
    assert.equal(legalPlays(s, W).length, 13);
  });

  test('38. the trick winner leads next; A above K, 2 lowest', () => {
    let s = contract(S, '1NT', 'QH'); // South leads
    s = act(s, play(S, 'KH'), play(W, 'QH'), play(N, '2H'), play(E, '2C'));
    assert.equal(s.tricks[0].winner, S);
    assert.equal(s.turn, S);
    assert.equal(trickWinnerIndex(['KD', 'AD', '2D', 'QD'], null), 1);
    assert.equal(trickWinnerIndex(['2D', '3D', '4D', '5D'], null), 3);
  });
});

describe('catalogue: scoring by level (points scoring setting)', () => {
  // DIFFERENCE: the catalogue assumes points scoring; our default session tally is hands won.
  // scoreHand always computes points, so these hold whichever tally a table uses.
  const at = (level, won) => scoreHand({ contract: { bid: `${level}S` }, declarer: S, partner: N, tricksWon: [won - 3, 13 - won, 3, 0] });
  const table = [
    [1, 7, 1, 7],
    [2, 8, 2, 6],
    [3, 9, 4, 5],
    [4, 10, 8, 4],
    [5, 11, 16, 3],
    [6, 12, 32, 2],
    [7, 13, 64, 1],
  ];
  for (const [level, target, x, d] of table) {
    test(`${38 + level}. level ${level}, target ${target}: each partner ${x}, defenders need ${d}`, () => {
      const r = at(level, target);
      assert.equal(r.needed, target);
      assert.equal(r.defendersNeeded, d);
      assert.equal(r.made, true);
      assert.deepEqual(r.points, [x, 0, x, 0]);
      const short = at(level, target - 1);
      assert.equal(short.made, false, `${d} defensive tricks defeat it`);
      assert.equal(short.defenderTricks, d);
    });
  }
});

describe('catalogue: scoring and session', () => {
  const score = (bid, declTricks) => scoreHand({ contract: { bid }, declarer: S, partner: N, tricksWon: [declTricks, 13 - declTricks, 0, 0] });

  test('46. level 2 taking 10: each partner 2, no overtrick bonus', () => {
    assert.deepEqual(score('2H', 10).points, [2, 0, 2, 0]);
  });

  test('47. level 4 taking 8: two undertricks give each defender 2; declarer side 0, never negative', () => {
    const r = score('4H', 8);
    assert.deepEqual(r.points, [0, 2, 0, 2]);
    assert.ok(r.points.every((p) => p >= 0));
  });

  test('48. level 7 taking 5: eight undertricks give each defender 128', () => {
    assert.deepEqual(score('7NT', 5).points, [0, 128, 0, 128]);
  });

  test('49. sessions of four scored deals, washes excluded, highest total wins, ties shared', () => {
    // A wash redeals inside the same game, so a session only ever counts hands that reached a result.
    let s = newGame({ seed: 'cat-49', dealer: N, config: { washRule: 'optional', washThreshold: 4 } });
    const washer = [0, 1, 2, 3].find((p) => canWash(playerView(s, p), p));
    if (washer !== undefined) {
      const dealBefore = s.dealNumber;
      s = applyAction(s, { type: 'wash', player: washer });
      assert.equal(s.dealNumber, dealBefore + 1);
      assert.equal(s.result, null, 'a washed deal has no result to count');
    }
    let m = newMatch(4);
    const fake = (winners) => ({ phase: 'done', config: { scoring: 'hands' }, result: { winners, points: [0, 0, 0, 0] } });
    for (const w of [[S, N], [W, E], [S, W], [N, E]]) m = recordHand(m, fake(w));
    assert.equal(matchOver(m), true, 'four scored deals end the session');
    assert.deepEqual(matchWinners(m), [S, W, N, E], 'ties are shared');
  });

  test('sanity: the fixtures use 52 distinct cards', () => {
    assert.deepEqual(new Set(HANDS.flat()), new Set(fullDeck()));
  });
});
