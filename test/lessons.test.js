// "Learn floating bridge in 3 hands": each lesson's deal brings up its skill when played with the
// coach's own moves, under the standard rules.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { LESSONS, lessonState, lessonLabel, quizView, COURSE } from '../web/lessons.js';
import { wordCount, answerOf, LABEL_WORDS } from '../web/cue.js';
import { bidLimit, OPENING_POINTS } from '../web/coach.js';
import { botAction } from '../engine/bots.js';
import { legalPlays, legalBids, callableCards, DEFAULT_CONFIG } from '../engine/rules.js';
import { handPoints, bidName } from '../engine/cards.js';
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

  test('plain words: up to three short sentences read out at the start, one line and a short label when done', () => {
    for (const l of LESSONS) {
      assert.ok(l.intro.length >= 1 && l.intro.length <= 3);
      for (const t of l.intro) assert.ok(t.length <= 140 && /[.!?]$/.test(t), t);
      assert.ok(l.done.length <= 140, l.done);
      assert.ok(wordCount(l.doneLabel) <= LABEL_WORDS && !/[.!?]$/.test(l.doneLabel), l.doneLabel);
      assert.ok(wordCount(l.title) <= 3, l.title);
    }
  });

  test('words a beginner meets in lesson 1 are explained before the first bid', () => {
    const intro = LESSONS[0].intro.join(' ');
    assert.match(intro, /trick is one card from each player/);
    assert.match(intro, /trumps, the suit that beats the others/);
    assert.match(intro, /ace 4, king 3, queen 2, jack 1\. A suit longer than four adds 1 for each extra card/, 'before the first +1 shows on a card');
    // The holder of the called card knows from the start, so "nobody knows" was wrong.
    assert.doesNotMatch(LESSONS[1].intro.join(' '), /nobody knows/i);
  });

  test('"trumps are broken" is explained in lesson 1, before lesson 2 stops you leading one', () => {
    const { lines } = replay(LESSONS[0].seed, LESSONS[0].dealer);
    const not = lines.findIndex((t) => /can't be led until one has been played/.test(t));
    const now = lines.findIndex((t) => /^Trumps are "broken" \(one has been played\), so lead/.test(t));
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

test('the course has one name, first time or again', () => {
  const page = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8') + readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.equal(COURSE, 'Learn in 3 hands');
  assert.doesNotMatch(page, /Replay the lessons|Continue lessons|guided hand<|Play a guided hand/);
});

describe('the questions after each lesson', () => {
  const table = { you: 0, turn: 0, highBid: null, auction: [], events: [], trick: [], tricks: [], partner: null, partnerCard: null, config: { ...DEFAULT_CONFIG } };
  const [open, call, play] = LESSONS.map((l) => l.ask);

  test('each lesson ends with a decision, and only its answer explains', () => {
    for (const l of LESSONS) {
      assert.ok(l.ask.length >= 1);
      for (const q of l.ask) {
        assert.ok(q.options[q.right] && q.options.length >= 2);
        for (const t of [q.label, q.why]) assert.ok(wordCount(t) <= LABEL_WORDS && !/\.$/.test(t), `a label of a few words: ${t}`);
        assert.ok(q.q.length <= 90 && q.say.length <= 140, `${q.q} ${q.say}`);
        assert.match(q.say, /^[^.!?]+[.!?]$/, 'one sentence behind "?"');
      }
      const hand = l.ask[0].hand;
      assert.equal(new Set(hand).size, hand.length);
    }
    assert.ok(!/points|about 10/.test(`${open[0].q} ${open[0].label}`), 'no hint in the question');
  });

  test('every question is a position on the table where each option can be tapped', () => {
    LESSONS.forEach((l, i) =>
      l.ask.forEach((q, k) => {
        const v = quizView(i, k);
        assert.equal(v.turn, 0);
        const can = v.phase === 'bidding' ? [...legalBids(v), 'pass'] : v.phase === 'partner' ? callableCards(v) : legalPlays(v, 0);
        for (const o of q.options) assert.ok(can.includes(o), `${l.title} question ${k + 1}: ${o}`);
      }),
    );
    assert.equal(answerOf({ type: 'pass' }), 'pass');
    assert.equal(answerOf({ type: 'bid', bid: '1S' }), '1S');
    assert.equal(answerOf({ type: 'callPartner', card: 'KH' }), 'KH');
  });

  test('would you open: the engine opens it, with the count the answer gives', () => {
    const view = { ...table, phase: 'bidding', hand: open[0].hand };
    assert.equal(view.hand.length, 13);
    assert.deepEqual(botAction(view), { type: 'bid', player: 0, bid: '1S' });
    assert.equal(open[0].options[open[0].right], '1S');
    assert.ok(open[0].why.startsWith(`${handPoints(view.hand)} points`) && open[0].say.includes(`about ${OPENING_POINTS}`));
  });

  test('how high: where the hint itself would stop', () => {
    const top = open[1].options[open[1].right];
    assert.equal(bidLimit({ ...table, phase: 'bidding', hand: open[0].hand }), top);
    assert.equal(botAction(quizView(0, 1)).bid, top, 'and it still bids that over the others');
  });

  test('which card to call: the one the engine calls, and the others are worse', () => {
    const q = call[0];
    const view = { ...table, phase: 'partner', declarer: 0, contract: { bid: '2H', strain: 'H', level: 2 }, trump: 'H', hand: q.hand };
    assert.equal(q.hand.length, 13);
    assert.equal(botAction(view).card, q.options[q.right]);
    for (const c of q.options) assert.ok(!q.hand.includes(c), `${c} could be called`);
  });

  test('which card to play: every option is legal, and the engine keeps the ace', () => {
    const q = play[0];
    const seats = { West: 1, North: 2, East: 3 };
    const view = { ...table, phase: 'play', trump: 'S', trumpBroken: true, declarer: 1, partner: 3, partnerCard: 'AS', contract: { bid: '2S', strain: 'S', level: 2 }, hand: q.hand, trick: q.trick.map(([who, card]) => ({ player: seats[who], card })) };
    for (const c of q.options) assert.ok(legalPlays(view, 0).includes(c));
    assert.equal(botAction(view).card, q.options[q.right]);
    assert.equal(botAction(quizView(2, 0)).card, q.options[q.right], 'on the table as drawn');
  });
});

test('one opening rule everywhere: every text that gives a number gives the one the hint opens on', () => {
  const read = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
  const said = ['index.html', 'lessons.js', 'coach.js', 'practice.js', 'app.js'].flatMap((f) =>
    [...read(f).matchAll(/about (\d+|\$\{OPENING_POINTS\})(?= (?:to open|is enough))/gi)].map((m) => [f, m[1]]),
  );
  for (const [f, n] of said) assert.ok(n === '${OPENING_POINTS}' || Number(n) === OPENING_POINTS, `${f} says about ${n}`);
  assert.deepEqual([...new Set(said.map(([f]) => f))].sort(), ['coach.js', 'index.html', 'lessons.js']);
  for (const f of ['index.html', 'lessons.js', 'coach.js']) assert.doesNotMatch(read(f), /\d\+ points|\d+ or more points/);
});

test("the first answer's 13 points add up for someone who counted only the high cards", () => {
  const { hand, say: why } = LESSONS[0].ask[0];
  const high = hand.reduce((n, c) => n + ({ A: 4, K: 3, Q: 2, J: 1 }[c[0]] || 0), 0);
  assert.ok(why.includes(`${handPoints(hand)} points, ${high} in high cards and ${handPoints(hand) - high} for the fifth spade`));
});
