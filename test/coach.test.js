// The coach: one sentence of why for the hinted move, and the guided first hand's seed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView, legalPlays, trickWinnerIndex, declarerSide, DEFAULT_CONFIG } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { suitOf, rankValue, cardName } from '../engine/cards.js';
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
    assert.match(lead.text, /only club, so lead it now and you can trump clubs later/);
    const wait = coach({ ...base, declarer: 0, partnerCard: 'AS', hand: ['2S', '3C', '4C'] }, 0);
    assert.match(wait.text, /can't be led until/);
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

describe('the coach tells the truth', () => {
  // Checked against the full deal, which the coach never sees, and without using the bots' own reasoning.
  test('every reason it gives for a card holds in the real deal', () => {
    const seen = {};
    const claim = (what, ok, text, where) => {
      seen[what] = (seen[what] || 0) + 1;
      assert.ok(ok, `${where}: "${text}" is not true (${what})`);
    };
    for (let i = 0; i < 150; i++) {
      let s = newGame({ seed: `truth-${i}`, dealer: i % 4 });
      while (s.phase !== 'done') {
        const p = [0, 1, 2, 3].find((q) => botAction(playerView(s, q)));
        const c = coach(playerView(s, p), p);
        if (c.action.type === 'play') {
          const { card } = c.action;
          const t = c.text;
          const at = `truth-${i} trick ${s.tricks.length + 1} seat ${p}`;
          assert.ok(!t.startsWith('Hint:'), `${at}: no reason given for the ${cardName(card)}`);
          assert.ok(t.includes(cardName(card)), `${at}: "${t}" names the card`);
          const legal = legalPlays(s, p);
          const down = s.trick.map((x) => x.card);
          const takes = (x) => trickWinnerIndex([...down, x], s.trump) === down.length;
          const suit = s.hands[p].filter((x) => suitOf(x) === suitOf(card));
          const lower = legal.filter((x) => suitOf(x) === suitOf(card) && rankValue(x) < rankValue(card));
          const others = s.hands.flatMap((h, q) => (q === p ? [] : h));
          const side = (q) => declarerSide(s).includes(q);
          if (/nobody else has a higher/i.test(t)) claim('highest left', !others.some((x) => suitOf(x) === suitOf(card) && rankValue(x) > rankValue(card)), t, at);
          if (/can't win this trick/.test(t)) claim('cannot win', !legal.some(takes), t, at);
          if (/side is winning/.test(t)) claim('side winning', side(s.trick[trickWinnerIndex(down, s.trump)].player) === side(p), t, at);
          if (/your lowest/.test(t)) claim('lowest', !lower.length, t, at);
          if (/lowest card of yours that/.test(t)) claim('lowest winner', takes(card) && !lower.some(takes), t, at);
          if (/your only/.test(t)) claim('only one', suit.length === 1, t, at);
          if (/last card/.test(t)) claim('last', s.hands[p].length === 1, t, at);
          if (/Others still hold trumps/.test(t)) claim('trumps out', others.some((x) => suitOf(x) === s.trump), t, at);
          if (/you have no (\w+)s/i.test(t)) claim('void', !s.hands[p].some((x) => suitOf(x) === suitOf(down[0])), t, at);
          if (/you can trump this trick/.test(t)) claim('trumps with no more than it needs', suitOf(card) === s.trump && takes(card) && !lower.some(takes), t, at);
          if (/can't be led until/.test(t)) claim('trumps not broken', !s.trumpBroken && s.trump !== null && !s.trick.length, t, at);
          if (/you can trump .* later/.test(t)) claim('singleton with trumps', suit.length === 1 && s.hands[p].some((x) => suitOf(x) === s.trump), t, at);
        }
        s = applyAction(s, c.action);
      }
    }
    assert.ok(Object.keys(seen).length >= 11, `each kind of reason came up: ${JSON.stringify(seen)}`);
  });

  test('the advice is not to spend the ace of trumps where a small one wins the trick', () => {
    const view = { phase: 'play', turn: 0, you: 0, trump: 'S', trumpBroken: true, config: { ...DEFAULT_CONFIG }, events: [], auction: [], highBid: '2S', declarer: 0, partner: null, partnerCard: 'KS', handCounts: [4, 4, 4, 4], tricksWon: [0, 0, 0, 0], tricks: [], trick: [{ player: 3, card: '9D' }], hand: ['AS', 'QS', '6S', '9H'] };
    assert.equal(coach(view, 0).text, 'You have no diamonds left, so you can trump this trick with the 6 of spades.');
  });

  test('a wash can be called out of turn, so the coach mentions it then too, as Hint does', () => {
    const view = { phase: 'bidding', turn: 2, you: 0, hand: ['2S', '3S', '4S', '2H', '3H', '4H', '2D', '3D', '4D', '2C', '3C', '4C', '5C'], highBid: null, auction: [], events: [], config: { ...DEFAULT_CONFIG } };
    assert.equal(coach(view, 0).action.type, 'wash');
  });
});
