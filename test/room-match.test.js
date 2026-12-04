// Matches in online rooms: length chosen at the start, hands counted, a new match after the last hand.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { Room } from '../server/room.js';
import { legalPlays } from '../engine/rules.js';

let clock = 5_000_000;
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

/** One human at South, bots elsewhere: play the hand to the end. */
function finishHand(room, a) {
  for (let guard = 0; guard < 600; guard++) {
    clock += 2000;
    room.tick(T());
    const v = a.last().view;
    if (v.phase === 'done') return a.last();
    if (v.phase === 'bidding' && v.turn === 0) a.say({ t: 'action', action: { type: 'pass' } });
    else if (v.phase === 'partner' && v.declarer === 0) {
      const card = ['AS', 'AH', 'AD', 'AC', 'KS', 'KH'].find((c) => !v.hand.includes(c));
      a.say({ t: 'action', action: { type: 'callPartner', card } });
    } else if (v.phase === 'play' && v.turn === 0) a.say({ t: 'action', action: { type: 'play', card: legalPlays(v, 0)[0] } });
  }
  throw new Error('hand did not finish');
}

describe('matches in rooms', () => {
  test('a 4-hand match: counted per finished hand, then over, then a fresh match', () => {
    const room = Room.create('MATCH', T(), { washRule: 'off' });
    const a = client(room, 1);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start', config: { matchLength: 4 } });
    assert.deepEqual(a.last().match, { length: 4, hands: 0, over: false, winners: [], history: [] });
    let s;
    for (let h = 1; h <= 4; h++) {
      if (h > 1) a.say({ t: 'start' });
      s = finishHand(room, a);
      assert.equal(s.match.hands, h);
    }
    assert.equal(s.match.over, true);
    assert.ok(s.match.winners.length >= 1);
    const top = Math.max(...s.tally);
    assert.deepEqual(s.match.winners, [0, 1, 2, 3].filter((p) => s.tally[p] === top));
    // Next deal starts a new match from zero.
    a.say({ t: 'start', config: { matchLength: 8 } });
    assert.deepEqual(a.last().match, { length: 8, hands: 0, over: false, winners: [], history: [] });
    assert.deepEqual(a.last().tally, [0, 0, 0, 0]);
  });

  test('the length can only change between matches, and bad lengths fall back to 4', () => {
    const room = Room.create('MATCH', T(), { washRule: 'off' });
    const a = client(room, 1);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start', config: { matchLength: 99 } });
    assert.equal(a.last().match.length, 4);
    finishHand(room, a);
    a.say({ t: 'start', config: { matchLength: 8 } });
    assert.equal(a.last().match.length, 4, 'mid-match: unchanged');
    assert.equal(a.last().match.hands, 1);
  });

  test('a running tally (length 0) never ends', () => {
    const room = Room.create('MATCH', T(), { washRule: 'off' });
    const a = client(room, 1);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start', config: { matchLength: 0 } });
    for (let h = 0; h < 5; h++) {
      if (h) a.say({ t: 'start' });
      const s = finishHand(room, a);
      assert.equal(s.match.over, false);
      assert.equal(s.match.hands, h + 1);
    }
  });

  test('rooms saved before matches existed load with their tally as an open-ended match', () => {
    const old = Room.create('MATCH', T()).toJSON();
    delete old.match;
    old.tally = [3, 1, 3, 1];
    old.handNo = 4;
    const room = Room.fromJSON(structuredClone(old));
    assert.deepEqual(room.toJSON().match, { length: 0, hands: 4, tally: [3, 1, 3, 1] });
  });
});
