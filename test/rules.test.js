import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { fullDeck, handPoints, sortHand, cardLabel } from '../engine/cards.js';
import { mulberry32, hashSeed, shuffle } from '../engine/rng.js';
import {
  newGame,
  applyAction,
  dealHands,
  legalBids,
  legalPlays,
  callableCards,
  trickWinnerIndex,
  bidRank,
  parseBid,
  tricksNeeded,
  canWash,
  playerView,
  RulesError,
  ALL_BIDS,
} from '../engine/rules.js';

const act = (s, a) => applyAction(s, a);
const pass = (s, player) => act(s, { type: 'pass', player });
const bid = (s, player, b) => act(s, { type: 'bid', player, bid: b });

/** Hands where nobody can wash (so tests aren't affected by washRule). */
const STRONG_HANDS = [
  // 0: spades
  ['AS', 'KS', 'QS', 'JS', 'TS', '9S', '8S', 'AH', 'KH', 'AD', 'KD', 'AC', 'KC'],
  // 1: hearts
  ['QH', 'JH', 'TH', '9H', '8H', '7H', 'QD', 'JD', 'QC', 'JC', 'TC', '9C', '7S'],
  // 2
  ['6H', '5H', '4H', '3H', '2H', 'TD', '9D', '8D', '7D', '6D', '8C', '7C', '6S'],
  // 3
  ['5S', '4S', '3S', '2S', '5D', '4D', '3D', '2D', '6C', '5C', '4C', '3C', '2C'],
];

/** Start a game with fixed hands (dealer 3 so seat 0 bids first). */
function fixedGame(hands = STRONG_HANDS, config = {}) {
  const s = newGame({ seed: 1, dealer: 3, config: { washRule: 'off', ...config } });
  return { ...s, hands: hands.map((h) => [...h]) };
}

/** Run an auction where `declarer` bids `contract` and everyone else passes. */
function auction(s, declarer, contract) {
  let p = s.turn;
  while (p !== declarer) {
    s = pass(s, p);
    p = (p + 1) % 4;
  }
  s = bid(s, declarer, contract);
  for (let i = 1; i <= 3; i++) s = pass(s, (declarer + i) % 4);
  return s;
}

describe('cards', () => {
  test('deck has 52 unique cards', () => {
    const d = fullDeck();
    assert.equal(d.length, 52);
    assert.equal(new Set(d).size, 52);
  });

  test('hand points: A4 K3 Q2 J1 plus length over 4', () => {
    assert.equal(handPoints(['AS', 'KH', 'QD', 'JC']), 10);
    // 6 spades = +2; AS = 4
    assert.equal(handPoints(['AS', '2S', '3S', '4S', '5S', '6S', '2H', '3H', '4H', '2D', '3D', '2C', '3C']), 6);
    assert.equal(handPoints(['2S', '3S', '4S', '2H', '3H', '4H', '5H', '2D', '3D', '4D', '2C', '3C', '4C']), 0);
  });

  test('sortHand and labels', () => {
    assert.deepEqual(sortHand(['2D', 'AS', 'TH', 'KS', '3C']), ['AS', 'KS', 'TH', '3C', '2D']);
    assert.equal(cardLabel('TH'), '10♥');
  });
});

describe('seeded dealing', () => {
  test('same seed gives same deal, different seed differs', () => {
    assert.deepEqual(dealHands(42), dealHands(42));
    assert.notDeepEqual(dealHands(42), dealHands(43));
  });

  test('deal gives 4 hands of 13 covering the deck', () => {
    const hands = dealHands(7);
    assert.equal(hands.length, 4);
    for (const h of hands) assert.equal(h.length, 13);
    assert.deepEqual(new Set(hands.flat()), new Set(fullDeck()));
  });

  test('rng is deterministic and in range', () => {
    const a = mulberry32(hashSeed('x'));
    const b = mulberry32(hashSeed('x'));
    for (let i = 0; i < 100; i++) {
      const v = a();
      assert.equal(v, b());
      assert.ok(v >= 0 && v < 1);
    }
    assert.equal(shuffle([1, 2, 3, 4], mulberry32(1)).length, 4);
  });

  test('newGame is reproducible from its seed', () => {
    assert.deepEqual(newGame({ seed: 'abc' }).hands, newGame({ seed: 'abc' }).hands);
  });
});

describe('bids', () => {
  test('bid order: clubs < diamonds < hearts < spades < no-trump, then level', () => {
    assert.ok(bidRank('1C') < bidRank('1D'));
    assert.ok(bidRank('1D') < bidRank('1H'));
    assert.ok(bidRank('1H') < bidRank('1S'));
    assert.ok(bidRank('1S') < bidRank('1NT'));
    assert.ok(bidRank('1NT') < bidRank('2C'));
    assert.equal(ALL_BIDS.length, 35);
    assert.equal(ALL_BIDS[34], '7NT');
    assert.deepEqual(parseBid('3NT'), { level: 3, strain: 'NT' });
    assert.throws(() => parseBid('8C'), RulesError);
    assert.throws(() => parseBid('0S'), RulesError);
  });

  test('tricks needed is 6 + level', () => {
    assert.equal(tricksNeeded('1C'), 7);
    assert.equal(tricksNeeded('7NT'), 13);
  });
});

describe('auction', () => {
  test('player left of dealer bids first', () => {
    assert.equal(newGame({ seed: 1, dealer: 2, config: { washRule: 'off' } }).turn, 3);
  });

  test('must bid higher, in turn', () => {
    let s = fixedGame();
    assert.throws(() => bid(s, 1, '1C'), /Not your turn/);
    s = bid(s, 0, '1H');
    assert.throws(() => bid(s, 1, '1D'), /higher/);
    assert.throws(() => bid(s, 1, '1H'), /higher/);
    assert.equal(legalBids(s)[0], '1S');
    s = bid(s, 1, '1S');
    assert.equal(s.highBid, '1S');
    assert.equal(s.declarer, 1);
  });

  test('three consecutive passes after a bid end the auction', () => {
    let s = fixedGame();
    s = bid(s, 0, '1C');
    s = bid(s, 1, '1H');
    s = pass(s, 2);
    s = pass(s, 3);
    assert.equal(s.phase, 'bidding');
    s = bid(s, 0, '2S');
    s = pass(s, 1);
    s = pass(s, 2);
    assert.equal(s.phase, 'bidding');
    s = pass(s, 3);
    assert.equal(s.phase, 'partner');
    assert.equal(s.declarer, 0);
    assert.equal(s.trump, 'S');
    assert.deepEqual(s.contract, { bid: '2S', level: 2, strain: 'S', declarer: 0 });
    assert.equal(s.turn, 0);
  });

  test('first bidder can pass and others can still bid', () => {
    let s = fixedGame();
    s = pass(s, 0);
    s = pass(s, 1);
    s = bid(s, 2, '1D');
    s = pass(s, 3);
    s = pass(s, 0);
    assert.equal(s.phase, 'bidding');
    s = pass(s, 1);
    assert.equal(s.phase, 'partner');
    assert.equal(s.declarer, 2);
  });

  test('four passes with no bid redeals', () => {
    let s = newGame({ seed: 5, dealer: 3, config: { washRule: 'off' } });
    const before = s.hands;
    for (let p = 0; p < 4; p++) s = pass(s, p);
    assert.equal(s.phase, 'bidding');
    assert.equal(s.dealNumber, 1);
    assert.notDeepEqual(s.hands, before);
    assert.ok(s.events.some((e) => e.type === 'passedOut'));
  });

  test('7NT can only be followed by passes', () => {
    let s = fixedGame();
    s = bid(s, 0, '7NT');
    assert.deepEqual(legalBids(s), []);
    assert.throws(() => bid(s, 1, '7NT'), RulesError);
  });

  test('actions outside the bidding phase are rejected', () => {
    let s = auction(fixedGame(), 0, '1S');
    assert.throws(() => pass(s, 0), /Not in bidding/);
    assert.throws(() => act(s, { type: 'play', player: 0, card: 'AS' }), /Not in play/);
    assert.throws(() => act(s, { type: 'nope', player: 0 }), /Unknown action/);
    assert.throws(() => act(s, { type: 'pass' }), /invalid player/);
  });
});

describe('partner call', () => {
  test('declarer names a card; partner is whoever holds it', () => {
    let s = auction(fixedGame(), 0, '1S');
    assert.throws(() => act(s, { type: 'callPartner', player: 1, card: 'QH' }), /Only the declarer/);
    assert.throws(() => act(s, { type: 'callPartner', player: 0, card: 'AS' }), /Cannot call/);
    assert.throws(() => act(s, { type: 'callPartner', player: 0, card: 'ZZ' }), /Bad card/);
    assert.equal(callableCards(s).length, 39);
    s = act(s, { type: 'callPartner', player: 0, card: 'QH' });
    assert.equal(s.phase, 'play');
    assert.equal(s.partnerCard, 'QH');
    assert.equal(s.partner, 1);
    assert.equal(s.partnerRevealed, false);
  });

  test('declarer may call own card only when allowed', () => {
    let s = auction(fixedGame(STRONG_HANDS, { allowCallOwnCard: true }), 0, '1S');
    assert.equal(callableCards(s).length, 52);
    s = act(s, { type: 'callPartner', player: 0, card: 'AS' });
    assert.equal(s.partner, 0);
  });

  test('opening lead: left of declarer in a suit contract, declarer in no-trump', () => {
    let s = act(auction(fixedGame(), 0, '1S'), { type: 'callPartner', player: 0, card: 'QH' });
    assert.equal(s.turn, 1);
    s = act(auction(fixedGame(), 0, '1NT'), { type: 'callPartner', player: 0, card: 'QH' });
    assert.equal(s.turn, 0);
  });
});

describe('trick play', () => {
  const ready = (contract = '1S', config = {}, hands = STRONG_HANDS, declarer = 0) =>
    act(auction(fixedGame(hands, config), declarer, contract), {
      type: 'callPartner',
      player: declarer,
      card: declarer === 1 ? 'AS' : 'QH',
    });

  test('must follow suit when able', () => {
    let s = ready('1NT'); // declarer 0 leads
    s = act(s, { type: 'play', player: 0, card: 'AH' });
    assert.deepEqual(legalPlays(s, 1), ['QH', 'JH', 'TH', '9H', '8H', '7H']);
    assert.throws(() => act(s, { type: 'play', player: 1, card: 'QD' }), /follow suit/);
    assert.throws(() => act(s, { type: 'play', player: 2, card: '6H' }), /Not your turn/);
    assert.throws(() => act(s, { type: 'play', player: 1, card: 'AS' }), /do not hold/);
    s = act(s, { type: 'play', player: 1, card: '7H' });
    s = act(s, { type: 'play', player: 2, card: '2H' });
    // Seat 3 has no hearts: anything goes.
    assert.equal(legalPlays(s, 3).length, 13);
    s = act(s, { type: 'play', player: 3, card: '2C' });
    assert.equal(s.tricks.length, 1);
    assert.equal(s.tricks[0].winner, 0);
    assert.equal(s.turn, 0);
    assert.deepEqual(s.tricksWon, [1, 0, 0, 0]);
  });

  test('trumps cannot be led until broken, unless only trumps are held', () => {
    // Hearts trump, seat 1 declares; seat 2 leads.
    let s = ready('1H', {}, STRONG_HANDS, 1);
    assert.equal(s.trump, 'H');
    assert.equal(s.turn, 2);
    assert.ok(!legalPlays(s, 2).some((c) => c[1] === 'H'));
    assert.throws(() => act(s, { type: 'play', player: 2, card: '6H' }), /not been broken/);
    // Seat 2 leads a club; seat 3 follows; seat 0 follows; seat 1 follows.
    s = act(s, { type: 'play', player: 2, card: '8C' });
    s = act(s, { type: 'play', player: 3, card: '2C' });
    s = act(s, { type: 'play', player: 0, card: 'AC' });
    s = act(s, { type: 'play', player: 1, card: '9C' });
    assert.equal(s.tricks[0].winner, 0);
    assert.equal(s.trumpBroken, false);
    // Seat 0 cannot lead a heart yet.
    assert.ok(!legalPlays(s, 0).some((c) => c[1] === 'H'));
  });

  test('ruffing breaks trumps', () => {
    // Seat 3 has no hearts; make spades trump, lead hearts, seat 3 ruffs.
    let s = ready('1S', {}, STRONG_HANDS, 0); // seat 1 leads
    s = act(s, { type: 'play', player: 1, card: 'QH' });
    assert.equal(s.partnerRevealed, true);
    s = act(s, { type: 'play', player: 2, card: '2H' });
    s = act(s, { type: 'play', player: 3, card: '2S' });
    s = act(s, { type: 'play', player: 0, card: 'AH' });
    assert.equal(s.trumpBroken, true);
    assert.equal(s.tricks[0].winner, 3);
    assert.ok(legalPlays(s, 3).includes('5S'));
  });

  test('holding only trumps lets you lead trumps', () => {
    const hands = [
      ['AS', 'KS', 'QS', 'JS', 'TS', '9S', '8S', '7S', '6S', '5S', '4S', '3S', '2S'],
      ['AH', 'KH', 'QH', 'JH', 'TH', '9H', '8H', '7H', '6H', '5H', '4H', '3H', '2H'],
      ['AD', 'KD', 'QD', 'JD', 'TD', '9D', '8D', '7D', '6D', '5D', '4D', '3D', '2D'],
      ['AC', 'KC', 'QC', 'JC', 'TC', '9C', '8C', '7C', '6C', '5C', '4C', '3C', '2C'],
    ];
    let s = act(auction(fixedGame(hands), 3, '1S'), { type: 'callPartner', player: 3, card: 'AH' });
    assert.equal(s.turn, 0);
    assert.equal(legalPlays(s, 0).length, 13);
    s = act(s, { type: 'play', player: 0, card: '2S' });
    assert.equal(s.trumpBroken, true);
  });

  test('trump-break rule can be switched off', () => {
    let s = ready('1H', { trumpMustBeBroken: false }, STRONG_HANDS, 1);
    assert.ok(legalPlays(s, 2).includes('6H'));
  });

  test('trick winner: highest trump, else highest of the led suit', () => {
    assert.equal(trickWinnerIndex(['2H', 'AH', 'KS', '3H'], null), 1);
    assert.equal(trickWinnerIndex(['2H', 'AH', 'KS', '3H'], 'S'), 2);
    assert.equal(trickWinnerIndex(['2H', 'AD', 'AC', '3H'], 'S'), 3);
    assert.equal(trickWinnerIndex(['2S', 'AH', '3S', 'AD'], 'S'), 2);
    assert.equal(trickWinnerIndex(['5D', '2C', '9C', '4D'], 'C'), 2);
  });
});

describe('scoring and full hand', () => {
  /** Play out a hand by always choosing the first legal card. */
  function playOut(s) {
    while (s.phase === 'play') s = act(s, { type: 'play', player: s.turn, card: legalPlays(s, s.turn)[0] });
    return s;
  }

  test('declarer side needs 6 + level tricks', () => {
    let s = act(auction(fixedGame(), 0, '1S'), { type: 'callPartner', player: 0, card: 'QH' });
    s = playOut(s);
    assert.equal(s.phase, 'done');
    assert.equal(s.tricks.length, 13);
    assert.equal(s.tricksWon.reduce((a, b) => a + b), 13);
    const r = s.result;
    assert.deepEqual(r.declarerSide, [0, 1]);
    assert.deepEqual(r.defenders, [2, 3]);
    assert.equal(r.needed, 7);
    assert.equal(r.defendersNeeded, 7);
    assert.equal(r.declarerTricks, s.tricksWon[0] + s.tricksWon[1]);
    assert.equal(r.made, r.declarerTricks >= 7);
    assert.deepEqual(r.winners, r.made ? [0, 1] : [2, 3]);
    assert.equal(s.turn, null);
  });

  test('7NT needs all 13 tricks', () => {
    let s = act(auction(fixedGame(), 0, '7NT'), { type: 'callPartner', player: 0, card: 'QH' });
    s = playOut(s);
    assert.equal(s.result.needed, 13);
    assert.equal(s.result.made, s.result.declarerTricks === 13);
  });

  test('playing alone counts only the declarer', () => {
    let s = auction(fixedGame(STRONG_HANDS, { allowCallOwnCard: true }), 0, '1S');
    s = playOut(act(s, { type: 'callPartner', player: 0, card: 'AS' }));
    assert.deepEqual(s.result.declarerSide, [0]);
    assert.deepEqual(s.result.defenders, [1, 2, 3]);
    assert.equal(s.result.declarerTricks, s.tricksWon[0]);
  });
});

describe('wash', () => {
  // Seat 2 holds a 0-point hand.
  const WEAK = [
    ['AS', 'KS', 'QS', 'JS', 'AH', 'KH', 'QH', 'JH', 'AD', 'KD', 'QD', 'JD', 'AC'],
    ['TS', '9S', '8S', '7S', 'TH', '9H', '8H', '7H', 'TD', '9D', '8D', 'KC', 'QC'],
    ['6S', '5S', '4S', '6H', '5H', '4H', '7D', '6D', '5D', '7C', '6C', '5C', '4C'],
    ['3S', '2S', '3H', '2H', '4D', '3D', '2D', 'JC', 'TC', '9C', '8C', '3C', '2C'],
  ];

  test('optional: a weak hand may request a redeal before the first bid', () => {
    let s = fixedGame(WEAK, { washRule: 'optional' });
    assert.equal(canWash(s, 2), true);
    assert.equal(canWash(s, 0), false);
    assert.throws(() => act(s, { type: 'wash', player: 0 }), /Wash not allowed/);
    const washed = act(s, { type: 'wash', player: 2 });
    assert.equal(washed.dealNumber, s.dealNumber + 1);
    assert.equal(washed.phase, 'bidding');
    assert.notDeepEqual(washed.hands, WEAK);
    assert.ok(washed.events.some((e) => e.type === 'wash' && e.player === 2 && e.points === 0));
  });

  test('no wash after a bid has been made', () => {
    let s = fixedGame(WEAK, { washRule: 'optional' });
    s = bid(s, 0, '1C');
    assert.equal(canWash(s, 2), false);
    assert.throws(() => act(s, { type: 'wash', player: 2 }), /Wash not allowed/);
  });

  test('off: no washes', () => {
    const s = fixedGame(WEAK, { washRule: 'off' });
    assert.equal(canWash(s, 2), false);
  });

  test('4 points is still a wash hand, 5 is not', () => {
    const four = [...WEAK];
    four[2] = ['AS', '5S', '4S', '6H', '5H', '4H', '7D', '6D', '5D', '7C', '6C', '5C', '4C'];
    assert.equal(canWash(fixedGame(four, { washRule: 'optional' }), 2), true);
    four[2] = ['AS', 'JS', '4S', '6H', '5H', '4H', '7D', '6D', '5D', '7C', '6C', '5C', '4C'];
    assert.equal(canWash(fixedGame(four, { washRule: 'optional' }), 2), false);
  });

  test('auto: no dealt hand ever has 4 or fewer points', () => {
    for (let seed = 0; seed < 200; seed++) {
      const s = newGame({ seed, config: { washRule: 'auto' } });
      for (const h of s.hands) assert.ok(handPoints(h) > 4, `seed ${seed}`);
    }
  });
});

describe('hidden information', () => {
  test('playerView hides other hands, the seed, and the partner until revealed', () => {
    let s = act(auction(fixedGame(), 0, '1S'), { type: 'callPartner', player: 0, card: 'QH' });
    const v0 = playerView(s, 0);
    assert.equal(v0.hands, undefined);
    assert.equal(v0.seed, undefined);
    assert.deepEqual(v0.hand, s.hands[0]);
    assert.deepEqual(v0.handCounts, [13, 13, 13, 13]);
    assert.equal(v0.partner, null, 'declarer does not know partner yet');
    assert.equal(v0.partnerCard, 'QH');
    assert.equal(playerView(s, 1).partner, 1, 'partner knows themself');
    assert.equal(playerView(s, 2).partner, null);
    assert.ok(!JSON.stringify(v0).includes('"KH"') || s.hands[0].includes('KH'));
    for (const c of s.hands[1]) assert.ok(!JSON.stringify(v0).includes(`"${c}"`) || c === 'QH');

    s = act(s, { type: 'play', player: 1, card: 'QH' });
    assert.equal(playerView(s, 2).partner, 1);
  });

  test('spectator view has no hand', () => {
    const v = playerView(fixedGame(), null);
    assert.deepEqual(v.hand, []);
    assert.equal(v.hands, undefined);
  });

  test('applyAction does not mutate its input', () => {
    const s = fixedGame();
    const snapshot = JSON.stringify(s);
    bid(s, 0, '1C');
    assert.equal(JSON.stringify(s), snapshot);
  });
});
