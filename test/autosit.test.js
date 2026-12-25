// Auto-sit decisions (web/autosit.js): the 3-try cap on seat races, seat choice, when to try.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { shouldAutoSit, chooseSeat, afterSeatTaken, joinedText, MAX_TRIES } from '../web/autosit.js';

const seat = (human) => ({ human });
const empty = [seat(false), seat(false), seat(false), seat(false)];

describe('auto-sit', () => {
  test('a fourth "Seat taken" refusal in a row stops auto-sit (one try per seat; the cap that #48 had broken)', () => {
    // Replay the page's loop: each refusal either retries (one more try) or gives up.
    let tries = 0;
    let outcome = null;
    const refusals = [];
    for (let guard = 0; guard < 10 && outcome !== 'give-up'; guard++) {
      tries += 1; // the page counts a try each time it asks for a seat
      outcome = afterSeatTaken(tries); // ...and the server refuses it
      refusals.push(outcome);
    }
    // Four people reaching for an empty table: the unluckiest is refused three times, and the fourth seat is
    // still free. A cap of three left them standing.
    assert.equal(MAX_TRIES, 4);
    assert.deepEqual(refusals, ['retry', 'retry', 'retry', 'give-up'], 'exactly four tries, then stop');
    assert.equal(tries, 4);
  });

  test('a refusal with no try of ours (someone clicked a taken seat by hand) does not start retries', () => {
    assert.equal(afterSeatTaken(0), 'give-up');
  });

  test('seats: empty ones first, then abandoned ones; opposite the first person, then beside; none when full', () => {
    assert.equal(chooseSeat(empty), 0);
    assert.equal(chooseSeat([seat(true), seat(false), seat(false), seat(false)]), 2);
    assert.equal(chooseSeat([seat(true), seat(false), seat(true), seat(false)]), 1);
    assert.equal(chooseSeat([seat(false), seat(true), seat(false), seat(false)]), 3, 'opposite seat 1 is seat 3');
    assert.equal(chooseSeat([seat(true), seat(true), seat(true), seat(true)]), undefined);
    // A seat left by someone long gone (server's `open`): taken only when no seat is empty.
    const gone = { ...seat(true), open: true };
    assert.equal(chooseSeat([seat(true), seat(true), gone, seat(true)]), 2);
    assert.equal(chooseSeat([seat(true), gone, seat(true), seat(false)]), 3, 'an empty seat before an abandoned one');
    assert.equal(chooseSeat([gone, seat(true), seat(true), seat(true)]), 0);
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

  test('the note for joining a match in progress says where the seat stands', () => {
    assert.equal(joinedText(null), '');
    assert.equal(joinedText({ score: 2, rank: 1, hands: 3, length: 4 }), "You've joined a match in progress, 3 of 4 hands in. This seat's score carries on: 2 hands won, 1st of 4.");
    assert.equal(joinedText({ score: -1, rank: 4, hands: 1, length: 0 }, 'points'), "You've joined a match in progress, 1 hand in. This seat's score carries on: -1 point, 4th of 4.");
  });
});
