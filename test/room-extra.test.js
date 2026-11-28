// Extra coverage for online rooms: multiple sockets, tokens, standing up mid-hand, reconnect in each phase.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room, ABANDON_MS } from '../server/room.js';

let clock = 5_000_000;
const T = () => clock;
let nextId = 1;

function client(room, { name = 'P', token } = {}) {
  const c = { id: `c${nextId++}`, msgs: [], token: null };
  c.send = (o) => c.msgs.push(JSON.parse(JSON.stringify(o)));
  c.say = (o) => room.message(c.id, JSON.stringify(o), T());
  c.last = (t = 'state') => c.msgs.findLast((m) => m.t === t);
  room.connect(c.id, { send: c.send }, T());
  c.say({ t: 'hello', name, token });
  c.token = c.last('welcome')?.token;
  return c;
}

describe('tokens', () => {
  test('a malformed token is replaced by a fresh one', () => {
    const room = Room.create('ABCDE', T());
    const c = client(room, { token: 'not-a-token' });
    assert.match(c.token, /^[0-9a-f]{32}$/);
    assert.notEqual(c.token, 'not-a-token');
  });

  test('an unknown but well-formed token joins as a spectator with that identity', () => {
    const room = Room.create('ABCDE', T());
    const tok = 'ab'.repeat(16);
    const c = client(room, { token: tok });
    assert.equal(c.token, tok);
    assert.equal(c.last('welcome').seat, null);
  });

  test('saying hello twice is an error', () => {
    const room = Room.create('ABCDE', T());
    const c = client(room);
    c.say({ t: 'hello', name: 'again' });
    assert.equal(c.last('error').message, 'Already said hello');
  });
});

describe('several sockets for one seat', () => {
  test('both tabs get state; the seat stays connected until the last one closes', () => {
    const room = Room.create('ABCDE', T(), { washRule: 'off' });
    const phone = client(room, { name: 'Nat' });
    phone.say({ t: 'sit', seat: 0 });
    const laptop = client(room, { token: phone.token });
    assert.equal(laptop.last().you, 0);
    phone.say({ t: 'start' });
    assert.deepEqual(laptop.last().view.hand, phone.last().view.hand);

    room.disconnect(phone.id, T());
    assert.equal(room.data.seats[0].disconnectedAt, null);
    assert.equal(laptop.last().roster[0].connected, true);
    room.disconnect(laptop.id, T());
    assert.equal(room.data.seats[0].disconnectedAt, T());
  });
});

describe('standing up and bot takeover', () => {
  test('standing mid-hand hands the seat to a bot at once', () => {
    const room = Room.create('ABCDE', T(), { washRule: 'off' });
    const a = client(room);
    const b = client(room);
    a.say({ t: 'sit', seat: 0 });
    b.say({ t: 'sit', seat: 1 });
    a.say({ t: 'start' });
    b.say({ t: 'stand' });
    assert.equal(a.last().roster[1].bot, true);
    assert.equal(a.last().roster[1].human, false);
    assert.equal(b.last().you, null);
    assert.deepEqual(b.last().view.hand, [], 'after standing you see no hand');
    // Someone else can now take it.
    const c = client(room);
    c.say({ t: 'sit', seat: 1 });
    assert.equal(c.last().you, 1);
    assert.equal(c.last().view.hand.length, 13);
  });

  test('a returning player can act in the partner-call phase', () => {
    const room = Room.create('ABCDE', T(), { washRule: 'off' });
    const a = client(room);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start' }); // dealer 0 → seat 1 (bot) bids first
    // Let bots pass/bid until seat 0 is to bid, then bid 7NT so seat 0 must call a partner.
    for (let i = 0; i < 20 && room.data.game.turn !== 0; i++) {
      clock += 2000;
      room.tick(T());
    }
    if (room.data.game.phase === 'bidding' && room.data.game.turn === 0) {
      a.say({ t: 'action', action: { type: 'bid', bid: '7NT' } });
    }
    for (let i = 0; i < 10 && room.data.game.phase === 'bidding'; i++) {
      clock += 2000;
      room.tick(T());
    }
    assert.equal(room.data.game.phase, 'partner');
    assert.equal(room.data.game.declarer, 0);

    room.disconnect(a.id, T());
    clock += ABANDON_MS / 2;
    room.tick(T());
    assert.equal(room.data.game.phase, 'partner', 'nobody calls for an absent but not-yet-abandoned declarer');

    const back = client(room, { token: a.token });
    const hand = back.last().view.hand;
    const card = ['AS', 'AH', 'AD', 'AC', 'KS', 'KH', 'KD', 'KC'].find((x) => !hand.includes(x));
    back.say({ t: 'action', action: { type: 'callPartner', card } });
    assert.equal(back.last().view.phase, 'play');
    assert.equal(back.last().view.partnerCard, card);
  });

  test('an abandoned declarer has the partner called by a bot', () => {
    const room = Room.create('ABCDE', T(), { washRule: 'off' });
    const a = client(room);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start' });
    for (let i = 0; i < 20 && room.data.game.turn !== 0; i++) {
      clock += 2000;
      room.tick(T());
    }
    a.say({ t: 'action', action: { type: 'bid', bid: '7NT' } });
    for (let i = 0; i < 10 && room.data.game.phase === 'bidding'; i++) {
      clock += 2000;
      room.tick(T());
    }
    room.disconnect(a.id, T());
    clock += ABANDON_MS;
    room.tick(T());
    assert.equal(room.data.game.phase, 'play');
    assert.ok(room.data.game.partnerCard);
  });
});
