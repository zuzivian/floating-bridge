// "Learn floating bridge in 3 hands": each lesson's deal brings up its skill when played with the
// coach's own moves, under the standard rules.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { LESSONS, lessonState, lessonLabel, lessonNow } from '../web/lessons.js';
import { replay } from './helpers/replay.js';

const plainBid = (s) => s.events.filter((e) => e.type === 'bid' && e.player === 0).length;

describe('lessons', () => {
  test('three lessons, in order: bidding, calling a partner, trick play; each a different deal', () => {
    assert.deepEqual(LESSONS.map((l) => l.id), ['bidding', 'partner', 'tricks']);
    assert.equal(new Set(LESSONS.map((l) => `${l.seed}/${l.dealer}`)).size, 3);
  });

  for (const l of LESSONS) {
    test(`${l.title}: dealt once, plays to the end, no wash or pass-out`, () => {
      const { s } = replay(l.seed, l.dealer);
      assert.equal(s.phase, 'done');
      assert.ok(!s.events.some((e) => e.type === 'wash' || e.type === 'passedOut'));
    });
  }

  test('Bidding: you bid, and win the auction', () => {
    const { s, seen } = replay(LESSONS[0].seed, LESSONS[0].dealer);
    assert.ok(seen.has('bid'));
    assert.ok(plainBid(s) >= 1, 'South bids');
    assert.equal(s.declarer, 0);
  });

  test('Calling a partner: you declare, call a card someone else holds, and it shows up in play', () => {
    const { s, seen } = replay(LESSONS[1].seed, LESSONS[1].dealer);
    assert.equal(s.declarer, 0);
    assert.notEqual(s.partner, 0, 'a partner to find');
    assert.ok(seen.has('callPartner') && seen.has('reveal'));
  });

  test('Trick play: you defend, follow suit and trump in', () => {
    const { s, seen } = replay(LESSONS[2].seed, LESSONS[2].dealer);
    assert.notEqual(s.declarer, 0, 'someone else declares');
    assert.notEqual(s.partner, 0, 'and you are not their partner');
    assert.ok(seen.has('follow') && seen.has('trump'));
  });

  test('plain words: up to three short sentences of intro, one line when done', () => {
    for (const l of LESSONS) {
      assert.ok(l.intro.length >= 1 && l.intro.length <= 3);
      for (const t of l.intro) assert.ok(t.length <= 140 && /[.!?]$/.test(t), t);
      assert.ok(l.done.length <= 140, l.done);
    }
  });

  test('words a beginner meets in lesson 1 are explained before the first bid', () => {
    const intro = LESSONS[0].intro.join(' ');
    assert.match(intro, /trick is one card from each player/);
    assert.match(intro, /trumps, the suit that beats the others/);
    assert.match(intro, /points: ace 4, king 3, queen 2, jack 1/);
    // The holder of the called card knows from the start, so "nobody knows" was wrong.
    assert.doesNotMatch(LESSONS[1].intro.join(' '), /nobody knows/i);
  });

  test('the label above the table says what is happening, not only what the lesson is called', () => {
    assert.deepEqual(['bidding', 'partner', 'play', 'done'].map((p) => lessonNow(0, p)), ['Lesson 1 of 3 · Bidding', 'Lesson 1 of 3 · Calling a partner', 'Lesson 1 of 3 · Card play', 'Lesson 1 of 3 · Card play']);
  });

  test('"trumps are broken" is explained in lesson 1, before lesson 2 stops you leading one', () => {
    const { lines } = replay(LESSONS[0].seed, LESSONS[0].dealer);
    const not = lines.findIndex((t) => /can't be led until broken \(none played yet\)/.test(t));
    const now = lines.findIndex((t) => /^Trumps are broken, so you can lead them/.test(t));
    assert.ok(not >= 0 && now > not, lines.join('\n'));
  });

  test('progress: stored count, clamped; next lesson or null', () => {
    assert.deepEqual(lessonState(null), { done: 0, next: 0 });
    assert.deepEqual(lessonState('1'), { done: 1, next: 1 });
    assert.deepEqual(lessonState('3'), { done: 3, next: null });
    assert.deepEqual(lessonState('9'), { done: 3, next: null });
    assert.deepEqual(lessonState('junk'), { done: 0, next: 0 });
    assert.equal(lessonLabel(1), 'Lesson 2 of 3: Calling a partner');
  });
});

import { menuLabel as _menuLabel } from '../web/lessons.js';
test('menuLabel follows progress', () => {
  assert.equal(_menuLabel(0), 'Learn in 3 hands');
  assert.equal(_menuLabel(1), 'Continue lessons (1 of 3 done)');
  assert.equal(_menuLabel(2), 'Continue lessons (2 of 3 done)');
  assert.equal(_menuLabel(3), 'Replay the lessons');
});
