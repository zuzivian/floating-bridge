// Transport-agnostic online room. The server holds the only full game state;
// every connection only ever receives playerView(state, itsSeat).
//
// Adapters (server/local.js for Node, server/worker.js for Cloudflare Durable
// Objects) own the sockets and timers and call:
//   connect / attach / disconnect / message / tick / nextAlarm / toJSON
// All time-dependent methods take `now` (ms) so the logic is testable.

import { newGame, applyAction, playerView, RulesError, DEFAULT_CONFIG } from '../engine/rules.js';
import { newMatch, recordHand, matchOver, matchWinners, cleanMatchLength } from '../engine/match.js';
import { botAction } from '../engine/bots.js';
import { cleanName } from '../engine/names.js';

export { cleanName };
import { isRated } from '../engine/rating.js';
import { playerKey, PLAYER_ID_RE, publicRating } from './ratings.js';

export const BOT_DELAY_MS = 800;
export const TRICK_PAUSE_MS = 1500;
export const ABANDON_MS = 90_000;
export const IDLE_EXPIRE_MS = 24 * 60 * 60 * 1000;
export const MAX_CONNECTIONS = 24;
export const MAX_MESSAGE_BYTES = 4096;
export const RATE_LIMIT_PER_SEC = 20;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
export const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;

function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}
export const newToken = () => [...randomBytes(16)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const newRoomCode = () => [...randomBytes(5)].map((x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('');
const newSeed = () => newToken();

function cleanConfig(cfg = {}) {
  const out = {};
  if (['optional', 'auto', 'off'].includes(cfg.washRule)) out.washRule = cfg.washRule;
  if (typeof cfg.trumpMustBeBroken === 'boolean') out.trumpMustBeBroken = cfg.trumpMustBeBroken;
  if (typeof cfg.allowCallOwnCard === 'boolean') out.allowCallOwnCard = cfg.allowCallOwnCard;
  if ([3, 4].includes(cfg.washThreshold)) out.washThreshold = cfg.washThreshold;
  if (['declarer', 'left'].includes(cfg.noTrumpLeader)) out.noTrumpLeader = cfg.noTrumpLeader;
  if (typeof cfg.revealWhenDefendersNeedOne === 'boolean') out.revealWhenDefendersNeedOne = cfg.revealWhenDefendersNeedOne;
  if (['hands', 'points'].includes(cfg.scoring)) out.scoring = cfg.scoring;
  return out;
}

export class Room {
  /** @param {object} data serialisable room data (see Room.create) */
  constructor(data) {
    this.data = data;
    /** connId -> { send(obj), bind?(token), token, rate: {start, count} } */
    this.conns = new Map();
    /** Rating work for the adapter (see takeRatingJobs). Not saved: a lost lookup only delays a number. */
    this.ratingJobs = [];
  }

  static create(code, now, config = {}) {
    return new Room({
      code,
      createdAt: now,
      lastActivity: now,
      seats: [null, null, null, null], // { token, name, disconnectedAt, pkey, rating }
      config: { ...DEFAULT_CONFIG, ...cleanConfig(config) },
      game: null,
      dealer: 3,
      handNo: 0,
      match: newMatch(),
      botDueAt: null,
      seq: 0,
    });
  }

  static fromJSON(data) {
    // Rooms stored before matches existed kept a bare running tally: carry it on as an open-ended match.
    if (!data.match) {
      data.match = { length: 0, hands: data.handNo || 0, tally: data.tally || [0, 0, 0, 0] };
      delete data.tally;
    }
    // Rooms saved by the first ratings release kept the raw player ID in each seat: hash it now.
    for (const seat of data.seats || []) {
      if (seat && 'pid' in seat) {
        seat.pkey = seat.pkey ?? playerKey(seat.pid);
        delete seat.pid;
      }
    }
    if (Array.isArray(data.ratedSeats)) data.ratedSeats = data.ratedSeats.map((p) => (p && PLAYER_ID_RE.test(p) ? playerKey(p) : p));
    return new Room(data);
  }

  toJSON() {
    return this.data;
  }

  // ---------- connections ----------

  /** Register a brand-new socket. Returns false if the room is full. */
  connect(connId, conn, now) {
    if (this.conns.size >= MAX_CONNECTIONS) {
      conn.send({ t: 'error', message: 'Room is full' });
      return false;
    }
    this.conns.set(connId, { ...conn, token: null, rate: { start: now, count: 0 } });
    return true;
  }

  /** Re-register a socket that survived a restart (e.g. Durable Object hibernation). Sends nothing. */
  attach(connId, conn, token, now) {
    this.conns.set(connId, { ...conn, token: token ?? null, rate: { start: now, count: 0 } });
  }

  /** After re-attaching sockets: seated players with no live socket start their abandonment clock. */
  reconcile(now) {
    for (const s of this.data.seats) {
      if (s && !this.isConnected(s.token) && s.disconnectedAt == null) s.disconnectedAt = now;
    }
  }

  disconnect(connId, now) {
    const c = this.conns.get(connId);
    if (!c) return;
    this.conns.delete(connId);
    const seat = this.seatOf(c.token);
    if (seat !== null && !this.isConnected(c.token)) {
      this.data.seats[seat].disconnectedAt = now;
    }
    this.data.lastActivity = now;
    this.broadcast(now);
  }

  isConnected(token) {
    if (!token) return false;
    for (const c of this.conns.values()) if (c.token === token) return true;
    return false;
  }

  seatOf(token) {
    if (!token) return null;
    const i = this.data.seats.findIndex((s) => s && s.token === token);
    return i === -1 ? null : i;
  }

  /** A seat is played by a bot if it is empty, or its owner has been gone for ABANDON_MS. */
  isBotSeat(i, now) {
    const s = this.data.seats[i];
    if (!s) return true;
    if (this.isConnected(s.token)) return false;
    return s.disconnectedAt != null && now - s.disconnectedAt >= ABANDON_MS;
  }

  // ---------- messages ----------

  message(connId, raw, now) {
    const c = this.conns.get(connId);
    if (!c) return;
    const reply = (obj) => c.send(obj);

    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) return reply({ t: 'error', message: 'Message too large' });
    if (now - c.rate.start >= 1000) c.rate = { start: now, count: 0 };
    if (++c.rate.count > RATE_LIMIT_PER_SEC) return reply({ t: 'error', message: 'Slow down' });

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return reply({ t: 'error', message: 'Bad JSON' });
    }
    if (!msg || typeof msg !== 'object') return reply({ t: 'error', message: 'Bad message' });

    if (msg.t === 'hello') return this.onHello(c, msg, now);
    if (!c.token) return reply({ t: 'error', message: 'Say hello first' });

    const seat = this.seatOf(c.token);
    const d = this.data;
    switch (msg.t) {
      case 'sit': {
        const i = msg.seat;
        if (!Number.isInteger(i) || i < 0 || i > 3) return reply({ t: 'error', message: 'Bad seat' });
        if (seat !== null) return reply({ t: 'error', message: 'You are already seated' });
        if (d.seats[i]) return reply({ t: 'error', message: 'Seat taken' });
        d.seats[i] = { token: c.token, name: cleanName(msg.name ?? c.name), disconnectedAt: null, pkey: this.freeKey(c.pkey), rating: null };
        this.lookupRating(d.seats[i]);
        break;
      }
      case 'stand':
        if (seat === null) return reply({ t: 'error', message: 'You are not seated' });
        d.seats[seat] = null;
        break;
      case 'name':
        c.name = cleanName(msg.name);
        if (seat !== null) d.seats[seat].name = c.name;
        break;
      case 'start': {
        if (seat === null) return reply({ t: 'error', message: 'Sit down to start a hand' });
        if (d.game && d.game.phase !== 'done') return reply({ t: 'error', message: 'A hand is in progress' });
        d.config = { ...d.config, ...cleanConfig(msg.config) };
        // A finished match (or the first hand) starts a new one, at the length asked for.
        if (matchOver(d.match) || d.match.hands === 0) d.match = newMatch(cleanMatchLength(msg.config?.matchLength ?? d.match.length));
        d.dealer = (d.dealer + 1) % 4;
        d.handNo += 1;
        d.game = newGame({ seed: newSeed(), dealer: d.dealer, config: d.config });
        // Who is rated for this hand is fixed when it is dealt, so standing up mid-hand doesn't dodge a loss.
        d.ratedSeats = d.seats.map((s) => s?.pkey ?? null);
        d.botDueAt = now + BOT_DELAY_MS;
        break;
      }
      case 'action': {
        if (seat === null) return reply({ t: 'error', message: 'Spectators cannot play' });
        if (!d.game) return reply({ t: 'error', message: 'No hand in progress' });
        const a = msg.action || {};
        // The seat always comes from the connection's token, never from the client.
        const action = { type: a.type, player: seat, bid: a.bid, card: a.card };
        try {
          this.apply(action, now);
        } catch (e) {
          if (e instanceof RulesError) return reply({ t: 'error', message: e.message });
          throw e;
        }
        break;
      }
      default:
        return reply({ t: 'error', message: `Unknown message: ${String(msg.t).slice(0, 20)}` });
    }
    d.lastActivity = now;
    this.broadcast(now);
  }

  onHello(c, msg, now) {
    if (c.token) return c.send({ t: 'error', message: 'Already said hello' });
    const token = typeof msg.token === 'string' && TOKEN_RE.test(msg.token) ? msg.token : newToken();
    c.token = token;
    c.name = cleanName(msg.name);
    c.pkey = playerKey(msg.pid); // only the hash is kept, even in memory
    c.bind?.(token);
    const seat = this.seatOf(token);
    if (seat !== null) {
      const s = this.data.seats[seat];
      s.disconnectedAt = null; // reclaim
      if (!s.pkey && c.pkey) {
        s.pkey = this.freeKey(c.pkey);
        this.lookupRating(s);
      }
    }
    this.data.lastActivity = now;
    c.send({ t: 'welcome', token, code: this.data.code, seat });
    this.broadcast(now);
  }

  apply(action, now) {
    const d = this.data;
    const before = d.game;
    d.game = applyAction(d.game, action);
    if (d.game.phase === 'done' && before.phase !== 'done') {
      d.match = recordHand(d.match, d.game);
      const rated = (d.ratedSeats || []).filter(Boolean);
      if (isRated(d.game.result, rated)) this.ratingJobs.push({ kind: 'rate', hand: d.handNo, seats: d.ratedSeats, result: d.game.result });
    }
    const trickDone = d.game.tricks.length > before.tricks.length;
    d.botDueAt = now + (trickDone ? TRICK_PAUSE_MS : BOT_DELAY_MS);
  }

  // ---------- ratings ----------

  /** A player ID may hold only one seat at a time (two tabs on one device would rate against itself). */
  freeKey(key) {
    return key && !this.data.seats.some((s) => s?.pkey === key) ? key : null;
  }

  lookupRating(seat) {
    if (seat?.pkey) this.ratingJobs.push({ kind: 'lookup', keys: [seat.pkey] });
  }

  /** Rating work queued since the last call: { kind: 'lookup', keys } or { kind: 'rate', hand, seats, result }. */
  takeRatingJobs() {
    const jobs = this.ratingJobs;
    this.ratingJobs = [];
    return jobs;
  }

  /**
   * Ratings back from the store: { key: { rating, games, delta? } }. Seats holding those IDs show the
   * new numbers; for a rated hand (`hand` set), each seat's change is kept for the result card.
   */
  setRatings(byKey, hand, now) {
    const d = this.data;
    let changed = false;
    const deltas = [null, null, null, null];
    d.seats.forEach((s, i) => {
      const r = s?.pkey && byKey[s.pkey];
      if (!r) return;
      s.rating = publicRating(r);
      changed = true;
    });
    if (hand != null) {
      (d.ratedSeats || []).forEach((p, i) => {
        if (p && byKey[p]) deltas[i] = Math.round(byKey[p].delta);
      });
      d.lastRating = { hand, deltas };
      changed = true;
    }
    if (changed) this.broadcast(now);
  }

  // ---------- bots and timers ----------

  /** The next action a bot-controlled seat would take now, if any. */
  pendingBotAction(now) {
    const g = this.data.game;
    if (!g || g.phase === 'done') return null;
    for (let i = 0; i < 4; i++) {
      if (!this.isBotSeat(i, now)) continue;
      const a = botAction(playerView(g, i));
      if (!a) continue;
      // Out of turn, bots may only call a wash.
      if (a.type === 'wash' || g.turn === i) return a;
    }
    return null;
  }

  /**
   * Advance timers. Returns { changed, expired }.
   * At most one bot action per call; the adapter re-arms using nextAlarm().
   */
  tick(now) {
    const d = this.data;
    if (this.conns.size === 0 && now >= d.lastActivity + IDLE_EXPIRE_MS) return { changed: false, expired: true };
    if (d.botDueAt != null && now < d.botDueAt) return { changed: false, expired: false };
    const a = this.pendingBotAction(now);
    if (!a) {
      d.botDueAt = null;
      return { changed: false, expired: false };
    }
    this.apply(a, now);
    this.broadcast(now);
    return { changed: true, expired: false };
  }

  /** When tick() should next run, or null. */
  nextAlarm(now) {
    const d = this.data;
    const times = [];
    if (this.pendingBotAction(now)) times.push(d.botDueAt ?? now);
    for (const s of d.seats) {
      if (s && s.disconnectedAt != null && !this.isConnected(s.token)) {
        const t = s.disconnectedAt + ABANDON_MS;
        if (t > now) times.push(t);
      }
    }
    if (this.conns.size === 0) times.push(d.lastActivity + IDLE_EXPIRE_MS);
    return times.length ? Math.max(now, Math.min(...times)) : null;
  }

  // ---------- output ----------

  roster(now) {
    return this.data.seats.map((s, i) => ({
      name: s ? s.name : null,
      human: !!s,
      connected: s ? this.isConnected(s.token) : false,
      bot: this.isBotSeat(i, now),
      rating: s?.rating ?? null, // { rating, games } once known; never the player ID
    }));
  }

  /** Message for one connection: only that seat's view of the game. */
  stateFor(token, now) {
    const d = this.data;
    const you = this.seatOf(token);
    const spectators = [...this.conns.values()].filter((c) => c.token && this.seatOf(c.token) === null).length;
    return {
      t: 'state',
      seq: d.seq,
      code: d.code,
      you,
      roster: this.roster(now),
      spectators,
      config: d.config,
      handNo: d.handNo,
      tally: d.match.tally,
      match: { length: d.match.length, hands: d.match.hands, over: matchOver(d.match), winners: matchWinners(d.match) },
      ratingChange: d.lastRating && d.lastRating.hand === d.handNo ? d.lastRating.deltas : null,
      view: d.game ? playerView(d.game, you) : null,
    };
  }

  broadcast(now) {
    this.data.seq += 1;
    for (const c of this.conns.values()) {
      if (c.token) c.send(this.stateFor(c.token, now));
    }
  }
}
