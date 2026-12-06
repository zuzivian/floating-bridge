// Auto-sit decisions (web/autosit.js): the 3-try cap on seat races, seat choice, when to try.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { shouldAutoSit, chooseSeat, afterSeatTaken, MAX_TRIES } from '../web/autosit.js';

const seat = (human) => ({ human });
const empty = [seat(false), seat(false), seat(false), seat(false)];

describe('auto-sit', () => {
  test('three consecutive "Seat taken" refusals stop auto-sit (the cap that #48 had broken)', () => {
    // Replay the page's loop: each refusal either retries (one more try) or gives up.
    let tries = 0;
    let outcome = null;
    const refusals = [];
    for (let guard = 0; guard < 10 && outcome !== 'give-up'; guard++) {
      tries += 1; // the page counts a try each time it asks for a seat
      outcome = afterSeatTaken(tries); // ...and the server refuses it
      refusals.push(outcome);
    }
    assert.equal(MAX_TRIES, 3);
    assert.deepEqual(refusals, ['retry', 'retry', 'give-up'], 'exactly three tries, then stop');
    assert.equal(tries, 3);
  });

  test('a refusal with no try of ours (someone clicked a taken seat by hand) does not start retries', () => {
    assert.equal(afterSeatTaken(0), 'give-up');
  });

  test('seats: only empty ones; opposite the first person, then beside; none when full', () => {
    assert.equal(chooseSeat(empty), 0);
    assert.equal(chooseSeat([seat(true), seat(false), seat(false), seat(false)]), 2);
    assert.equal(chooseSeat([seat(true), seat(false), seat(true), seat(false)]), 1);
    assert.equal(chooseSeat([seat(false), seat(true), seat(false), seat(false)]), 3, 'opposite seat 1 is seat 3');
    assert.equal(chooseSeat([seat(true), seat(true), seat(true), seat(true)]), undefined);
  });

  test('when to try: not seated, not watching on purpose, no hand on, once per join', () => {
    const base = { you: null, roster: empty, view: null, done: false, watching: false };
    assert.equal(shouldAutoSit(base), true);
    assert.equal(shouldAutoSit({ ...base, you: 2 }), false, 'already seated');
    assert.equal(shouldAutoSit({ ...base, watching: true }), false, 'stood up to watch');
    assert.equal(shouldAutoSit({ ...base, done: true }), false, 'already tried this join');
    assert.equal(shouldAutoSit({ ...base, view: { phase: 'play' } }), false, 'hand in progress');
    assert.equal(shouldAutoSit({ ...base, view: { phase: 'done' } }), true, 'between hands');
    assert.equal(shouldAutoSit({ ...base, roster: null }), false);
  });
});
