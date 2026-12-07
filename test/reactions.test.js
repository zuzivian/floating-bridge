// Quick reactions: a fixed set by index, seated players only, between hands only, rate-limited, never stored.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room } from '../server/room.js';
import { REACTIONS, REACTION_GAP_MS, isReaction } from '../engine/reactions.js';

let clock = 50_000_000;
const T = () => clock;

function client(room, id, name = `P${id}`) {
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
  c.say({ t: 'hello', name });
  return c;
}

function table() {
  const room = Room.create('REACT', T(), { washRule: 'off' });
  const ana = client(room, 1, 'Ana');
  const bo = client(room, 2, 'Bo');
  const watcher = client(room, 3, 'Wat');
  ana.say({ t: 'sit', seat: 0 });
  bo.say({ t: 'sit', seat: 2 });
  return { room, ana, bo, watcher };
}

describe('quick reactions', () => {
  test('a fixed set of six, checked by index', () => {
    assert.equal(REACTIONS.length, 6);
    for (const bad of [-1, 6, 1.5, '0', 'Nice!', null, undefined, {}]) assert.equal(isReaction(bad), false, String(bad));
    assert.ok(isReaction(0) && isReaction(5));
  });

  test('between hands, a seated player\'s reaction reaches everyone, spectators too, and nothing else changes', () => {
    const { room, ana, bo, watcher } = table();
    const seq = room.data.seq;
    const before = JSON.stringify(room.toJSON());
    ana.say({ t: 'react', i: 3 });
    for (const c of [ana, bo, watcher]) assert.deepEqual(c.last('react'), { t: 'react', seat: 0, i: 3 });
    assert.equal(room.data.seq, seq, 'no new state broadcast');
    assert.equal(JSON.stringify(room.toJSON()), before, 'nothing stored');
  });

  test('only an index: text, out of range, or anything else is refused', () => {
    const { ana, bo } = table();
    for (const i of ['Nice!', 6, -1, 2.5, null]) {
      ana.say({ t: 'react', i });
      assert.equal(ana.last('error').message, 'Bad reaction');
    }
    ana.say({ t: 'react', i: 0, text: 'my partner has the ace' });
    assert.deepEqual(bo.last('react'), { t: 'react', seat: 0, i: 0 }, 'extra fields are never passed on');
  });

  test('spectators cannot react', () => {
    const { watcher, ana } = table();
    watcher.say({ t: 'react', i: 0 });
    assert.equal(watcher.last('error').message, 'Sit down to react');
    assert.equal(ana.last('react'), undefined);
  });

  test('not while a hand is being played (it could signal a partner); fine again once it ends', () => {
    const { room, ana, bo } = table();
    ana.say({ t: 'start' });
    ana.say({ t: 'react', i: 1 });
    assert.equal(ana.last('error').message, 'Reactions are for between hands');
    assert.equal(bo.last('react'), undefined);
    room.data.game = { ...room.data.game, phase: 'done' };
    ana.say({ t: 'react', i: 1 });
    assert.deepEqual(bo.last('react'), { t: 'react', seat: 0, i: 1 });
  });

  test('one reaction per seat every few seconds', () => {
    const { ana, bo } = table();
    ana.say({ t: 'react', i: 0 });
    ana.say({ t: 'react', i: 1 });
    assert.equal(ana.last('error').message, 'One reaction at a time');
    assert.equal(bo.msgs.filter((m) => m.t === 'react').length, 1);
    bo.say({ t: 'react', i: 2 });
    assert.equal(ana.last('react').seat, 2, 'another seat is not held up');
    clock += REACTION_GAP_MS;
    ana.say({ t: 'react', i: 1 });
    assert.equal(bo.msgs.filter((m) => m.t === 'react' && m.seat === 0).length, 2);
  });
});
