// The play heuristics kept from the bot-strategy research: draw trumps, singleton lead, top of sequence.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { choosePlay, TUNING } from '../engine/bots.js';

/** A minimal playerView for a seat about to lead. */
const leadView = ({ you = 0, declarer = 0, trump = 'S', hand, partnerCard = 'AH', partner = null, tricks = [] }) => ({
  you,
  declarer,
  trump,
  hand,
  partnerCard,
  partner,
  tricks,
  trick: [],
  phase: 'play',
  turn: you,
});
const trickOf = (...cards) => ({ leader: 1, cards: cards.map((card, i) => ({ player: (1 + i) % 4, card })), winner: 1 });

describe('bot play heuristics', () => {
  test('declarer draws trumps while the opponents may still hold some', () => {
    // Called card is in a suit the declarer doesn't hold, so there's no lead toward the partner to make first.
    const hand = ['AS', 'KS', '5S', 'QH', '4H', '3D'];
    assert.equal(choosePlay(leadView({ hand, partnerCard: 'AC' }), hand), 'AS');
  });

  test('…but stops once every other trump has been played', () => {
    const hand = ['AS', 'KS', '5S', 'QH', '4H', '3D'];
    const others = ['QS', 'JS', 'TS', '9S', '8S', '7S', '6S', '4S', '3S', '2S'];
    const tricks = [];
    for (let i = 0; i < others.length; i += 2) tricks.push(trickOf(others[i], others[i + 1], '2C', '3C'));
    const card = choosePlay(leadView({ hand, tricks, partnerCard: 'AC' }), hand);
    assert.notEqual(card[1], 'S');
  });

  test('a defender with trumps leads a low side-suit singleton', () => {
    const hand = ['5S', '9C', '8D', '7D', '6D', 'QH', '4H'];
    assert.equal(choosePlay(leadView({ you: 1, declarer: 0, hand }), hand), '9C');
  });

  test('…but not a singleton king (it may win later) or without trumps', () => {
    assert.notEqual(choosePlay(leadView({ you: 1, hand: ['5S', 'KC', '8D', '7D', '6D'] }), ['5S', 'KC', '8D', '7D', '6D']), 'KC');
    const noTrumps = ['9C', '8D', '7D', '6D', 'QH', '4H'];
    assert.notEqual(choosePlay(leadView({ you: 1, hand: noTrumps }), noTrumps), '9C');
  });

  test('top of a sequence from the longest suit', () => {
    const hand = ['KD', 'QD', '5D', '4D', '7C', '6C', '8H', '7H'];
    assert.equal(choosePlay(leadView({ you: 1, trump: null, hand }), hand), 'KD');
  });

  test('switching a heuristic off restores the old choice', () => {
    const hand = ['KD', 'QD', '5D', '4D', '7C', '6C', '8H', '7H'];
    TUNING.topOfSequence = false;
    try {
      assert.equal(choosePlay(leadView({ you: 1, trump: null, hand }), hand), '4D');
    } finally {
      TUNING.topOfSequence = true;
    }
  });
});
