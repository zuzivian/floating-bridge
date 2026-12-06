// Abandoned seats open up between hands: someone else may sit where a bot has been playing for a
// player who left (gone ABANDON_MS). Match standing, privacy and ratings for the newcomer.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room, ABANDON_MS } from '../server/room.js';
import { RatingStore, memoryStorage, runRatingJobs, playerKey } from '../server/ratings.js';
import { legalPlays } from '../engine/rules.js';

let clock = 9_000_000;
const T = () => clock;
const PIDS = ['a', 'b', 'c', 'd', 'e'].map((x) => x.repeat(32));
const KEYS = PIDS.map(playerKey);

function client(room, id, { pid, name = `P${id}`, token } = {}) {
  const c = {
    id: String(id),
    msgs: [],
    token: null,
    send(o) {
      c.msgs.push(JSON.parse(JSON.stringify(o)));
    },
    say(o) {
      room.message(c.id, JSON.stringify(o), T());
    },
    last(t = 'state') {
      return c.msgs.findLast((m) => m.t === t);
    },
  };
  room.connect(c.id, { send: c.send, bind: (tok) => (c.token = tok) }, T());
  c.say({ t: 'hello', name, pid, token });
  return c;
}

/** People pass and play their first legal card; bots (and abandoned seats) do the rest. No rating jobs run. */
function finishHand(room, cs) {
  for (let guard = 0; guard < 800; guard++) {
    clock += 2000;
    room.tick(T());
    const live = cs.filter((c) => room.conns.has(c.id));
    if (live[0].last().view.phase === 'done') return;
    for (const c of live) {
      const v = c.last().view;
      const me = c.last().you;
      if (me === null || v.phase === 'done') continue;
      if (v.phase === 'bidding' && v.turn === me) c.say({ t: 'action', action: { type: 'pass' } });
      else if (v.phase === 'partner' && v.declarer === me) {
        const card = ['AS', 'AH', 'AD', 'AC', 'KS', 'KH', 'KD', 'KC'].find((x) => !v.hand.includes(x));
        c.say({ t: 'action', action: { type: 'callPartner', card } });
      } else if (v.phase === 'play' && v.turn === me) c.say({ t: 'action', action: { type: 'play', card: legalPlays(v, me)[0] } });
    }
  }
  throw new Error('hand did not finish');
}

/** Ana, Bo and Cy seated (0-2); Cy leaves at the start of hand 1 and stays away; the hand finishes. */
function tableWithLeaver() {
  const room = Room.create('TAKEO', T(), { washRule: 'off' });
  const [ana, bo, cy] = ['Ana', 'Bo', 'Cyrene'].map((name, i) => client(room, i + 1, { pid: PIDS[i], name }));
  [ana, bo, cy].forEach((c, i) => c.say({ t: 'sit', seat: i }));
  ana.say({ t: 'start' });
  const cyToken = cy.token;
  room.disconnect(cy.id, T());
  return { room, ana, bo, cy, cyToken };
}

describe('abandoned seats', () => {
  test('open only between hands, and only once the abandon time has passed', () => {
    const { room, ana, bo } = tableWithLeaver();
    const dee = client(room, 4, { pid: PIDS[3], name: 'Dee' });
    // Mid-hand, before the abandon time: refused.
    dee.say({ t: 'sit', seat: 2 });
    assert.equal(dee.last('error').message, 'Seat taken');
    // Mid-hand, after it: a bot plays the seat, but it isn't up for grabs (the owner may come back).
    clock += ABANDON_MS + 1;
    assert.equal(room.roster(T())[2].bot, true);
    assert.equal(room.roster(T())[2].open, false);
    dee.msgs.length = 0;
    dee.say({ t: 'sit', seat: 2 });
    assert.equal(dee.last('error').message, 'Seat taken');
    // Nor does the lobby offer it yet: only the empty seat counts until the hand ends.
    assert.equal(room.lobbySummary(T()).seatsFree, 1);
    finishHand(room, [ana, bo]);
    assert.equal(room.lobbySummary(T()).seatsFree, 2, 'once the hand ends, the lobby offers it');
    assert.equal(room.roster(T())[2].open, true);
    assert.equal(ana.last().roster[2].open, true);
    assert.equal(ana.last().roster[0].open, false, 'a present player\'s seat is never open');
    dee.say({ t: 'sit', seat: 2 });
    assert.equal(dee.last().you, 2);
    assert.equal(dee.last().roster[2].name, 'Dee');
    assert.equal(room.lobbySummary(T()).seatsFree, 1);
  });

  test('not open between hands before the abandon time either', () => {
    const { room, ana, bo } = tableWithLeaver();
    finishHand(room, [ana, bo]); // bots play Cy's seat only once she has been gone ABANDON_MS
    const gone = room.data.seats[2].disconnectedAt;
    clock = gone + ABANDON_MS - 1;
    const dee = client(room, 4, { name: 'Dee' });
    dee.say({ t: 'sit', seat: 2 });
    assert.equal(dee.last('error').message, 'Seat taken');
    clock = gone + ABANDON_MS;
    dee.say({ t: 'sit', seat: 2 });
    assert.equal(dee.last().you, 2);
  });

  test('the old owner comes back as a spectator, is told once, and can sit in another free seat', () => {
    const { room, ana, bo, cyToken } = tableWithLeaver();
    clock += ABANDON_MS + 1;
    finishHand(room, [ana, bo]);
    const dee = client(room, 4, { name: 'Dee' });
    dee.say({ t: 'sit', seat: 2 });
    const cy = client(room, 5, { name: 'Cyrene', token: cyToken, pid: PIDS[2] });
    assert.equal(cy.last('welcome').seat, null);
    assert.equal(cy.last('welcome').lostSeat, true);
    assert.equal(cy.last().you, null);
    cy.say({ t: 'sit', seat: 3 });
    assert.equal(cy.last().you, 3);
    // Told once only.
    room.disconnect(cy.id, T());
    const again = client(room, 6, { token: cyToken });
    assert.equal(again.last('welcome').lostSeat, undefined);
  });

  test('privacy: the newcomer gets nothing of the old owner\'s', () => {
    const { room, ana, bo, cyToken } = tableWithLeaver();
    clock += ABANDON_MS + 1;
    finishHand(room, [ana, bo]);
    const watcher = client(room, 7, { name: 'Wat' });
    const dee = client(room, 4, { pid: PIDS[3], name: 'Dee' });
    dee.msgs.length = 0;
    dee.say({ t: 'sit', seat: 2 });
    const s = dee.last();
    const all = JSON.stringify(dee.msgs);
    for (const secret of [cyToken, PIDS[2], KEYS[2], 'Cyrene']) assert.ok(!all.includes(secret), `leaked ${secret.slice(0, 8)}`);
    // The finished hand is seen as a spectator sees it: no cards of that seat's.
    assert.deepEqual(s.view.hand, []);
    assert.deepEqual({ ...s.view, you: null }, { ...watcher.last().view, you: null });
    assert.ok(!s.ratingChange || s.ratingChange[2] === null, 'no rating change shown against the seat');
    // Even a finished hand that still held cards (defence in depth) shows the newcomer none of that seat's.
    room.data.game = { ...room.data.game, hands: [['2C'], ['3C'], ['AS', 'KS'], ['4C']] };
    room.broadcast(T());
    assert.deepEqual(dee.last().view.hand, []);
    assert.equal(dee.last().view.handCounts[2], 2);
  });

  test('match standing: the newcomer inherits the seat\'s place in the running match, with a note', () => {
    const { room, ana, bo } = tableWithLeaver();
    clock += ABANDON_MS + 1;
    finishHand(room, [ana, bo]);
    room.data.match = { ...room.data.match, tally: [30, -10, 20, 0] }; // a clear order to check the rank against
    const before = [...room.data.match.tally];
    const dee = client(room, 4, { name: 'Dee' });
    dee.say({ t: 'sit', seat: 2 });
    const s = dee.last();
    assert.deepEqual(s.joined, { score: 20, rank: 2, hands: 1, length: 4 });
    assert.equal(s.match.hands, 1, 'the match carries on: no new match for the others');
    assert.deepEqual(ana.last().tally, before, 'scores unchanged by the change of player');
    assert.equal(ana.last().joined, null, 'only the newcomer gets the note');
    // The note lasts until the next deal; the seat's score keeps adding up from where it was.
    dee.say({ t: 'start' });
    assert.equal(dee.last().joined, null);
    finishHand(room, [ana, bo, dee]);
    assert.equal(dee.last().match.hands, 2);
    const last = dee.last().match.history.at(-1);
    assert.equal(dee.last().tally[2], 20 + last.gains[2]);
  });

  test('no note when the match is over (the next deal starts a new one)', () => {
    const { room, ana, bo } = tableWithLeaver();
    clock += ABANDON_MS + 1;
    finishHand(room, [ana, bo]);
    room.data.match = { ...room.data.match, hands: room.data.match.length };
    const dee = client(room, 4, { name: 'Dee' });
    dee.say({ t: 'sit', seat: 2 });
    assert.equal(dee.last().joined, null);
  });

  test('ratings: the leaver\'s hand still settles; the newcomer is not rated for it', async () => {
    const { room, ana, bo } = tableWithLeaver();
    const store = new RatingStore(memoryStorage());
    clock += ABANDON_MS + 1;
    finishHand(room, [ana, bo]);
    // The newcomer sits before the rating store has answered.
    const dee = client(room, 4, { pid: PIDS[3], name: 'Dee' });
    dee.say({ t: 'sit', seat: 2 });
    await runRatingJobs(room, store, T());
    const rec = await store.lookup([KEYS[0], KEYS[2], KEYS[3]]);
    assert.equal(rec[KEYS[2]].games, 1, 'the leaver is rated for the hand they left');
    assert.equal(rec[KEYS[0]].games, 1);
    assert.equal(rec[KEYS[3]]?.games ?? 0, 0, 'the newcomer is not');
    assert.ok(Number.isInteger(ana.last().ratingChange[0]), 'the hand\'s changes are shown');
    // The seat now shows Dee's name: the leaver's change isn't shown against it, to anyone.
    assert.equal(dee.last().ratingChange[2], null);
    assert.equal(ana.last().ratingChange[2], null);
    assert.equal(ana.last().rated, true);
    assert.equal(dee.last().rated, false, 'the newcomer is told the hand was not rated for them');
    assert.equal(dee.last().roster[2].rating.games, 0, 'the newcomer shows their own rating');
    // Standing up and sitting back down in your own seat keeps your own change on show.
    bo.say({ t: 'stand' });
    bo.say({ t: 'sit', seat: 1 });
    assert.ok(Number.isInteger(bo.last().ratingChange[1]));
  });
});
