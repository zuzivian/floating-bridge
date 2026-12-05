// "My profile": the device's rating history (pure helpers).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { readHistory, addHand, summarize, sparkline, HISTORY_LIMIT } from '../web/profile.js';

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
