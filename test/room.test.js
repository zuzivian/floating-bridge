import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  Room,
  newRoomCode,
  newToken,
  cleanName,
  CODE_RE,
  ABANDON_MS,
  BOT_DELAY_MS,
  IDLE_EXPIRE_MS,
  MAX_CONNECTIONS,
  RATE_LIMIT_PER_SEC,
} from '../server/room.js';
import { legalPlays, legalBids } from '../engine/rules.js';

let clock = 1_000_000;
const T = () => clock;

function client(room, id, { name = `P${id}`, token } = {}) {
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
  c.token = c.last('welcome')?.token ?? c.token;
  return c;
}

/** Drive bots until a human seat must act (or the hand ends). */
function runBots(room, maxSteps = 500) {
  for (let i = 0; i < maxSteps; i++) {
    clock += 2000;
    const { changed } = room.tick(T());
    if (!changed) return;
  }
}

/** Room with 4 seated humans and a started hand. */
function fullTable() {
  const room = Room.create('ABCDE', T(), { washRule: 'off' });
  const cs = [0, 1, 2, 3].map((i) => client(room, i + 1));
  cs.forEach((c, i) => c.say({ t: 'sit', seat: i }));
  cs[0].say({ t: 'start' });
  return { room, cs };
}

describe('room codes and tokens', () => {
  test('codes avoid lookalike characters', () => {
    for (let i = 0; i < 500; i++) {
      const c = newRoomCode();
      assert.match(c, CODE_RE);
      assert.ok(!/[01OIL]/.test(c));
    }
  });
  test('tokens are 128-bit hex and unique', () => {
    const a = newToken();
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.notEqual(a, newToken());
  });
  test('names are trimmed, stripped and capped', () => {
    assert.equal(cleanName('  Nat\u0000\n  '), 'Nat');
    assert.equal(cleanName('x'.repeat(50)).length, 20);
    assert.equal(cleanName(''), 'Player');
    assert.equal(cleanName(undefined), 'Player');
  });
});

describe('joining and seats', () => {
  test('hello issues a token; seats are claimed and released', () => {
    const room = Room.create('ABCDE', T());
    const a = client(room, 1, { name: 'Ana' });
    assert.match(a.token, /^[0-9a-f]{32}$/);
    assert.equal(a.last('welcome').seat, null);
    a.say({ t: 'sit', seat: 2 });
    assert.equal(a.last().you, 2);
    assert.deepEqual(a.last().roster[2], { name: 'Ana', human: true, connected: true, bot: false, idle: false, open: false, rating: null, botInMs: null });
    assert.equal(a.last().roster[0].bot, true);

    const b = client(room, 2);
    b.say({ t: 'sit', seat: 2 });
    assert.equal(b.last('error').message, 'Seat taken');
    a.say({ t: 'sit', seat: 1 });
    assert.equal(a.last('error').message, 'You are already seated');
    a.say({ t: 'stand' });
    assert.equal(a.last().you, null);
    assert.equal(a.last().roster[2].human, false);
  });

  test('must say hello first; bad messages are rejected', () => {
    const room = Room.create('ABCDE', T());
    const c = { msgs: [], send: (o) => c.msgs.push(o) };
    room.connect('x', c, T());
    room.message('x', JSON.stringify({ t: 'sit', seat: 0 }), T());
    assert.equal(c.msgs.at(-1).message, 'Say hello first');
    room.message('x', '{not json', T());
    assert.equal(c.msgs.at(-1).message, 'Bad JSON');
    room.message('x', 'x'.repeat(5000), T());
    assert.equal(c.msgs.at(-1).message, 'Message too large');
    const a = client(room, 'y');
    a.say({ t: 'bogus' });
    assert.match(a.last('error').message, /Unknown message/);
    a.say({ t: 'sit', seat: 7 });
    assert.equal(a.last('error').message, 'Bad seat');
  });

  test('rate limit and connection cap', () => {
    const room = Room.create('ABCDE', T());
    const a = client(room, 1);
    for (let i = 0; i < RATE_LIMIT_PER_SEC + 5; i++) a.say({ t: 'name', name: 'x' });
    assert.equal(a.last('error').message, 'Slow down');
    clock += 1001;
    a.say({ t: 'name', name: 'ok' });
    assert.notEqual(a.msgs.at(-1).t, 'error');

    const r2 = Room.create('FGHJK', T());
    for (let i = 0; i < MAX_CONNECTIONS; i++) assert.equal(r2.connect(`c${i}`, { send() {} }, T()), true);
    const msgs = [];
    assert.equal(r2.connect('extra', { send: (o) => msgs.push(o) }, T()), false);
    assert.equal(msgs[0].message, 'Room is full');
  });

  test('only seated players can start; bots fill empty seats', () => {
    const room = Room.create('ABCDE', T(), { washRule: 'off' });
    const a = client(room, 1);
    a.say({ t: 'start' });
    assert.equal(a.last('error').message, 'Sit down to start a hand');
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start' });
    assert.equal(a.last().view.phase, 'bidding');
    assert.equal(a.last().handNo, 1);
    a.say({ t: 'start' });
    assert.equal(a.last('error').message, 'A hand is in progress');
  });

  test('config from clients is whitelisted', () => {
    const room = Room.create('ABCDE', T());
    const a = client(room, 1);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start', config: { washRule: 'auto', trumpMustBeBroken: false, evil: 1, washThreshold: 40 } });
    const cfg = a.last().config;
    assert.equal(cfg.washRule, 'auto');
    assert.equal(cfg.trumpMustBeBroken, false);
    assert.equal(cfg.washThreshold, 4);
    assert.equal(cfg.evil, undefined);
  });
});

describe('server-authoritative play', () => {
  test('a full hand with 1 human and 3 bots completes; tally updates', () => {
    const room = Room.create('ABCDE', T());
    const a = client(room, 1);
    a.say({ t: 'sit', seat: 0 });
    a.say({ t: 'start' });
    for (let guard = 0; guard < 400; guard++) {
      runBots(room);
      const v = a.last().view;
      if (v.phase === 'done') break;
      if (v.phase === 'bidding' && v.turn === 0) a.say({ t: 'action', action: { type: 'pass' } });
      else if (v.phase === 'partner' && v.declarer === 0) {
        const card = ['AS', 'AH', 'AD', 'AC', 'KS', 'KH'].find((c) => !v.hand.includes(c));
        a.say({ t: 'action', action: { type: 'callPartner', card } });
      } else if (v.phase === 'play' && v.turn === 0) {
        a.say({ t: 'action', action: { type: 'play', card: legalPlays(v, 0)[0] } });
      }
    }
    const s = a.last();
    assert.equal(s.view.phase, 'done');
    assert.equal(s.tally.reduce((x, y) => x + y), s.view.result.winners.length);
  });

  test('the server ignores the client-supplied player field', () => {
    const { room, cs } = fullTable();
    const v = cs[0].last().view;
    const turn = v.turn;
    const other = cs[(turn + 1) % 4];
    other.say({ t: 'action', action: { type: 'pass', player: turn } });
    assert.equal(other.last('error').message, 'Not your turn');
    assert.equal(room.data.game.turn, turn);
  });

  test('illegal moves get an error only for the sender', () => {
    const { cs } = fullTable();
    const turn = cs[0].last().view.turn;
    const before = cs.map((c) => c.msgs.length);
    cs[turn].say({ t: 'action', action: { type: 'bid', bid: '9Z' } });
    assert.match(cs[turn].last('error').message, /Bad bid/);
    cs.forEach((c, i) => i !== turn && assert.equal(c.msgs.length, before[i]));
  });

  test('spectators cannot play and see no hand', () => {
    const { room, cs } = fullTable();
    const spec = client(room, 9);
    assert.equal(spec.last().you, null);
    assert.deepEqual(spec.last().view.hand, []);
    assert.equal(spec.last().spectators, 1);
    spec.say({ t: 'action', action: { type: 'pass' } });
    assert.equal(spec.last('error').message, 'Spectators cannot play');
    assert.ok(cs[0].last().spectators === 1);
  });
});

describe('hidden information never leaks', () => {
  /** Assert no message to seat i reveals another seat's current cards, the seed, or anyone's token. */
  function assertNoLeak(room, cs) {
    const g = room.data.game;
    cs.forEach((c, i) => {
      const seat = room.seatOf(c.token);
      for (const m of c.msgs.slice(c.checked || 0)) {
        const text = JSON.stringify(m);
        assert.ok(!text.includes(g.seed), 'seed leaked');
        for (const other of cs) if (other !== c) assert.ok(!text.includes(other.token), 'token leaked');
        if (m.t !== 'state' || !m.view) continue;
        // Cards still held by others must not appear anywhere in this frame.
        for (let p = 0; p < 4; p++) {
          if (p === seat) continue;
          for (const card of g.hands[p]) {
            if (card === g.partnerCard) continue; // the called card is public
            assert.ok(!text.includes(`"${card}"`), `seat ${seat} saw ${card} from seat ${p} (frame ${i})`);
          }
        }
        if (!g.partnerRevealed && seat !== g.partner && g.phase !== 'done') {
          assert.equal(m.view.partner, null, 'partner seat leaked');
        }
      }
      c.checked = c.msgs.length;
    });
  }

  test('no frame ever shows other hands, the seed, tokens or the secret partner', () => {
    for (let round = 0; round < 6; round++) {
      const { room, cs } = fullTable();
      const spec = client(room, 99);
      assertNoLeak(room, [...cs, spec]);
      for (let step = 0; step < 200 && room.data.game.phase !== 'done'; step++) {
        const g = room.data.game;
        const p = g.phase === 'partner' ? g.declarer : g.turn;
        const v = cs[p].last().view;
        let action;
        if (g.phase === 'bidding') {
          action = g.highBid === null && p === g.dealer ? { type: 'bid', bid: legalBids(v)[0] } : { type: 'pass' };
          if (g.highBid === null && g.auction.length === 3) action = { type: 'bid', bid: '1NT' };
        } else if (g.phase === 'partner') {
          const card = ['AS', 'AH', 'AD', 'AC', 'KS', 'KH', 'KD'].find((c) => !v.hand.includes(c));
          action = { type: 'callPartner', card };
        } else {
          action = { type: 'play', card: legalPlays(v, p)[(round + step) % legalPlays(v, p).length] };
        }
        cs[p].say({ t: 'action', action });
        assertNoLeak(room, [...cs, spec]);
      }
      assert.equal(room.data.game.phase, 'done');
    }
  });
});

describe('reconnect and abandonment', () => {
  test('reconnecting with the token reclaims the same seat and hand', () => {
    const { room, cs } = fullTable();
    const handBefore = cs[1].last().view.hand;
    room.disconnect(cs[1].id, T());
    assert.equal(cs[0].last().roster[1].connected, false);
    assert.equal(cs[0].last().roster[1].bot, false, 'not a bot yet');
    clock += 30_000;
    const back = client(room, 'back', { token: cs[1].token });
    assert.equal(back.last('welcome').seat, 1);
    assert.equal(back.last().you, 1);
    assert.deepEqual(back.last().view.hand, handBefore);
    assert.equal(cs[0].last().roster[1].connected, true);
  });

  test('a seat gone for 90 s is played by a bot until its owner returns', () => {
    const room = Room.create('ABCDE', T(), { washRule: 'off' });
    const a = client(room, 1);
    const b = client(room, 2);
    a.say({ t: 'sit', seat: 0 });
    b.say({ t: 'sit', seat: 1 });
    a.say({ t: 'start' });
    // Get to a point where seat 1 must act.
    for (let i = 0; i < 50; i++) {
      const g = room.data.game;
      if (g.turn === 1) break;
      if (g.turn === 0) a.say({ t: 'action', action: { type: g.highBid ? 'pass' : 'bid', bid: '1C' } });
      else runBots(room, 1);
    }
    assert.equal(room.data.game.turn, 1);
    room.disconnect(b.id, T());
    const t0 = T();
    assert.equal(room.nextAlarm(t0), t0 + ABANDON_MS);
    clock += ABANDON_MS - 1000;
    assert.equal(room.tick(T()).changed, false, 'still waiting for the human');
    clock += 1000;
    assert.equal(room.isBotSeat(1, T()), true);
    assert.equal(room.tick(T()).changed, true, 'bot acted for the abandoned seat');
    assert.equal(a.last().roster[1].bot, true);

    const back = client(room, 3, { token: b.token });
    assert.equal(back.last().you, 1);
    assert.equal(room.isBotSeat(1, T()), false);
    assert.equal(a.last().roster[1].bot, false);
  });

  test('state survives serialisation (e.g. Durable Object eviction)', () => {
    const { room, cs } = fullTable();
    const copy = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));
    assert.deepEqual(copy.data.game, room.data.game);
    // Re-attach one socket; the others are treated as disconnected from now.
    copy.attach('n1', { send() {} }, cs[0].token, T());
    copy.reconcile(T());
    assert.equal(copy.data.seats[0].disconnectedAt, null);
    assert.equal(copy.data.seats[1].disconnectedAt, T());
  });

  test('idle rooms expire after 24 h with nobody connected', () => {
    const room = Room.create('ABCDE', T());
    const a = client(room, 1);
    room.disconnect(a.id, T());
    assert.equal(room.nextAlarm(T()), T() + IDLE_EXPIRE_MS);
    clock += IDLE_EXPIRE_MS;
    assert.equal(room.tick(T()).expired, true);
  });

  test('bots wait BOT_DELAY_MS between moves', () => {
    const room = Room.create('ABCDE', T(), { washRule: 'off' });
    const a = client(room, 1);
    a.say({ t: 'sit', seat: 2 });
    a.say({ t: 'start' }); // dealer becomes 0, seat 1 (a bot) bids first
    assert.equal(room.data.game.turn, 1);
    assert.equal(room.tick(T()).changed, false);
    assert.equal(room.nextAlarm(T()), T() + BOT_DELAY_MS);
    clock += BOT_DELAY_MS;
    assert.equal(room.tick(T()).changed, true);
  });
});
