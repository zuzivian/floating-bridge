import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { rateHand, explainHand, applyRatings, expected, contractEdge, marginFactor, kFor, isRated, START_RATING, BOT_RATING, K_PROVISIONAL, K_ESTABLISHED, PROVISIONAL_GAMES } from '../engine/rating.js';

const res = (bid, declarerSide, declarerTricks) => {
  const needed = 6 + Number(bid[0]);
  return { bid, declarerSide, defenders: [0, 1, 2, 3].filter((p) => !declarerSide.includes(p)), needed, declarerTricks, made: declarerTricks >= needed };
};
const est = (rating = START_RATING) => ({ rating, games: PROVISIONAL_GAMES });
const all = (r = START_RATING) => [est(r), est(r), est(r), est(r)];
const sum = (a) => a.reduce((x, y) => x + y, 0);

describe('rating curve', () => {
  test('equal sides: expected score follows the contract edge, falling with level', () => {
    const e = [1, 2, 3, 4, 5, 6, 7].map((L) => expected(1200, 1200, contractEdge(L)));
    for (let i = 1; i < e.length; i++) assert.ok(e[i] < e[i - 1]);
    assert.ok(Math.abs(e[0] - 0.92) < 0.01, `level 1 ≈ 92%: ${e[0]}`);
    assert.ok(contractEdge(3, true) < contractEdge(3));
  });
  test('margin: 1 for a bare make or one down, growing to the cap', () => {
    assert.equal(marginFactor(8, 8), 1);
    assert.equal(marginFactor(7, 8), 1);
    assert.equal(marginFactor(10, 8), 1.5);
    assert.equal(marginFactor(5, 8), 1.5);
    assert.equal(marginFactor(13, 7), 2);
  });
  test('K is higher while provisional', () => {
    assert.equal(kFor(0), K_PROVISIONAL);
    assert.equal(kFor(PROVISIONAL_GAMES), K_ESTABLISHED);
  });
});

describe('rateHand', () => {
  test('2 v 2 between people is zero-sum', () => {
    const d = rateHand(all(), res('3S', [0, 2], 9));
    assert.ok(Math.abs(sum(d)) < 1e-9);
    assert.ok(d[0] > 0 && d[0] === d[2] && d[1] < 0 && d[1] === d[3]);
  });
  test('making a bigger contract earns more; going down in it costs less', () => {
    const make = (bid) => rateHand(all(), res(bid, [0, 2], 6 + Number(bid[0])))[0];
    const down = (bid) => rateHand(all(), res(bid, [0, 2], 5 + Number(bid[0])))[0];
    for (let L = 2; L <= 7; L++) {
      assert.ok(make(`${L}S`) > make(`${L - 1}S`), `make ${L}`);
      assert.ok(down(`${L}S`) > down(`${L - 1}S`), `down ${L} costs less`);
    }
    assert.ok(make('1S') > 0 && make('1S') < 3, 'a bare 1-level make is worth little');
    assert.ok(make('5S') > 12);
  });
  test('winning by more earns more, up to the cap', () => {
    const at = (t) => rateHand(all(), res('2H', [0, 2], t))[0];
    assert.ok(at(9) > at(8) && at(10) > at(9));
    assert.equal(at(12), at(13), 'capped');
    const def = (t) => rateHand(all(), res('2H', [0, 2], t))[1];
    assert.ok(def(4) > def(6) && def(6) > def(7));
  });
  test('a lone declarer carries the whole stake; each defender a third of it', () => {
    const d = rateHand(all(), res('2C', [1], 8));
    assert.ok(Math.abs(sum(d)) < 1e-9);
    assert.ok(Math.abs(d[0] * 3 + d[1]) < 1e-9);
    const pair = rateHand(all(), res('2C', [1, 3], 8))[1];
    assert.ok(d[1] > pair, 'playing alone is harder, so making it earns more');
  });
  test('beating a stronger side earns more than beating a weaker one', () => {
    const vsStrong = rateHand([est(1200), est(1500), est(1200), est(1500)], res('2S', [0, 2], 8))[0];
    const vsWeak = rateHand([est(1200), est(900), est(1200), est(900)], res('2S', [0, 2], 8))[0];
    assert.ok(vsStrong > vsWeak);
  });
  test('bots count at the bot rating and never move', () => {
    const d = rateHand([est(), null, est(), null], res('3D', [0, 2], 9));
    assert.equal(d[1], 0);
    assert.equal(d[3], 0);
    const same = rateHand([est(), est(BOT_RATING), est(), est(BOT_RATING)], res('3D', [0, 2], 9));
    assert.equal(d[0], same[0]);
  });
  test('applyRatings bumps the game count and leaves bots null', () => {
    const out = applyRatings([{ rating: 1200, games: 0 }, null, { rating: 1200, games: 3 }, null], res('1N', [0, 2], 7));
    assert.equal(out[0].games, 1);
    assert.equal(out[2].games, 4);
    assert.equal(out[1], null);
    assert.ok(out[0].rating > 1200);
  });
  test('isRated needs a result and two people', () => {
    assert.equal(isRated(res('1C', [0, 2], 7), [0]), false);
    assert.equal(isRated(res('1C', [0, 2], 7), [0, 1]), true);
    assert.equal(isRated(null, [0, 1, 2]), false);
  });
});

describe('why a rating moved (explainHand)', () => {
  // rateHand as it was before explainHand existed, kept here to prove the refactor changed no number.
  function rateHandBefore(players, result) {
    const rating = (p) => players[p]?.rating ?? BOT_RATING;
    const mean = (seats) => seats.reduce((n, p) => n + rating(p), 0) / seats.length;
    const decl = result.declarerSide;
    const defs = result.defenders;
    const e = expected(mean(decl), mean(defs), contractEdge(Number(result.bid[0]), decl.length === 1));
    const swing = marginFactor(result.declarerTricks, result.needed) * ((result.made ? 1 : 0) - e);
    const deltas = [0, 0, 0, 0];
    for (const p of decl) if (players[p]) deltas[p] = (kFor(players[p].games) * swing * 2) / decl.length;
    for (const p of defs) if (players[p]) deltas[p] = (-kFor(players[p].games) * swing * 2) / defs.length;
    return deltas;
  }
  let seed = 12345;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
  const randomHand = () => {
    const players = [0, 1, 2, 3].map(() => (rnd(4) === 0 ? null : { rating: 800 + rnd(1000), games: rnd(40) }));
    const d = rnd(4);
    const p = rnd(3) === 0 ? d : (d + 1 + rnd(3)) % 4; // sometimes alone
    const side = d === p ? [d] : [d, p];
    const level = 1 + rnd(7);
    return { players, result: res(`${level}${'CDHSN'[rnd(5)]}`, side, rnd(14)) };
  };

  test('its deltas are rateHand\'s, and match the pre-refactor numbers on 3,000 random hands', () => {
    for (let i = 0; i < 3000; i++) {
      const { players, result } = randomHand();
      const x = explainHand(players, result);
      assert.deepEqual(x.deltas, rateHand(players, result));
      assert.deepEqual(x.deltas, rateHandBefore(players, result));
    }
  });

  test('the parts recombine into each change: K × margin × (made − chance) × 2 / side size', () => {
    for (let i = 0; i < 500; i++) {
      const { players, result } = randomHand();
      const x = explainHand(players, result);
      assert.ok(x.chance > 0 && x.chance < 1);
      assert.equal(x.margin, marginFactor(result.declarerTricks, result.needed));
      for (let p = 0; p < 4; p++) {
        if (!players[p]) {
          assert.equal(x.k[p], null);
          assert.equal(x.deltas[p], 0);
          continue;
        }
        const decl = result.declarerSide.includes(p);
        const size = decl ? result.declarerSide.length : result.defenders.length;
        const want = ((decl ? 1 : -1) * x.k[p] * x.margin * ((result.made ? 1 : 0) - x.chance) * 2) / size;
        assert.ok(Math.abs(x.deltas[p] - want) < 1e-9);
      }
    }
  });

  test('side means count bots at the bot rating; numbers only', () => {
    const x = explainHand([est(1400), null, est(1000), null], res('4H', [0, 2], 10));
    assert.equal(x.declMean, 1200);
    assert.equal(x.defMean, BOT_RATING);
    for (const v of [x.declMean, x.defMean, x.chance, x.margin, ...x.k.filter((k) => k !== null), ...x.deltas]) assert.equal(typeof v, 'number');
  });
});
