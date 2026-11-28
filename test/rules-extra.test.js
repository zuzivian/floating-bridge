// Extra coverage: auction edge cases, trump and partner-call rules, scoring boundaries.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  newGame,
  applyAction,
  legalBids,
  legalPlays,
  callableCards,
  scoreHand,
  tricksNeeded,
  playerView,
  RulesError,
} from '../engine/rules.js';
import { fullDeck } from '../engine/cards.js';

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
const act = (s, ...actions) => actions.reduce((st, a) => applyAction(st, a), s);
const P = (player) => ({ type: 'pass', player });
const B = (player, bid) => ({ type: 'bid', player, bid });

describe('auction edge cases', () => {
  test('a new bid resets the pass count', () => {
    let s = act(game(), B(0, '1C'), P(1), P(2), B(3, '1D'), P(0), P(1));
    assert.equal(s.phase, 'bidding');
    assert.equal(s.passesSinceBid, 2);
    s = act(s, P(2));
    assert.equal(s.phase, 'partner');
    assert.equal(s.declarer, 3);
  });

  test('the auction log records every call in order', () => {
    const s = act(game(), P(0), B(1, '1H'), B(2, '2C'), P(3));
    assert.deepEqual(s.auction, [
      { player: 0, bid: null },
      { player: 1, bid: '1H' },
      { player: 2, bid: '2C' },
      { player: 3, bid: null },
    ]);
  });

  test('the declarer is the last bidder', () => {
    const s = act(game(), B(0, '1C'), B(1, '1S'), B(2, '2H'), P(3), P(0), P(1));
    assert.equal(s.declarer, 2);
    assert.equal(s.contract.bid, '2H');
    assert.equal(s.trump, 'H');
  });

  test('a player may bid again after passing', () => {
    const s = act(game(), P(0), B(1, '1C'), P(2), P(3), B(0, '1NT'));
    assert.equal(s.highBid, '1NT');
    assert.equal(s.declarer, 0);
  });

  test('malformed bids are rejected', () => {
    for (const bad of ['1N', '1nt', '', '1', 'NT', '1Z', '01C', '1CC']) {
      assert.throws(() => act(game(), B(0, bad)), RulesError, bad);
    }
  });

  test('legal bids shrink as the auction rises', () => {
    let s = game();
    assert.equal(legalBids(s).length, 35);
    s = act(s, B(0, '1C'));
    assert.equal(legalBids(s).length, 34);
    s = act(s, B(1, '3NT'));
    assert.equal(legalBids(s)[0], '4C');
    assert.equal(legalBids(s).length, 20);
  });

  test('card play and partner calls are rejected during bidding', () => {
    const s = game();
    assert.throws(() => act(s, { type: 'play', player: 0, card: 'AS' }), /Not in play/);
    assert.throws(() => act(s, { type: 'callPartner', player: 0, card: 'QH' }), /Not calling partner/);
    assert.deepEqual(legalPlays(s, 0), []);
    assert.deepEqual(callableCards(s), []);
  });
});

describe('partner call and trumps', () => {
  const won = (bid, declarer = 0, config = {}) => {
    let s = game(config);
    for (let p = 0; p < declarer; p++) s = act(s, P(p));
    s = act(s, B(declarer, bid));
    for (let i = 1; i <= 3; i++) s = act(s, P((declarer + i) % 4));
    return s;
  };

  test('callable cards are exactly the 39 the declarer does not hold', () => {
    const s = won('1S');
    const callable = new Set(callableCards(s));
    assert.equal(callable.size, 39);
    for (const c of HANDS[0]) assert.ok(!callable.has(c));
    for (const c of fullDeck()) if (!HANDS[0].includes(c)) assert.ok(callable.has(c));
  });

  test('the partner card may be a trump', () => {
    const s = act(won('1S'), { type: 'callPartner', player: 0, card: '7S' });
    assert.equal(s.partner, 1);
  });

  test('the reveal event fires once, when the partner card is played', () => {
    let s = act(won('1NT'), { type: 'callPartner', player: 0, card: 'QH' });
    s = act(s, { type: 'play', player: 0, card: 'AH' }, { type: 'play', player: 1, card: '7H' });
    assert.equal(s.partnerRevealed, false);
    assert.equal(playerView(s, 0).partner, null);
    s = act(s, { type: 'play', player: 2, card: '2H' }, { type: 'play', player: 3, card: '2C' });
    // Seat 0 won; lead hearts again and seat 1 drops the queen.
    s = act(s, { type: 'play', player: 0, card: 'KH' }, { type: 'play', player: 1, card: 'QH' });
    assert.equal(s.partnerRevealed, true);
    assert.equal(s.events.filter((e) => e.type === 'partnerRevealed').length, 1);
    assert.equal(playerView(s, 0).partner, 1);
    assert.equal(playerView(s, 3).partner, 1);
  });

  test('no-trump has no trump-breaking restriction', () => {
    const s = act(won('1NT', 1), { type: 'callPartner', player: 1, card: 'AS' });
    assert.equal(s.trump, null);
    assert.equal(s.turn, 1);
    assert.equal(legalPlays(s, 1).length, 13);
  });

  test('discarding a trump when void breaks trumps, then trumps may be led', () => {
    // Seat 1 declares hearts; seat 2 leads spades (6S), seat 3 follows, seat 0 wins with AS, seat 1 follows 7S.
    let s = act(won('1H', 1), { type: 'callPartner', player: 1, card: 'AS' });
    s = act(s, { type: 'play', player: 2, card: '6S' }, { type: 'play', player: 3, card: '2S' });
    s = act(s, { type: 'play', player: 0, card: 'AS' }, { type: 'play', player: 1, card: '7S' });
    assert.equal(s.trumpBroken, false);
    // Seat 0 leads spades again; seat 1 is now void and trumps in.
    s = act(s, { type: 'play', player: 0, card: 'KS' });
    assert.ok(legalPlays(s, 1).includes('7H'));
    s = act(s, { type: 'play', player: 1, card: '7H' });
    assert.equal(s.trumpBroken, true);
    s = act(s, { type: 'play', player: 2, card: '8C' }, { type: 'play', player: 3, card: '3S' });
    assert.equal(s.tricks.at(-1).winner, 1);
    assert.ok(legalPlays(s, 1).includes('QH'), 'trumps can be led once broken');
  });

  test('a void player may discard any suit instead of trumping', () => {
    let s = act(won('1H', 1), { type: 'callPartner', player: 1, card: 'AS' });
    s = act(s, { type: 'play', player: 2, card: '6S' }, { type: 'play', player: 3, card: '2S' });
    s = act(s, { type: 'play', player: 0, card: 'AS' }, { type: 'play', player: 1, card: '7S' });
    s = act(s, { type: 'play', player: 0, card: 'KS' });
    s = act(s, { type: 'play', player: 1, card: '9C' }); // discard, not trump
    assert.equal(s.trumpBroken, false);
  });
});

describe('scoring boundaries', () => {
  const finished = (bid, declarer, partner, tricksWon) => ({
    contract: { bid },
    declarer,
    partner,
    tricksWon,
  });

  test('needed tricks for every level', () => {
    for (let level = 1; level <= 7; level++) {
      const r = scoreHand(finished(`${level}S`, 0, 2, [7, 0, 6, 0]));
      assert.equal(r.needed, 6 + level);
      assert.equal(r.defendersNeeded, 8 - level);
      assert.equal(tricksNeeded(`${level}NT`), 6 + level);
    }
  });

  test('exactly the needed tricks makes; one fewer is defeated', () => {
    let r = scoreHand(finished('3S', 0, 2, [5, 1, 4, 3]));
    assert.equal(r.declarerTricks, 9);
    assert.equal(r.made, true);
    assert.deepEqual(r.winners, [0, 2]);
    r = scoreHand(finished('3S', 0, 2, [5, 1, 3, 4]));
    assert.equal(r.declarerTricks, 8);
    assert.equal(r.made, false);
    assert.deepEqual(r.winners, [1, 3]);
    assert.equal(r.defenderTricks, 5);
  });

  test('declarer and partner need not sit opposite', () => {
    const r = scoreHand(finished('1H', 2, 3, [3, 3, 4, 3]));
    assert.deepEqual(r.declarerSide, [2, 3]);
    assert.deepEqual(r.defenders, [0, 1]);
    assert.equal(r.made, true);
  });

  test('playing alone: one seat against three', () => {
    const r = scoreHand(finished('1C', 1, 1, [2, 7, 2, 2]));
    assert.deepEqual(r.declarerSide, [1]);
    assert.deepEqual(r.defenders, [0, 2, 3]);
    assert.equal(r.made, true);
    assert.deepEqual(r.winners, [1]);
  });
});
