// Online play on flaky connections: heartbeat and the "bot plays in" countdown.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room, ABANDON_MS, ABANDON_PUSH_MS } from '../server/room.js';

let clock = 11_000_000;
const T = () => clock;

function client(room, id) {
  const c = {
    id: String(id),
    msgs: [],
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
  room.connect(c.id, { send: c.send, bind() {} }, T());
  c.say({ t: 'hello', name: `P${id}` });
  return c;
}

describe('heartbeat', () => {
  test('ping gets a pong to that connection only, and broadcasts nothing', () => {
    const room = Room.create('PINGS', T());
    const a = client(room, 1);
    const b = client(room, 2);
    const before = b.msgs.length;
    const seq = room.toJSON().seq;
    a.say({ t: 'ping' });
    assert.equal(a.msgs.at(-1).t, 'pong');
    assert.equal(b.msgs.length, before);
    assert.equal(room.toJSON().seq, seq);
  });
});

describe('away countdown', () => {
  test('a dropped seat shows how long until a bot plays for it; 5 minutes with notifications on', () => {
    const room = Room.create('AWAYS', T());
    const a = client(room, 1);
    const b = client(room, 2);
    a.say({ t: 'sit', seat: 0 });
    b.say({ t: 'sit', seat: 1 });
    assert.equal(b.last().roster[0].botInMs, null);
    room.disconnect(a.id, T());
    assert.equal(b.last().roster[0].botInMs, ABANDON_MS);
    clock += 30_000;
    room.tick(T());
    b.say({ t: 'name', name: 'Bo' }); // any broadcast
    assert.equal(b.last().roster[0].botInMs, ABANDON_MS - 30_000);
    clock += ABANDON_MS;
    b.say({ t: 'name', name: 'Bo' });
    assert.equal(b.last().roster[0].botInMs, 0);
    assert.equal(b.last().roster[0].bot, true);
    // Back: the countdown goes.
    const a2 = { id: '9', msgs: [] };
    room.connect('9', { send: (o) => a2.msgs.push(o), bind() {} }, T());
    room.message('9', JSON.stringify({ t: 'hello', name: 'Ana', token: a.token ?? a.last('welcome').token }), T());
    assert.equal(b.last().roster[0].botInMs, null);
  });

  test('with notifications on, the countdown starts at 5 minutes', () => {
    const room = Room.create('AWAYP', T());
    const a = client(room, 1);
    const b = client(room, 2);
    a.say({ t: 'sit', seat: 0 });
    room.data.seats[0].push = { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'x', auth: 'y' } };
    room.disconnect(a.id, T());
    assert.equal(b.last().roster[0].botInMs, ABANDON_PUSH_MS);
  });
});
