// The coach: one sentence of why for the hinted move, and the guided first hand's seed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView, DEFAULT_CONFIG } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { coach, plainHint, withFallback, GUIDED, MOMENTS } from '../web/coach.js';
import { replay } from './helpers/replay.js';

const ONE_SENTENCE = /^[^.!?]+[.!?]$/;

describe('the guided first hand', () => {
  test('its seed reaches every teaching moment under the standard rules, with South declaring', () => {
    const { s, seen } = replay(GUIDED.seed, GUIDED.dealer);
    assert.equal(s.phase, 'done');
    assert.equal(s.declarer, 0, 'the player wins the auction');
    assert.notEqual(s.partner, 0, 'and has a partner to find');
    for (const m of MOMENTS) assert.ok(seen.has(m), `teaches ${m}`);
    assert.ok(!s.events.some((e) => e.type === 'wash' || e.type === 'passedOut'), 'dealt once, no reshuffle');
  });

  test('under other rules the plan may not hold, but every move still gets a line (never a broken script)', () => {
    for (const config of [
      { ...DEFAULT_CONFIG, washRule: 'auto' },
      { ...DEFAULT_CONFIG, trumpMustBeBroken: false, noTrumpLeader: 'left' },
      { ...DEFAULT_CONFIG, allowCallOwnCard: true, revealWhenDefendersNeedOne: true, washThreshold: 3 },
    ]) {
      const { s, lines } = replay(GUIDED.seed, GUIDED.dealer, config);
      assert.equal(s.phase, 'done');
      assert.ok(lines.length > 0);
      for (const t of lines) assert.match(t, ONE_SENTENCE);
    }
  });

  test('on any deal, every line is one short sentence (readable at 390 px)', () => {
    let n = 0;
    for (let i = 0; i < 60; i++) {
      const { lines } = replay(`any-${i}`, i % 4);
      for (const t of lines) {
        assert.match(t, ONE_SENTENCE, t);
        assert.ok(t.length <= 130, `${t.length} chars: ${t}`);
        n++;
      }
    }
    assert.ok(n > 300, `checked ${n} lines`);
  });
});

describe('coach lines', () => {
  const base = { phase: 'play', turn: 0, trick: [], tricks: [], trump: 'S', trumpBroken: false, config: { ...DEFAULT_CONFIG }, events: [], auction: [], highBid: '2S', declarer: 1, partner: null, handCounts: [3, 3, 3, 3], tricksWon: [0, 0, 0, 0] };

  test('following suit, trumping, throwing away, and leading before trumps are broken', () => {
    const follow = coach({ ...base, hand: ['2H', 'KH', '3C'], trick: [{ player: 3, card: 'QH' }] }, 0);
    assert.equal(follow.moment, 'follow');
    assert.match(follow.text, /must follow suit.*heart/);
    const trump = coach({ ...base, hand: ['2S', '3C', '4C'], trick: [{ player: 3, card: 'QH' }] }, 0);
    assert.ok(['trump', 'discard'].includes(trump.moment));
    const lead = coach({ ...base, hand: ['2S', '3C', '4D'] }, 0);
    assert.equal(lead.moment, 'lead');
    assert.match(lead.text, /can't be led until/);
  });

  test('not your move: no line', () => {
    assert.equal(coach({ ...base, turn: 2, hand: ['2H'] }, 0), null);
    assert.equal(coach(null, 0), null);
  });

  test('if it cannot explain a move truthfully, it gives the plain hint instead', () => {
    const a = { type: 'play', card: 'QH' };
    assert.equal(withFallback(a, () => { throw new Error('unreadable view'); }).text, 'Hint: play the queen of hearts.');
    assert.equal(withFallback(a, () => 'Two sentences. Too long.').text, 'Hint: play the queen of hearts.', 'never more than one sentence');
    assert.equal(withFallback(a, () => '').text, 'Hint: play the queen of hearts.');
    assert.equal(withFallback(a, () => 'Play the queen: it wins.').text, 'Play the queen: it wins.');
    assert.equal(coach({ ...base, hand: ['2H', 'KH'], trick: [{ player: 3, card: null }] }, 0), null, 'no move at all: no line, rather than a wrong one');
    assert.equal(plainHint({ type: 'pass' }), 'Hint: pass.');
    assert.equal(plainHint(null), '');
  });
});
