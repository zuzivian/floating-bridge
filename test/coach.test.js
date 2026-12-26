// The coach: one sentence of why for the hinted move, and the guided first hand's seed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView, legalPlays, trickWinnerIndex, declarerSide, ALL_BIDS, DEFAULT_CONFIG } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { suitOf, rankValue, cardName, handPoints, bidName } from '../engine/cards.js';
import { coach, pointsByCard, bidLimit, OPENING_POINTS, plainHint, withFallback, GUIDED, MOMENTS } from '../web/coach.js';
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
        assert.ok(t.length <= 110, `${t.length} chars: ${t}`); // two lines of the strip at 375 px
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
    assert.match(wait.text, /can't be led until one has been played/);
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
          const best = down.length ? s.trick[trickWinnerIndex(down, s.trump)] : null;
          const NAMES = ['South', 'West', 'North', 'East'];
          const played = [...s.tricks.flatMap((x) => x.cards.map((y) => y.card)), ...down];
          const higher = '23456789TJQKA'.split('').map((r) => r + suitOf(card)).filter((x) => rankValue(x) > rankValue(card));
          if (/is the highest|just as good/.test(t)) claim('highest left', !others.some((x) => higher.includes(x)), t, at);
          if (/^The .* (has|have) been played, so/.test(t)) claim('the higher cards named have gone', higher.every((x) => played.includes(x) && t.includes(cardName(x).split(' of ')[0])), t, at);
          if (/^Every higher/.test(t)) claim('all higher gone or held', higher.every((x) => played.includes(x) || s.hands[p].includes(x)), t, at);
          if (/^You hold the .* too/.test(t)) claim('higher ones are yours', higher.length && higher.every((x) => s.hands[p].includes(x)), t, at);
          if (/can't beat/.test(t)) claim('cannot win', !legal.some(takes) && t.includes(`${NAMES[best.player]}'s ${cardName(best.card)}`), t, at);
          if (/beat .*'s/.test(t)) claim('names the card that is winning', t.includes(`${NAMES[best.player]}'s ${cardName(best.card)}`), t, at);
          if (/is winning/.test(t)) {
            claim('names who is winning, with what', t.includes(`${NAMES[best.player]}, `) && (/only trumps left/.test(t) || t.includes(`is winning with the ${cardName(best.card)}`)), t, at);
            claim('and they are on your side', side(best.player) === side(p), t, at);
            claim('as partner or fellow defender', /, your partner,/.test(t) === side(p) && /, defending too,/.test(t) === !side(p), t, at);
          }
          if (/called card/.test(t)) claim('the called card', card === s.partnerCard && takes(card), t, at);
          if (/your lowest/.test(t)) claim('lowest', !lower.length, t, at);
          if (/only trumps left/.test(t)) claim('only trumps left', s.hands[p].every((x) => suitOf(x) === s.trump) && !lower.length, t, at);
          if (/just enough|as cheaply as you can/.test(t)) claim('lowest winner', takes(card) && !lower.some(takes), t, at);
          if (/play last/.test(t)) claim('last to play', down.length === 3, t, at);
          if (/is left to play/.test(t)) claim('one to come', down.length === 2 && t.includes(`Only ${NAMES[(p + 1) % 4]} is left`), t, at);
          if (/two players to come/.test(t)) claim('two to come', down.length === 1 && legal.some((x) => others.some((y) => suitOf(y) === suitOf(x) && rankValue(y) > rankValue(x))), t, at);
          if (/your only/.test(t)) claim('only one', suit.length === 1, t, at);
          if (/last card/.test(t)) claim('last', s.hands[p].length === 1, t, at);
          if (/others with a trump/.test(t)) claim('trumps still out, and broken', others.some((x) => suitOf(x) === s.trump) && s.trumpBroken && suitOf(card) === s.trump, t, at);
          if (/you still have the/.test(t)) claim('the next one down is yours', s.hands[p].some((x) => suitOf(x) === suitOf(card) && rankValue(x) === rankValue(card) - 1 && t.endsWith(`${cardName(x).split(' of ')[0]}.`)), t, at);
          if (/you have no (\w+)s/i.test(t)) claim('void', !s.hands[p].some((x) => suitOf(x) === suitOf(down[0])), t, at);
          if (/you can trump this trick/.test(t)) claim('trumps with no more than it needs', suitOf(card) === s.trump && takes(card) && !lower.some(takes), t, at);
          if (/can't be led until one/.test(t)) claim('trumps not broken', !s.trumpBroken && s.trump !== null && !s.trick.length, t, at);
          if (/you can trump .* later/.test(t)) claim('singleton with trumps', suit.length === 1 && s.hands[p].some((x) => suitOf(x) === s.trump), t, at);
        }
        s = applyAction(s, c.action);
      }
    }
    assert.ok(Object.keys(seen).length >= 20, `each kind of reason came up: ${JSON.stringify(seen)}`);
  });

  test('the advice is not to spend the ace of trumps where a small one wins the trick', () => {
    const view = { phase: 'play', turn: 0, you: 0, trump: 'S', trumpBroken: true, config: { ...DEFAULT_CONFIG }, events: [], auction: [], highBid: '2S', declarer: 0, partner: null, partnerCard: 'KS', handCounts: [4, 4, 4, 4], tricksWon: [0, 0, 0, 0], tricks: [], trick: [{ player: 3, card: '9D' }], hand: ['AS', 'QS', '6S', '9H'] };
    assert.equal(coach(view, 0).text, 'You have no diamonds left, so you can trump this trick with the 6 of spades: only a higher one beats it.');
  });

  test('a wash can be called out of turn, so the coach mentions it then too, as Hint does', () => {
    const view = { phase: 'bidding', turn: 2, you: 0, hand: ['2S', '3S', '4S', '2H', '3H', '4H', '2D', '3D', '4D', '2C', '3C', '4C', '5C'], highBid: null, auction: [], events: [], config: { ...DEFAULT_CONFIG } };
    assert.equal(coach(view, 0).action.type, 'wash');
  });
});

describe('points and how far to bid', () => {
  const views = Array.from({ length: 1500 }, (_, i) => playerView(newGame({ seed: `pts-${i}`, dealer: 3 }), 0));

  test('the numbers on the cards add up to the points the engine counts', () => {
    assert.deepEqual(pointsByCard(['AS', 'KS', 'QS', 'JS', 'TS', '9S', '2H']), { AS: 4, KS: 3, QS: 2, JS: 1, TS: 1, '9S': 1, '2H': 0 });
    for (const v of views) {
      const p = pointsByCard(v.hand);
      assert.equal(Object.values(p).reduce((a, b) => a + b, 0), handPoints(v.hand), v.hand.join(' '));
      assert.deepEqual(Object.keys(p).sort(), [...v.hand].sort());
    }
  });

  test('"about 10 is enough to bid" is how the hint bids: most hands from 10 up open, most below pass', () => {
    const opens = (keep) => {
      const some = views.filter((v) => keep(handPoints(v.hand)));
      return some.filter((v) => botAction(v).type === 'bid').length / some.length;
    };
    assert.ok(opens((n) => n >= OPENING_POINTS) > 0.85);
    assert.ok(opens((n) => n === OPENING_POINTS) > 0.65);
    assert.ok(opens((n) => n < OPENING_POINTS - 1) < 0.35);
  });

  test('"go no higher" is where the hint itself stops, whatever the others bid', () => {
    for (const v of views.slice(0, 250)) {
      const limit = bidLimit(v);
      if (!limit) {
        assert.equal(botAction({ ...v, config: { ...v.config, washRule: 'off' } }).type, 'pass');
        continue;
      }
      assert.equal(limit.slice(1), botAction({ ...v, config: { ...v.config, washRule: 'off' } }).bid.slice(1), 'the same suit');
      const at = ALL_BIDS.indexOf(limit);
      const answer = (highBid) => botAction({ ...v, highBid, declarer: 1 });
      if (at > 0) assert.equal(answer(ALL_BIDS[at - 1]).bid, limit, 'still bids up to it');
      const over = answer(limit);
      assert.equal(over.type, 'pass', 'and no further');
      assert.match(coach({ ...v, highBid: limit, declarer: 1 }, 0).text, new RegExp(`worth ${bidName(limit)} at most`));
    }
  });
});

test('outbid, it says so in plain words, and names the top bid in full', () => {
  const { lines } = replay(GUIDED.seed, GUIDED.dealer);
  assert.equal(lines[0], 'You have 15 points and 6 diamonds, so bid 1 diamond, and go no higher than 3 diamonds.');
  assert.equal(lines[1], 'East has bid over you, with 2 clubs, so bid 2 diamonds, and go no higher than 3 diamonds.');
});
