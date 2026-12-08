// The turn clock: someone who is here but doesn't act has the bot make that one move for them
// (labelled as such); twice in a row and the bot plays their seat until they're back.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room, ABANDON_MS, TURN_SECS_DEFAULT, TIMEOUTS_TO_AWAY } from '../server/room.js';

let clock = 60_000_000;
const T = () => clock;

function client(room, id, name = `P${id}`, token) {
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
  c.say({ t: 'hello', name, token });
  return c;
}

/** Run bot moves until it's a person's turn; returns that seat (or null when the hand ends). */
function untilPersonTurn(room) {
  for (let i = 0; i < 200; i++) {
    const g = room.data.game;
    if (g.phase === 'done') return null;
    if (room.data.seats[g.turn] && !room.isBotSeat(g.turn, T())) return g.turn;
    clock += 1600;
    room.tick(T());
  }
  throw new Error('stuck');
}

function table({ quick = false, turnSecs } = {}) {
  const room = Room.create('CLOCK', T(), { washRule: 'off', ...(turnSecs !== undefined ? { turnSecs } : {}) }, { quick, listed: quick });
  const ana = client(room, 1, 'Ana');
  const bo = client(room, 2, 'Bo');
  ana.say({ t: 'sit', seat: 0 });
  bo.say({ t: 'sit', seat: 2 });
  ana.say({ t: 'start' });
  return { room, ana, bo, cs: { 0: ana, 2: bo } };
}

describe('turn clock', () => {
  test('a deadline for the person to act, shown to everyone; a new one for each move', () => {
    const { room, ana, bo } = table();
    const seat = untilPersonTurn(room);
    const s = ana.last();
    assert.equal(s.clock.seat, seat);
    assert.equal(s.clock.secs, TURN_SECS_DEFAULT);
    assert.ok(s.clock.inMs > 0 && s.clock.inMs <= TURN_SECS_DEFAULT * 1000);
    assert.deepEqual(bo.last().clock.seat, seat, 'the other player sees it too');
    assert.ok(room.nextAlarm(T()) <= room.data.clock.at, 'the alarm is armed for it');
  });

  test('when it runs out, the bot makes that one move, labelled as timed out; the person keeps their seat', () => {
    const { room, cs } = table();
    const seat = untilPersonTurn(room);
    const events = room.data.game.events.length;
    clock = room.data.clock.at;
    room.tick(T());
    assert.ok(room.data.game.events.length > events, 'a move was made');
    const s = cs[seat].last();
    assert.deepEqual(Object.entries(s.botMoves), [[String(events), 'timeout']], 'labelled, by the event it added');
    assert.equal(s.view.events[events].player, seat, 'and that event is their move');
    assert.equal(s.roster[seat].idle, false, 'one timeout: not away yet');
    assert.equal(s.roster[seat].bot, false);
  });

  test(`after ${TIMEOUTS_TO_AWAY} in a row the bot plays the seat; any action brings them back`, () => {
    const { room, cs } = table();
    let seat;
    for (let n = 0; n < TIMEOUTS_TO_AWAY; n++) {
      seat = untilPersonTurn(room);
      while (room.data.game.turn !== 0) {
        if (room.data.game.phase === 'done') throw new Error('hand ended first');
        clock = room.data.clock ? room.data.clock.at : clock + 1600;
        room.tick(T());
      }
      clock = room.data.clock.at;
      room.tick(T());
    }
    assert.equal(room.data.seats[0].idleAway, true);
    assert.equal(cs[0].last().roster[0].idle, true);
    assert.equal(cs[0].last().roster[0].bot, true, 'the bot plays it now');
    // Its moves while away are labelled too ('bot').
    for (let i = 0; i < 200 && !Object.values(room.data.botMoves.events).includes('bot'); i++) {
      if (room.data.game.phase === 'done') break;
      clock = room.data.clock ? room.data.clock.at : clock + 1600;
      room.tick(T());
    }
    assert.ok(Object.values(room.data.botMoves.events).includes('bot') || room.data.game.phase === 'done');
    cs[0].say({ t: 'back' });
    assert.equal(room.data.seats[0].idleAway, false, '"I\'m back"');
    assert.equal(room.data.seats[0].timeouts, 0);
    assert.ok(seat === 0 || seat === 2);
  });

  test('an action in time resets the count', () => {
    const { room, ana } = table();
    room.data.seats[0].timeouts = 1;
    ana.say({ t: 'name', name: 'Ana' });
    assert.equal(room.data.seats[0].timeouts, 0);
  });

  test('never while their socket is down: the disconnect path has the seat, and reconnecting starts a fresh clock', () => {
    const { room, cs } = table();
    const seat = untilPersonTurn(room);
    const c = cs[seat];
    const token = c.token;
    room.disconnect(c.id, T());
    assert.equal(room.data.clock, null, 'no clock on a dropped player');
    clock += TURN_SECS_DEFAULT * 1000 + 1;
    const events = room.data.game.events.length;
    room.tick(T());
    assert.equal(room.data.game.events.length, events, 'nothing played for them before the 90 s');
    assert.ok(TURN_SECS_DEFAULT * 1000 < ABANDON_MS);
    const back = client(room, 9, 'Back', token);
    assert.equal(back.last('welcome').seat, seat);
    const at = room.data.clock.at;
    assert.ok(at - T() === TURN_SECS_DEFAULT * 1000, 'a full clock after reconnecting');
  });

  test('friend rooms can choose the time or turn it off; quick tables always use the default', () => {
    const off = table({ turnSecs: 0 });
    untilPersonTurn(off.room);
    assert.equal(off.room.data.clock, null);
    assert.equal(off.ana.last().clock, null);
    const short = table({ turnSecs: 30 });
    untilPersonTurn(short.room);
    assert.equal(short.ana.last().clock.secs, 30);
    const quick = table({ quick: true, turnSecs: 0 });
    untilPersonTurn(quick.room);
    assert.equal(quick.ana.last().clock.secs, TURN_SECS_DEFAULT, 'quick tables ignore "off"');
    const odd = table({ turnSecs: 5 });
    untilPersonTurn(odd.room);
    assert.equal(odd.ana.last().clock.secs, TURN_SECS_DEFAULT, 'only the listed choices');
  });

  test('no clock between hands, and the labels reset each hand', () => {
    const { room, ana } = table();
    untilPersonTurn(room);
    clock = room.data.clock.at;
    room.tick(T());
    room.data.game = { ...room.data.game, phase: 'done' };
    room.broadcast(T());
    assert.equal(ana.last().clock, null);
    ana.say({ t: 'start' });
    assert.deepEqual(ana.last().botMoves, {});
  });
});
