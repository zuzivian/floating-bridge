// The rematch vote: when a match ends, the next one starts once everyone seated and here says yes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room } from '../server/room.js';
import { matchOver } from '../engine/match.js';

let clock = 70_000_000;
const T = () => clock;

function client(room, id, name) {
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
  c.say({ t: 'hello', name });
  return c;
}

/** Ana (0), Bo (1) and Cy (2) at a table whose 4-hand match has just ended. */
function matchJustOver() {
  const room = Room.create('REMAT', T(), { washRule: 'off' });
  const cs = ['Ana', 'Bo', 'Cy'].map((n, i) => client(room, i + 1, n));
  cs.forEach((c, i) => c.say({ t: 'sit', seat: i }));
  cs[0].say({ t: 'start' });
  // Finish the match by hand: a done game and a full match.
  room.data.game = { ...room.data.game, phase: 'done', result: { bid: '1C' } };
  room.data.match = { ...room.data.match, hands: room.data.match.length };
  assert.ok(matchOver(room.data.match));
  room.broadcast(T());
  return { room, cs };
}

describe('rematch vote', () => {
  test('shown only when a match has ended', () => {
    const room = Room.create('REMAU', T(), { washRule: 'off' });
    const a = client(room, 1, 'Ana');
    a.say({ t: 'sit', seat: 0 });
    assert.equal(a.last().rematch, null);
    a.say({ t: 'rematch' });
    assert.equal(a.last('error').message, 'The match is not over');
  });

  test('votes are counted; when everyone seated and here says yes, the next match starts', () => {
    const { room, cs } = matchJustOver();
    const hand = room.data.handNo;
    assert.deepEqual(cs[0].last().rematch, { in: [], of: [0, 1, 2] });
    cs[0].say({ t: 'rematch' });
    cs[1].say({ t: 'rematch' });
    assert.deepEqual(cs[2].last().rematch, { in: [0, 1], of: [0, 1, 2] });
    assert.equal(room.data.handNo, hand, 'not yet: Cy hasn\'t said');
    cs[2].say({ t: 'rematch' });
    assert.equal(room.data.handNo, hand + 1, 'the next match is dealt');
    assert.equal(room.data.match.hands, 0, 'a new match');
    assert.equal(cs[0].last().rematch, null);
    assert.deepEqual(room.data.rematch, [], 'votes cleared');
  });

  test('a vote can be taken back', () => {
    const { room, cs } = matchJustOver();
    cs[0].say({ t: 'rematch' });
    cs[0].say({ t: 'rematch', yes: false });
    assert.deepEqual(cs[0].last().rematch.in, []);
    assert.deepEqual(room.data.rematch, []);
  });

  test('someone who stood up after voting is never dealt in, and no longer holds it up', () => {
    const { room, cs } = matchJustOver();
    cs[0].say({ t: 'rematch' });
    cs[1].say({ t: 'rematch' });
    cs[1].say({ t: 'stand' }); // Bo voted, then left the table
    assert.deepEqual(cs[0].last().rematch, { in: [0], of: [0, 2] });
    const dee = client(room, 4, 'Dee');
    dee.say({ t: 'sit', seat: 1 }); // Dee takes Bo's seat: she inherits no vote
    assert.deepEqual(cs[0].last().rematch, { in: [0], of: [0, 1, 2] });
    cs[2].say({ t: 'rematch' });
    assert.equal(room.data.match.hands, length0(room), 'still waiting for Dee');
    dee.say({ t: 'rematch' });
    assert.equal(room.data.match.hands, 0, 'started');
    assert.equal(room.data.seats[1].name, 'Dee');
  });

  test('a player who disconnects drops out of the count; the rest can go on', () => {
    const { room, cs } = matchJustOver();
    cs[0].say({ t: 'rematch' });
    cs[1].say({ t: 'rematch' });
    const hand = room.data.handNo;
    room.disconnect(cs[2].id, T()); // Cy closes the tab without voting
    assert.equal(room.data.handNo, hand + 1, 'everyone still here said yes');
  });

  test('Deal still works for anyone who would rather not wait', () => {
    const { room, cs } = matchJustOver();
    cs[0].say({ t: 'rematch' });
    cs[1].say({ t: 'start' });
    assert.equal(room.data.match.hands, 0);
    assert.deepEqual(room.data.rematch, []);
  });

  test('spectators cannot vote, and tokens are never sent', () => {
    const { room, cs } = matchJustOver();
    const w = client(room, 9, 'Wat');
    w.say({ t: 'rematch' });
    assert.equal(w.last('error').message, 'Sit down to vote for a rematch');
    cs[0].say({ t: 'rematch' });
    for (const c of cs) assert.ok(!JSON.stringify(w.msgs).includes(c.token), 'no tokens in what others see');
  });
});

/** The finished match's hand count (unchanged while the vote waits). */
function length0(room) {
  return room.data.match.length;
}
