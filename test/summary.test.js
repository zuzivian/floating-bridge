// The at-a-glance table summary (status strip, contract meter, seat roles).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView, ALL_BIDS } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { contractProgress, statusItems, seatRole, handRecap, bidLevels, partnerLabel, sideLabel } from '../engine/summary.js';

/** Let bots play from the start until `stop(state)` is true. */
function playUntil(stop, { seed = 'summary-1', config = { washRule: 'off' } } = {}) {
  let s = newGame({ seed, dealer: 3, config });
  for (let i = 0; i < 400 && !stop(s); i++) {
    let acted = false;
    for (const p of [0, 1, 2, 3]) {
      const a = botAction(playerView(s, p));
      if (a && (p === s.turn || (s.phase === 'partner' && p === s.declarer))) {
        s = applyAction(s, a);
        acted = true;
        break;
      }
    }
    if (!acted) break;
  }
  return s;
}

describe('statusItems', () => {
  test('empty before anyone bids, then the high bid', () => {
    const s0 = newGame({ seed: 'summary-1', dealer: 3, config: { washRule: 'off' } });
    assert.deepEqual(statusItems(playerView(s0, 0)), []);
    const s = applyAction(s0, { type: 'bid', player: s0.turn, bid: '1C' });
    assert.deepEqual(statusItems(playerView(s, 0)), [{ kind: 'highBid', bid: '1C', by: s0.turn }]);
    assert.deepEqual(statusItems(null), []);
  });

  test('during play: contract, trumps with broken state, and a secret partner', () => {
    const s = playUntil((x) => x.phase === 'play' && x.tricks.length >= 1);
    const outsider = [0, 1, 2, 3].find((p) => p !== s.declarer && p !== s.partner);
    const items = statusItems(playerView(s, outsider));
    assert.deepEqual(items[0], { kind: 'contract', bid: s.contract.bid, by: s.declarer });
    assert.equal(items[1].kind, 'trumps');
    assert.equal(items[1].suit, s.trump || null);
    if (s.trump) assert.equal(items[1].broken, !!s.trumpBroken);
    const partner = items.find((i) => i.kind === 'partner');
    assert.equal(partner.card, s.partnerCard);
    assert.equal(partner.who, s.partnerRevealed ? s.partner : null, 'never reveals a secret partner');
  });

  test('no-trump: trumps item has no suit and no broken flag', () => {
    const s = playUntil((x) => x.phase === 'play');
    const v = { ...playerView(s, 0), trump: null };
    const t = statusItems(v).find((i) => i.kind === 'trumps');
    assert.deepEqual(t, { kind: 'trumps', suit: null, broken: null });
  });
});

describe('contractProgress', () => {
  test('null until play starts', () => {
    const s = newGame({ seed: 'summary-1', dealer: 3, config: { washRule: 'off' } });
    assert.equal(contractProgress(playerView(s, 0)), null);
    assert.equal(contractProgress(null), null);
  });

  test('targets add to 14 and side totals stay hidden while the partner is secret', () => {
    const s = playUntil((x) => x.phase === 'play' && x.tricks.length >= 3 && !x.partnerRevealed);
    if (s.partnerRevealed || s.phase !== 'play') return; // this deal revealed early; covered below
    const outsider = [0, 1, 2, 3].find((p) => p !== s.declarer && p !== s.partner);
    const m = contractProgress(playerView(s, outsider));
    assert.equal(m.need + m.defendersNeed, 14);
    assert.equal(m.need, 6 + s.contract.level);
    assert.equal(m.played, s.tricks.length);
    assert.equal(m.declarer, s.tricksWon[s.declarer]);
    assert.equal(m.partnerKnown, false);
    assert.equal(m.side, null);
    assert.equal(m.defenders, null);
  });

  test('the partner sees the side total; so does everyone once the hand is over', () => {
    const mid = playUntil((x) => x.phase === 'play' && x.tricks.length >= 4);
    const m = contractProgress(playerView(mid, mid.partner));
    assert.equal(m.partnerKnown, true);
    const side = mid.partner === mid.declarer ? mid.tricksWon[mid.declarer] : mid.tricksWon[mid.declarer] + mid.tricksWon[mid.partner];
    assert.equal(m.side, side);
    assert.equal(m.side + m.defenders, m.played);

    const done = playUntil((x) => x.phase === 'done');
    const end = contractProgress(playerView(done, null));
    assert.equal(end.played, 13);
    assert.equal(end.partnerKnown, true);
    assert.equal(end.side >= end.need, done.result.made);
  });

  test('declarer playing alone: the side total is just the declarer', () => {
    const v = {
      phase: 'play', contract: { level: 3, bid: '3S' }, declarer: 1, partner: 1,
      tricksWon: [2, 4, 1, 0],
    };
    const m = contractProgress(v);
    assert.equal(m.side, 4);
    assert.equal(m.defenders, 3);
  });
});

describe('seatRole', () => {
  test('nobody has a role during bidding; afterwards declarer and a known partner', () => {
    const s0 = newGame({ seed: 'summary-1', dealer: 3, config: { washRule: 'off' } });
    assert.equal(seatRole(playerView(s0, 0), 0), null);
    const s = playUntil((x) => x.phase === 'play');
    const v = playerView(s, s.partner);
    assert.equal(seatRole(v, s.declarer), 'declarer');
    if (s.partner !== s.declarer) assert.equal(seatRole(v, s.partner), 'partner');
    const outsider = [0, 1, 2, 3].find((p) => p !== s.declarer && p !== s.partner);
    assert.equal(seatRole(playerView(s, outsider), s.partner), s.partnerRevealed ? 'partner' : null);
  });
});

describe('handRecap', () => {
  const finished = (seed) => {
    let s = newGame({ seed, dealer: 0, config: { washRule: 'off' } });
    for (let g = 0; s.phase !== 'done' && g < 2000; g++) {
      for (const p of [0, 1, 2, 3]) {
        const a = botAction(playerView(s, p));
        if (a) {
          s = applyAction(s, a);
          break;
        }
      }
    }
    return playerView(s, 0);
  };

  test('null until the hand is over', () => {
    assert.equal(handRecap(null), null);
    assert.equal(handRecap(playerView(newGame({ seed: 1 }), 0)), null);
  });

  for (const seed of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']) {
    test(`a played hand (${seed}): 13 tricks, each note where it belongs`, () => {
      const v = finished(seed);
      const rc = handRecap(v);
      assert.equal(rc.tricks.length, 13);
      const r = v.result;
      // Recount independently: the deciding trick is where either side first reaches its target.
      let d = 0;
      let f = 0;
      let decided = null;
      v.tricks.forEach((t, i) => {
        if (r.declarerSide.includes(t.winner)) d++;
        else f++;
        if (decided === null && (d >= r.needed || f >= r.defendersNeeded)) decided = i + 1;
      });
      assert.equal(rc.decidedAt, decided);
      const decidedNotes = rc.tricks.flatMap((t) => t.notes.filter((x) => x.kind === 'decided').map((x) => ({ ...x, n: t.n })));
      assert.deepEqual(decidedNotes, [{ kind: 'decided', made: r.made, n: decided }]);
      // The partner note sits on the trick with the called card, unless the declarer played alone.
      const pIdx = v.tricks.findIndex((t) => t.cards.some((p) => p.card === v.partnerCard));
      const partnerNotes = rc.tricks.filter((t) => t.notes.some((x) => x.kind === 'partner'));
      if (r.declarerSide.length === 2) assert.deepEqual(partnerNotes.map((t) => t.n), [pIdx + 1]);
      else assert.equal(partnerNotes.length, 0);
      // At most one "trumps in", on the first trick holding a trump.
      const tIdx = v.trump ? v.tricks.findIndex((t) => t.cards.some((p) => p.card.endsWith(v.trump))) : -1;
      const trumpNotes = rc.tricks.filter((t) => t.notes.some((x) => x.kind === 'trumpsIn')).map((t) => t.n);
      assert.deepEqual(trumpNotes, tIdx === -1 ? [] : [tIdx + 1]);
      // Sides and the longest run agree with the winners.
      for (const t of rc.tricks) assert.equal(t.side, r.declarerSide.includes(t.winner) ? 'declarer' : 'defenders');
      const { side, from, to } = rc.bestRun;
      for (let n = from; n <= to; n++) assert.equal(rc.tricks[n - 1].side, side);
    });
  }
});

describe('othersRatingChanges', () => {
  test('everyone rated but you, signed with a true minus; bots and late joiners (null) left out', async () => {
    const { othersRatingChanges } = await import('../engine/summary.js');
    assert.deepEqual(othersRatingChanges([12, null, -7, 0], 0), [
      { seat: 2, delta: -7, text: '−7' },
      { seat: 3, delta: 0, text: '±0' },
    ]);
    assert.deepEqual(othersRatingChanges([5, -5, null, null], null).map((x) => x.text), ['+5', '−5'], 'a spectator sees all');
    assert.deepEqual(othersRatingChanges(null, 0), []);
  });
});

describe('bidLevels', () => {
  const from = (bid) => ALL_BIDS.slice(ALL_BIDS.indexOf(bid));

  test('shows the lowest open level and the two above it, and says when higher ones are held back', () => {
    assert.deepEqual(bidLevels(ALL_BIDS), { from: 1, to: 3, more: true });
    assert.deepEqual(bidLevels(from('2D')), { from: 2, to: 4, more: true });
    assert.deepEqual(bidLevels(from('3C')), { from: 3, to: 5, more: true });
  });

  test('near the top it stays three levels tall, with nothing held back', () => {
    for (const b of ['5C', '6H', '7NT']) assert.deepEqual(bidLevels(from(b)), { from: 5, to: 7, more: false });
    assert.deepEqual(bidLevels([]), { from: 5, to: 7, more: false });
  });

  test('every legal bid can be reached: asking for all shows up to level 7', () => {
    for (let i = 0; i < ALL_BIDS.length; i++) {
      const legal = ALL_BIDS.slice(i);
      const all = bidLevels(legal, true);
      assert.ok(legal.every((b) => Number(b[0]) >= all.from && Number(b[0]) <= all.to), legal[0]);
    }
  });
});

describe('partnerLabel', () => {
  const names = ['You', 'West', 'North', 'Christopher'];
  const nameOf = (i) => names[i];

  test('says whose partner it is, so a defender never reads it as theirs', () => {
    assert.equal(partnerLabel({ declarer: 0 }, 0, nameOf), 'Your partner');
    assert.equal(partnerLabel({ declarer: 1 }, 0, nameOf), "West's partner");
    assert.equal(partnerLabel({ declarer: 1 }, null, nameOf), "West's partner", 'watching');
    assert.equal(partnerLabel({ declarer: 3 }, 0, nameOf), "Declarer's partner", 'a long name would crowd a phone');
  });

  test('no seat is marked before the partner shows, except to the partner', () => {
    let s = newGame({ seed: 'label-1', dealer: 3, config: { washRule: 'off' } });
    let hidden = 0;
    while (s.phase !== 'done') {
      const p = [0, 1, 2, 3].find((q) => botAction(playerView(s, q)));
      s = applyAction(s, botAction(playerView(s, p)));
      if (s.phase !== 'play' || s.partnerRevealed) continue;
      hidden++;
      for (const me of [0, 1, 2, 3, null]) {
        const marked = [0, 1, 2, 3].filter((q) => seatRole(playerView(s, me), q) === 'partner');
        assert.deepEqual(marked, me === s.partner ? [me] : []);
      }
    }
    assert.ok(hidden > 0);
  });
});

describe('sideLabel', () => {
  const nameOf = (i) => ['South', 'West', 'North', 'East'][i];
  const text = (view, me, seat) => sideLabel(view, me, seat, nameOf)?.text ?? null;

  test("defending: the other side's partner and your fellow defender are named together, not before", () => {
    const view = { phase: 'play', declarer: 1, partner: null };
    assert.deepEqual([0, 1, 2, 3].map((q) => text(view, 0, q)), [null, null, 'Side unknown', 'Side unknown']);
    assert.deepEqual([0, 1, 2, 3].map((q) => text({ ...view, partner: 3 }, 0, q)), [null, null, 'Your side', "West's partner"]);
  });

  test('declaring, being the partner, playing alone, watching, and before the play', () => {
    assert.deepEqual([1, 2, 3].map((q) => text({ phase: 'play', declarer: 0, partner: null }, 0, q)), ['Side unknown', 'Side unknown', 'Side unknown']);
    assert.deepEqual([1, 2, 3].map((q) => text({ phase: 'play', declarer: 0, partner: 2 }, 0, q)), [null, 'Your partner', null]);
    assert.deepEqual([0, 2, 3].map((q) => text({ phase: 'play', declarer: 1, partner: 0 }, 0, q)), ["West's partner", null, null]);
    assert.deepEqual([2, 3].map((q) => text({ phase: 'play', declarer: 1, partner: 1 }, 0, q)), ['Your side', 'Your side']);
    assert.deepEqual([0, 2, 3].map((q) => text({ phase: 'play', declarer: 1, partner: null }, null, q)), [null, null, null]);
    assert.deepEqual([1, 2, 3].map((q) => text({ phase: 'bidding', declarer: 1, partner: null }, 0, q)), [null, null, null]);
  });

  test('over whole hands: right once it shows, and only "unknown" while the partner is hidden from you', () => {
    let early = 0;
    let known = 0;
    for (let i = 0; i < 40; i++) {
      let s = newGame({ seed: `side-${i}`, dealer: i % 4, config: { washRule: 'off' } });
      while (s.phase !== 'done') {
        const p = [0, 1, 2, 3].find((q) => botAction(playerView(s, q)));
        s = applyAction(s, botAction(playerView(s, p)));
        if (s.phase !== 'play') continue;
        const decl = (q) => q === s.declarer || q === s.partner;
        for (const me of [0, 1, 2, 3])
          for (const seat of [0, 1, 2, 3]) {
            const got = sideLabel(playerView(s, me), me, seat, nameOf);
            if (!s.partnerRevealed && me !== s.partner) {
              assert.ok(got === null || got.kind === 'unknown', `${got?.text} shown early`);
              assert.equal(got === null, seat === me || seat === s.declarer, 'and the same for every hidden seat');
              early++;
            } else if (got) {
              assert.equal(got.kind === 'side' ? decl(seat) === decl(me) : seat === s.partner, true);
              known++;
            }
          }
      }
    }
    assert.ok(early > 500 && known > 500);
  });
});
