// Practice hands after the guided hand, and the "Ready to play people?" card's claims.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { practiceState, practiceLabel, readyLines, PRACTICE_HANDS } from '../web/practice.js';
import { AUTO_DEAL_MS, TURN_SECS_DEFAULT } from '../engine/table.js';
import * as room from '../server/room.js';
import { MIN_HUMANS, PROVISIONAL_GAMES } from '../engine/rating.js';

describe('practice hands', () => {
  test('nothing stored: not practising (a regular player never sees it)', () => {
    assert.deepEqual(practiceState(null), { played: 0, active: false });
  });
  test(`${PRACTICE_HANDS} hands after the guided hand, then it ends`, () => {
    assert.deepEqual(practiceState('0'), { played: 0, active: true });
    assert.equal(practiceLabel(0), `Practice hand 1 of ${PRACTICE_HANDS}`);
    assert.deepEqual(practiceState(String(PRACTICE_HANDS - 1)), { played: PRACTICE_HANDS - 1, active: true });
    assert.deepEqual(practiceState(String(PRACTICE_HANDS)), { played: PRACTICE_HANDS, active: false });
    assert.deepEqual(practiceState('junk'), { played: 0, active: true }, 'a bad value starts over rather than breaking');
    assert.deepEqual(practiceState('99'), { played: PRACTICE_HANDS, active: false });
  });
});

describe('"Ready to play people?" says only what the game does', () => {
  const text = readyLines().join(' ');
  test('every number comes from the constants the server and engine use', () => {
    assert.equal(AUTO_DEAL_MS, 60_000);
    assert.match(text, /deals by itself after a minute/);
    assert.ok(text.includes(`${MIN_HUMANS} or more people`));
    assert.ok(text.includes(`first ${PROVISIONAL_GAMES} rated hands`));
    assert.ok(text.includes(`${TURN_SECS_DEFAULT} seconds for each move`));
  });
  test('the server uses those same constants (one source, not copies)', () => {
    assert.equal(room.AUTO_DEAL_MS, AUTO_DEAL_MS);
    assert.equal(room.TURN_SECS_DEFAULT, TURN_SECS_DEFAULT);
  });
  test('one plain sentence per point', () => {
    for (const line of readyLines()) assert.match(line, /^[A-Z][^.!?]*(;[^.!?]*)?[.!?]$/, line);
  });
});
