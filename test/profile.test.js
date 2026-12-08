// "My profile": the device's rating history (pure helpers).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { readHistory, addHand, summarize, sparkline, whyText, notRatedText, HELD_TEXT, HISTORY_LIMIT, stats, countText, roleIn, botPlayedFor, STATS_PCT_FROM } from '../web/profile.js';

const e = (n, rating, delta, won = delta > 0) => ({ id: `ROOM1:${n}`, at: n, rating, games: n, delta, bid: '2S', won, declaring: n % 2 === 0 });

describe('rating history', () => {
  test('reads defensively: junk, wrong shapes and bad entries are dropped', () => {
    assert.deepEqual(readHistory(null), []);
    assert.deepEqual(readHistory('{not json'), []);
    assert.deepEqual(readHistory('{"a":1}'), []);
    assert.deepEqual(readHistory(JSON.stringify([e(1, 1210, 10), { id: 5 }, null, { id: 'x', rating: 'NaN', delta: 1 }, { ...e(2, 1200, 0), bid: '1N' }, { ...e(3, 1200, 0), bid: '<img>' }])), [e(1, 1210, 10)]);
  });
  test('one entry per room and hand, oldest first, capped', () => {
    let h = [];
    h = addHand(h, e(1, 1210, 10));
    h = addHand(h, e(1, 1210, 10)); // the same state seen twice after a reconnect
    assert.equal(h.length, 1);
    for (let n = 2; n <= HISTORY_LIMIT + 7; n++) h = addHand(h, e(n, 1200 + n, 1));
    assert.equal(h.length, HISTORY_LIMIT);
    assert.equal(h[0].id, 'ROOM1:8');
    assert.equal(h.at(-1).id, `ROOM1:${HISTORY_LIMIT + 7}`);
  });
  test('summary: latest rating and games, wins, best, total change', () => {
    assert.equal(summarize([]), null);
    const s = summarize([e(1, 1210, 10), e(2, 1195, -15), e(3, 1222, 27)]);
    assert.deepEqual(s, { rating: 1222, games: 3, wins: 2, hands: 3, best: 1222, start: 1200, change: 22 });
  });
  test('sparkline: null under two hands; spans the box; a flat run stays flat', () => {
    assert.equal(sparkline([e(1, 1200, 0)]), null);
    const sp = sparkline([e(1, 1200, 0), e(2, 1250, 50), e(3, 1180, -70)], 280, 64, 4);
    assert.match(sp.d, /^M4\.0 [\d.]+ L140\.0 [\d.]+ L276\.0 [\d.]+$/);
    assert.deepEqual([sp.min, sp.max, sp.first, sp.last], [1180, 1250, 1200, 1180]);
    const ys = sp.d.match(/ ([\d.]+)/g).map(Number);
    assert.equal(Math.min(...ys), 4); // the highest rating touches the top padding
    assert.equal(Math.max(...ys), 60); // the lowest touches the bottom padding
    const flat = sparkline([e(1, 1200, 0), e(2, 1202, 2)]);
    const fy = flat.d.match(/ ([\d.]+)/g).map(Number);
    assert.ok(Math.abs(fy[0] - fy[1]) < 12, 'a 2-point change is not stretched to full height');
  });
});

describe('why a rating moved (result card line)', () => {
  const why = { declMean: 1240, defMean: 1190, chance: 0.57, margin: 1.5, k: [40, 20, 40, 20] };
  const r = { bid: '4H', declarerSide: [0, 2], defenders: [1, 3], needed: 10, declarerTricks: 12, made: true };
  test('declaring side, defenders, and a lone declarer', () => {
    assert.equal(whyText(why, r, 0), 'Your side (1240 vs 1190) had a 57% chance to make 4 hearts. Made, 2 over: counts 1.5×.');
    assert.equal(whyText(why, r, 1), 'Declarers (1240 vs your 1190) had a 57% chance to make 4 hearts. Made, 2 over: counts 1.5×.');
    const lone = { bid: '5NT', declarerSide: [0], defenders: [1, 2, 3], needed: 11, declarerTricks: 9, made: false };
    assert.equal(whyText({ ...why, chance: 0.08, margin: 1.25 }, lone, 0), 'Alone (1240 vs 1190), you had an 8% chance to make 5 no trump. Down 2: counts 1.25×.');
    assert.equal(whyText({ ...why, margin: 1 }, { ...r, declarerTricks: 10 }, 2), 'Your side (1240 vs 1190) had a 57% chance to make 4 hearts. Made exactly.');
    assert.equal(whyText({ ...why, margin: 1 }, { ...r, declarerTricks: 9, made: false }, 3).endsWith('Down 1.'), true);
  });
  test('nothing rather than anything untrue', () => {
    assert.equal(whyText(null, r, 0), '');
    assert.equal(whyText(why, null, 0), '');
    assert.equal(whyText(why, r, null), '');
    assert.equal(whyText({ ...why, chance: 0.999 }, r, 0).includes('99%'), true, 'never "100%"');
  });

  test('a held change and unrated hands say why, plainly', () => {
    assert.equal(whyText({ ...why, held: [true, false, false, false] }, r, 0), HELD_TEXT);
    assert.notEqual(whyText({ ...why, held: [true, false, false, false] }, r, 1), HELD_TEXT, 'only for the held seat');
    assert.match(notRatedText('people'), /two or more people/);
    assert.match(notRatedText('network'), /same network/);
    assert.equal(notRatedText('late'), '', "nothing for a hand that wasn't yours");
    assert.equal(notRatedText(null), '');
  });
});

describe('your play (personal stats)', () => {
  const h = (o) => ({ id: `R:${Math.random()}`, at: 1, rating: 1200, games: 1, delta: 5, bid: '2H', won: true, declaring: false, ...o });

  test('nothing to show without history', () => {
    assert.equal(stats([]), null);
  });

  test('roles: made as declarer, won as partner, beaten as defender', () => {
    const st = stats([
      h({ role: 'declarer', won: true, declaring: true }),
      h({ role: 'declarer', won: false, declaring: true, delta: -8 }),
      h({ role: 'partner', won: true, declaring: true }),
      h({ role: 'defender', won: true }),
      h({ role: 'defender', won: false, delta: -3 }),
    ]);
    assert.deepEqual([st.declarer, st.partner, st.defender], [{ n: 1, of: 2 }, { n: 1, of: 1 }, { n: 1, of: 2 }]);
    assert.equal(st.hands, 5);
    assert.equal(st.wins, 3);
    assert.equal(st.avgDelta, 0.8);
    assert.deepEqual(st.best, { delta: 5, bid: '2H' });
  });

  test('hands the bot played for you count in the totals, not in the role figures', () => {
    const st = stats([h({ role: 'declarer', won: true, declaring: true }), h({ role: 'declarer', won: true, declaring: true, bot: true }), h({ role: 'defender', won: false, bot: true })]);
    assert.deepEqual(st.declarer, { n: 1, of: 1 });
    assert.deepEqual(st.defender, { n: 0, of: 0 });
    assert.equal(st.botHands, 2);
    assert.equal(st.hands, 3, 'still rated hands');
  });

  test('older entries without a role count by side only', () => {
    const st = stats([h({ declaring: true, won: true }), h({ declaring: false, won: true })]);
    assert.deepEqual(st.declaringOld, { n: 1, of: 1 });
    assert.deepEqual(st.defender, { n: 1, of: 1 });
    assert.deepEqual(st.declarer, { n: 0, of: 0 });
  });

  test(`honest about small numbers: counts under ${STATS_PCT_FROM}, a percentage from then on`, () => {
    assert.equal(countText(3, 4), '3 of 4');
    assert.equal(countText(9, STATS_PCT_FROM - 1), `9 of ${STATS_PCT_FROM - 1}`);
    assert.equal(countText(6, 10), '6 of 10 (60%)');
  });

  test('role and bot-played are read from the finished hand', () => {
    const view = { declarer: 0, result: { declarerSide: [0, 2], defenders: [1, 3] }, events: [{ type: 'bid', player: 1 }, { type: 'play', player: 2 }] };
    assert.equal(roleIn(view, 0), 'declarer');
    assert.equal(roleIn(view, 2), 'partner');
    assert.equal(roleIn(view, 3), 'defender');
    assert.equal(roleIn({ ...view, result: null }, 0), null);
    assert.equal(botPlayedFor(view, 2, { 1: 'timeout' }), true);
    assert.equal(botPlayedFor(view, 1, { 1: 'timeout' }), false);
    assert.equal(botPlayedFor(view, 1, null), false);
    const alone = { declarer: 1, result: { declarerSide: [1], defenders: [0, 2, 3] } };
    assert.equal(roleIn(alone, 1), 'declarer', 'playing alone is still declaring');
  });
});
