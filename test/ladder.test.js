import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gain, chooseView, rowsFor, emptyText, lastWeekLine, EMPTY_TEXT } from '../web/ladder.js';

const data = {
  board: [{ rank: 1, nick: 'Ana', rating: 1250 }],
  weekly: { board: [{ rank: 1, nick: 'Ana', gain: 12, hands: 5 }, { rank: 2, nick: 'Bo', gain: -4, hands: 1 }], lastWeek: [{ rank: 1, nick: 'Cy', gain: 0 }, { rank: 2, nick: 'Di', gain: 9 }] },
};

test('gain formatting', () => {
  assert.equal(gain(12), '+12');
  assert.equal(gain(-5), '−5');
  assert.equal(gain(0), '±0');
});

test('choosing the view', () => {
  assert.equal(chooseView('week', data), 'week');
  assert.equal(chooseView('week', { board: [], weekly: null }), 'all');
  assert.equal(chooseView(null, data), 'all');
  assert.equal(chooseView('junk', data), 'all');
});

test('rows for each view', () => {
  assert.deepEqual(rowsFor('all', data), [{ rank: 1, nick: 'Ana', value: '1250' }]);
  assert.deepEqual(rowsFor('week', data).map((r) => [r.nick, r.value, r.hands]), [['Ana', '+12', '5 hands'], ['Bo', '−4', '1 hand']]);
  assert.deepEqual(rowsFor('week', { board: data.board, weekly: null }), [{ rank: 1, nick: 'Ana', value: '1250' }]);
});

test('empty board', () => {
  assert.deepEqual(rowsFor('all', { board: [], weekly: null }), []);
  assert.equal(emptyText('all'), EMPTY_TEXT);
  assert.equal(EMPTY_TEXT, 'Nobody on the board yet.');
  assert.match(emptyText('week'), /Nobody yet this week/);
});

test("last week's top three", () => {
  assert.equal(lastWeekLine(data), 'Last week: 1. Cy ±0, 2. Di +9');
  assert.equal(lastWeekLine({ board: [], weekly: null }), '');
});
