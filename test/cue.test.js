// What a lesson shows at each move instead of a sentence (web/cue.js): the coach's own move, a label of at
// most six words and a picture, at every move of the three fixed deals.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { lessonCue, moveKey, longestSuit, lockedCards, wordCount, LABEL_WORDS } from '../web/cue.js';
import { LESSONS } from '../web/lessons.js';
import { DEFAULT_CONFIG } from '../engine/rules.js';
import { replay } from './helpers/replay.js';

const NAMES = ['You', 'West', 'North', 'East'];

/** Every cue of one hand played with the coach's moves. */
function cues(seed, dealer) {
  const seen = new Set();
  const out = [];
  const { lines } = replay(seed, dealer, DEFAULT_CONFIG, (view, c) => out.push({ view, action: c.action, ...lessonCue(view, c.action, NAMES, seen) }));
  assert.equal(out.length, lines.length);
  return out;
}

const check = (c) => {
  assert.equal(c.glow, moveKey(c.action), 'it glows the move the coach explains');
  assert.ok(c.pic.length > 0, `a picture: ${c.label}`);
  assert.ok(wordCount(c.label) <= LABEL_WORDS, `${wordCount(c.label)} words: ${c.label}`);
  assert.doesNotMatch(c.label, /[.!?]|undefined|null/, `a label, not a sentence: ${c.label}`);
  assert.notEqual(c.label, 'Try the glowing card', `no reason drawn for ${c.glow}`);
};

describe('lesson cues', () => {
  LESSONS.forEach((l) => {
    test(`${l.title}: every move of yours has a glow, a picture and a few words`, () => {
      const all = cues(l.seed, l.dealer);
      assert.ok(all.length >= 14);
      all.forEach(check);
      for (const once of ['lock', 'unlocked', 'reveal']) assert.ok(all.filter((c) => c.kind === once).length <= 1, `${once} is shown once`);
    });
  });

  test('the ideas come up where they matter', () => {
    const [bidding, partner, tricks] = LESSONS.map((l) => cues(l.seed, l.dealer));
    const kinds = (all) => new Set(all.map((c) => c.kind));
    for (const k of ['bid', 'callPartner', 'lock', 'trump', 'unlocked', 'reveal']) assert.ok(kinds(bidding).has(k), `lesson 1: ${k}`);
    for (const k of ['callPartner', 'reveal', 'trump']) assert.ok(kinds(partner).has(k), `lesson 2: ${k}`);
    for (const k of ['pass', 'follow', 'trump', 'reveal']) assert.ok(kinds(tricks).has(k), `lesson 3: ${k}`);
    // A 1-level bid is 7 filled pips; the first time, with what one pip is.
    const [first, second] = bidding.filter((c) => c.kind === 'bid');
    assert.equal(first.pic.find((p) => p.t === 'pips').n, 7);
    assert.ok(first.pic.some((p) => p.t === 'trick') && !second.pic.some((p) => p.t === 'trick'));
    assert.equal(second.pic.find((p) => p.t === 'pips').n, 8);
    // The lock comes before the unlock.
    assert.ok(bidding.findIndex((c) => c.kind === 'lock') < bidding.findIndex((c) => c.kind === 'unlocked'));
  });

  test('on any deal, at most six words and always a reason drawn', () => {
    for (let i = 0; i < 120; i++) cues(`cue-${i}`, i % 4).forEach(check);
  });

  test('the longest suit, and the trumps that are locked', () => {
    assert.equal(longestSuit(['KS', 'QS', '2H', '3H', '4H', '2C']), 'H');
    assert.equal(longestSuit(['AS', 'KS', '2H', '3H']), 'S', 'between equals, the better cards');
    const view = { phase: 'play', trump: 'D', trumpBroken: false, trick: [], config: DEFAULT_CONFIG, hand: ['2D', '5D', 'KS'] };
    assert.deepEqual(lockedCards(view), ['2D', '5D']);
    assert.deepEqual(lockedCards({ ...view, trumpBroken: true }), []);
    assert.deepEqual(lockedCards({ ...view, hand: ['2D'] }), [], 'all trumps: nothing is locked');
  });
});
