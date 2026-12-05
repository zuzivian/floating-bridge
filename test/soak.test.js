// Soak test for online rooms on flaky phones: four players over the real Durable Object adapter
// (a fake Workers runtime), with the object hibernating at random, phones dropping and coming back,
// and alarms firing late. Seeded, so a failure replays exactly.
//
// After every step: each connected phone's last view of its hand matches the stored game, every
// player still owns their seat (a bot covers a dropped seat; the owner gets it back), the stored room
// always reloads, and hands keep finishing.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { RoomDO } from '../server/worker.js';
import { Room, ABANDON_MS } from '../server/room.js';
import { legalBids, legalPlays, callableCards } from '../engine/rules.js';
import { mulberry32 } from '../engine/rng.js';

class FakeWS {
  constructor() {
    this.sent = [];
    this.closed = null;
    this.att = null;
  }
  send(s) {
    if (this.closed == null) this.sent.push(JSON.parse(s));
  }
  close(code) {
    this.closed = code ?? 1000;
  }
  serializeAttachment(a) {
    this.att = structuredClone(a);
  }
  deserializeAttachment() {
    return this.att;
  }
  last(t = 'state') {
    return this.sent.findLast((m) => m.t === t);
  }
}

class FakeState {
  constructor() {
    this.store = new Map();
    this.sockets = [];
    this.alarmAt = null;
    this.storage = {
      get: async (k) => structuredClone(this.store.get(k)),
      put: async (k, v) => void this.store.set(k, structuredClone(v)),
      deleteAll: async () => void this.store.clear(),
      setAlarm: async (t) => void (this.alarmAt = t),
      deleteAlarm: async () => void (this.alarmAt = null),
    };
  }
  acceptWebSocket(ws) {
    this.sockets.push(ws);
  }
  getWebSockets() {
    return this.sockets.filter((s) => s.closed == null);
  }
}

const RealResponse = globalThis.Response;
before(() => {
  globalThis.WebSocketPair = class {
    constructor() {
      this[0] = new FakeWS();
      this[1] = new FakeWS();
    }
  };
});
after(() => delete globalThis.WebSocketPair);

async function soak(seed, steps) {
  const rand = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const state = new FakeState();
  let clock = 1_700_000_000_000;
  const make = () => {
    const d = new RoomDO(state, {});
    d.now = () => clock;
    return d;
  };
  let dobj = make();
  assert.equal((await dobj.fetch(new Request('https://room/init?code=SOAKS', { method: 'POST' }))).status, 201);

  const upgrade = async () => {
    globalThis.Response = class {
      constructor(body, init = {}) {
        this.status = init.status;
        this.webSocket = init.webSocket;
      }
    };
    try {
      await dobj.fetch(new Request('https://room/ws'));
    } finally {
      globalThis.Response = RealResponse;
    }
    return state.sockets.at(-1);
  };

  const phones = [0, 1, 2, 3].map((i) => ({ i, name: `P${i}`, pid: String(i).repeat(32), ws: null, token: null }));
  const connect = async (ph) => {
    ph.ws = await upgrade();
    await dobj.webSocketMessage(ph.ws, JSON.stringify({ t: 'hello', name: ph.name, pid: ph.pid, token: ph.token ?? undefined }));
    ph.token = ph.ws.last('welcome').token;
    if (ph.ws.last('welcome').seat === null) await dobj.webSocketMessage(ph.ws, JSON.stringify({ t: 'sit', seat: ph.i }));
  };
  for (const ph of phones) await connect(ph);

  const stored = () => Room.fromJSON(structuredClone(state.store.get('room')));
  let handsDone = 0;
  let lastHandNo = 0;
  const stats = { hibernate: 0, drop: 0, back: 0, actions: 0, alarms: 0, botCovered: 0 };

  for (let step = 0; step < steps; step++) {
    clock += 400 + Math.floor(rand() * 900);
    const r = rand();
    const online = phones.filter((p) => p.ws && p.ws.closed == null);
    const offline = phones.filter((p) => !p.ws || p.ws.closed != null);
    if (r < 0.04) {
      dobj = make(); // hibernation: a fresh object; state and sockets survive
      stats.hibernate++;
    } else if (r < 0.07 && online.length > 1) {
      const ph = pick(online);
      ph.ws.close(1001);
      await dobj.webSocketClose(ph.ws); // the phone went into a tunnel
      stats.drop++;
    } else if (r < 0.095 && offline.length) {
      const ph = pick(offline);
      if (stored().isBotSeat(ph.i, clock)) stats.botCovered++; // gone long enough for a bot to play for them
      await connect(ph); // ...and came out again: the seat comes back
      stats.back++;
    } else if (state.alarmAt != null && clock >= state.alarmAt) {
      await dobj.alarm(); // bots and timers
      stats.alarms++;
    } else {
      // Whoever's turn it is (and is here) acts; between hands, someone deals.
      for (const ph of online) {
        const s = ph.ws.last();
        const v = s?.view;
        if (!s || s.you === null) continue;
        let action = null;
        if (!v || v.phase === 'done') action = rand() < 0.3 ? { t: 'start', config: { washRule: 'off' } } : null;
        else if (v.turn === s.you && v.phase === 'bidding') {
          const bids = legalBids(v);
          action = { t: 'action', action: rand() < 0.75 || !bids.length ? { type: 'pass' } : { type: 'bid', bid: bids[0] } };
        } else if (v.turn === s.you && v.phase === 'partner') action = { t: 'action', action: { type: 'callPartner', card: pick(callableCards(v)) } };
        else if (v.turn === s.you && v.phase === 'play') action = { t: 'action', action: { type: 'play', card: pick(legalPlays(v, s.you)) } };
        if (action) {
          await dobj.webSocketMessage(ph.ws, JSON.stringify(action));
          stats.actions++;
          break;
        }
      }
    }

    // Invariants.
    const room = stored();
    const d = room.toJSON();
    for (const ph of phones) assert.equal(d.seats[ph.i]?.token, ph.token, `step ${step}: ${ph.name} lost their seat`);
    if (d.game) {
      for (const ph of phones.filter((p) => p.ws && p.ws.closed == null)) {
        const v = ph.ws.last()?.view;
        if (!v || !v.hand) continue;
        assert.deepEqual([...v.hand].sort(), [...d.game.hands[ph.i]].sort(), `step ${step}: ${ph.name} sees a stale hand`);
      }
      if (d.game.phase === 'done' && d.handNo !== lastHandNo) {
        handsDone++;
        lastHandNo = d.handNo;
      }
    }
  }
  return { handsDone, stats };
}

describe('soak: four phones, hibernation, drops and reconnects', () => {
  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: hands keep finishing and nobody loses a seat or sees a stale hand`, async () => {
      const { handsDone, stats } = await soak(seed, 6000);
      if (process.env.SOAK_VERBOSE) console.log(seed, handsDone, stats);
      assert.ok(stats.hibernate > 50 && stats.drop > 50 && stats.back > 50, JSON.stringify(stats));
      assert.ok(stats.botCovered > 5, `a bot covered dropped seats and owners got them back: ${JSON.stringify(stats)}`);
      assert.ok(handsDone >= 5, `only ${handsDone} hands finished: ${JSON.stringify(stats)}`);
    });
  }
});
