// Playing with friends (web/start.js): reading a code or a pasted invite, what's shared, when the
// countdown runs, and who sends the deal.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parseCode, inviteUrl, inviteText, lineUp, dealDelay, readHand, WAIT_REACT, COUNTDOWN_MS } from '../web/start.js';
import { isReaction } from '../engine/reactions.js';
import { newGame } from '../engine/rules.js';
import { newMatch } from '../engine/match.js';
import { Room } from '../server/room.js';

describe('codes and invites', () => {
  test('typed or pasted', () => {
    assert.equal(parseCode('k7qmz'), 'K7QMZ');
    assert.equal(parseCode(' K7Q MZ '), 'K7QMZ');
    assert.equal(parseCode('https://bridge.natwong.dev/web/?room=K7QMZ'), 'K7QMZ');
    assert.equal(parseCode('Floating Bridge, room K7QMZhttps://bridge.natwong.dev/web/?room=K7QMZ'), 'K7QMZ');
    assert.equal(parseCode('https://bridge.natwong.dev/web/'), '', 'no code in it');
    assert.equal(parseCode('https://'), '', 'not the code HTTPS');
    assert.equal(parseCode(''), '');
  });

  test('the link holds the code and nothing else from the page address', () => {
    const url = inviteUrl('K7QMZ', 'https://bridge.natwong.dev/web/?room=OLDER&pid=secret#x');
    assert.equal(url, 'https://bridge.natwong.dev/web/?room=K7QMZ');
    assert.equal(inviteText('K7QMZ'), 'Floating Bridge, room K7QMZ');
  });
});

const four = (names = ['Ana', 'Bo', 'Cy', 'Di']) => names.map((name) => ({ name, human: !!name, connected: !!name, idle: false }));

describe('the countdown', () => {
  test('runs only with four people there, and starts again when the line-up changes', () => {
    assert.ok(lineUp(four()));
    assert.equal(lineUp(four(['Ana', 'Bo', 'Cy', null])), null);
    const gone = four();
    gone[2].connected = false;
    assert.equal(lineUp(gone), null);
    assert.notEqual(lineUp(four()), lineUp(four(['Ana', 'Bo', 'Cy', 'Ed'])));
    assert.equal(COUNTDOWN_MS, 5000);
  });

  test("the room's maker deals as it ends; the others a moment apart, in case that phone is asleep", () => {
    assert.equal(dealDelay(0, true), 0);
    const rest = [0, 1, 2, 3].map((s) => dealDelay(s, false));
    assert.ok(rest.every((d) => d >= 500), 'after the maker');
    assert.equal(new Set(rest).size, 4);
    assert.ok(Math.max(...rest) < 3000);
  });

  test('four pages sending "start" deal exactly one hand on the room server, and "Wait" is a reaction it passes on', () => {
    const room = Room.create('FRNDS', 0);
    const pages = [0, 1, 2, 3].map((i) => {
      const msgs = [];
      room.connect(String(i), { send: (m) => msgs.push(m) }, 0);
      const say = (m) => room.message(String(i), JSON.stringify(m), 0);
      say({ t: 'hello', name: `P${i}` });
      say({ t: 'sit', seat: i });
      return { say, msgs };
    });
    assert.ok(isReaction(WAIT_REACT));
    pages[2].say({ t: 'react', i: WAIT_REACT });
    for (const p of pages) assert.ok(p.msgs.some((m) => m.t === 'react' && m.seat === 2 && m.i === WAIT_REACT));
    for (const p of pages) p.say({ t: 'start' });
    assert.equal(room.data.handNo, 1);
    assert.equal(pages.filter((p) => p.msgs.some((m) => m.message === 'A hand is in progress')).length, 3, 'the page ignores that one');
  });
});

describe('a saved bot hand', () => {
  test('only something that looks like one is offered', () => {
    const hand = { state: newGame({ seed: 'x', dealer: 0 }), match: newMatch(4), dealer: 0, humans: [0] };
    assert.ok(readHand(JSON.stringify(hand)));
    for (const bad of ['', null, '{', '{}', JSON.stringify({ state: {} })]) assert.equal(readHand(bad), null);
  });
});
