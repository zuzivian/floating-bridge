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
import { cleanSubscription } from './webpush.js';
import { sameNet } from './limiter.js';
import { isReaction, REACTION_GAP_MS } from '../engine/reactions.js';

export const BOT_DELAY_MS = 800;
export const TRICK_PAUSE_MS = 1500;
// Table timings live in engine/table.js (the page quotes them too); re-exported for the server's callers.
export { ABANDON_MS, TURN_SECS_DEFAULT, TURN_SECS_CHOICES, TIMEOUTS_TO_AWAY, AUTO_DEAL_MS } from '../engine/table.js';
import { ABANDON_MS, TURN_SECS_DEFAULT, TURN_SECS_CHOICES, TIMEOUTS_TO_AWAY, AUTO_DEAL_MS } from '../engine/table.js';
// The most recent owners of given-away seats remembered, to tell them on their return.
const LOST_SEATS_MAX = 8;
// A player who turned on notifications gets longer before a bot takes over: they're being told it's their turn.
export const ABANDON_PUSH_MS = 5 * 60_000;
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
  if (TURN_SECS_CHOICES.includes(cfg.turnSecs)) out.turnSecs = cfg.turnSecs;
  return out;
}

/** The rating explanation as stored and sent: finite numbers only, whatever the store returned. */
function cleanWhy(w) {
  const num = (x) => (Number.isFinite(x) ? x : null);
  if (!w || typeof w !== 'object') return null;
  const out = { declMean: num(w.declMean), defMean: num(w.defMean), chance: num(w.chance), margin: num(w.margin), k: Array.isArray(w.k) && w.k.length === 4 ? w.k.map(num) : null };
  if (Object.values(out).some((v) => v === null)) return null;
  // Seats whose change was held by the farming guard (server/ratings.js): booleans only.
  out.held = Array.isArray(w.held) && w.held.length === 4 ? w.held.map((h) => h === true) : [false, false, false, false];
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
    /** Notifications for the adapter to send (see takePushJobs). Not saved: a lost one is only a missed nudge. */
    this.pushJobs = [];
    /** When each seat last reacted (not saved: a restart only forgets a 3-second gap). */
    this.reactedAt = new Map();
  }

  static create(code, now, config = {}, { listed = false, quick = false } = {}) {
    return new Room({
      code,
      listed: listed || quick, // shown in the public lobby
      quick, // a "find a game" table: deals by itself (AUTO_DEAL_MS)
      autoDealAt: null,
      createdAt: now,
      lastActivity: now,
      seats: [null, null, null, null], // { token, name, disconnectedAt, pkey, rating, push, pushedTurn }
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
    this.maybeRematch(now);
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
    if (s.idleAway) return true; // timed out twice in a row: the bot plays until they act
    if (this.isConnected(s.token)) return false;
    return s.disconnectedAt != null && now - s.disconnectedAt >= this.abandonMs(s);
  }

  /**
   * A seat anyone may sit in: empty, or held by someone a bot has been playing for (gone for
   * abandonMs) while no hand is in progress. Mid-hand the bot plays on and the owner can still reclaim it.
   */
  isOpenSeat(i, now) {
    const d = this.data;
    if (!d.seats[i]) return true;
    if (d.game && d.game.phase !== 'done') return false;
    // Missed two moves but still here (a short look at another app, with a 20 s clock): the bot plays,
    // and the seat stays theirs.
    if (d.seats[i].idleAway && this.isConnected(d.seats[i].token)) return false;
    return this.isBotSeat(i, now);
  }

  /** The seat this player stood up from during the hand now being played, or null. */
  leftThisHand(token) {
    const d = this.data;
    if (!d.game || d.game.phase === 'done' || d.leftHand?.hand !== d.handNo) return null;
    return d.leftHand.seats[token] ?? null;
  }

  /** The owner of an abandoned seat loses it; their next visit says so (as a spectator). */
  releaseSeat(i) {
    const d = this.data;
    const old = d.seats[i];
    d.seats[i] = null;
    if (!old?.token) return;
    d.lostSeats = [...(d.lostSeats || []).filter((t) => t !== old.token), old.token].slice(-LOST_SEATS_MAX);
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
    // Heartbeat: a page coming back from the background checks its socket is really alive.
    if (msg.t === 'ping') return reply({ t: 'pong' });
    if (!c.token) return reply({ t: 'error', message: 'Say hello first' });

    const seat = this.seatOf(c.token);
    const d = this.data;
    // Any word from a seat's player (bar a visibility report) means they're at the screen again.
    if (seat !== null && msg.t !== 'visible' && msg.t !== 'react') this.backAtTable(seat);
    switch (msg.t) {
      case 'back':
        if (seat === null) return reply({ t: 'error', message: 'You are not seated' });
        break;
      case 'rematch': {
        // At the end of a match: "same table again?" Kept by token, so someone else sitting down in
        // a seat never inherits its vote. msg.yes === false takes your vote back.
        if (seat === null) return reply({ t: 'error', message: 'Sit down to vote for a rematch' });
        if (!this.matchFinished()) return reply({ t: 'error', message: 'The match is not over' });
        const votes = new Set(d.rematch || []);
        if (msg.yes === false) votes.delete(c.token);
        else votes.add(c.token);
        d.rematch = [...votes];
        break;
      }
      case 'sit': {
        const i = msg.seat;
        if (!Number.isInteger(i) || i < 0 || i > 3) return reply({ t: 'error', message: 'Bad seat' });
        if (seat !== null) return reply({ t: 'error', message: 'You are already seated' });
        if (d.seats[i] && !this.isOpenSeat(i, now)) return reply({ t: 'error', message: 'Seat taken' });
        // You've seen the cards of the seat you left: mid-hand, only that one is yours to take again.
        const left = this.leftThisHand(c.token);
        if (left !== null && left !== i) return reply({ t: 'error', message: 'Until this hand ends, you can only sit back in the seat you left' });
        const takeover = !!d.seats[i];
        if (takeover) this.releaseSeat(i);
        d.seats[i] = { token: c.token, name: cleanName(msg.name ?? c.name), disconnectedAt: null, pkey: this.freeKey(c.pkey), rating: null, net: c.net ?? null };
        // The hand on the table (if any) was dealt before they sat: see stateFor and ratingChangesNow.
        if (d.game) d.seats[i].since = d.handNo;
        this.lookupRating(d.seats[i]);
        break;
      }
      case 'stand':
        if (seat === null) return reply({ t: 'error', message: 'You are not seated' });
        if (d.game && d.game.phase !== 'done') {
          if (d.leftHand?.hand !== d.handNo) d.leftHand = { hand: d.handNo, seats: {} };
          d.leftHand.seats[c.token] = seat;
        }
        d.seats[seat] = null;
        break;
      case 'push': {
        // Turn on (a subscription) or off (null) "your turn" notifications for your seat.
        if (seat === null) return reply({ t: 'error', message: 'Sit down to get notifications' });
        const sub = msg.sub === null ? null : cleanSubscription(msg.sub);
        if (msg.sub !== null && !sub) return reply({ t: 'error', message: 'Bad push subscription' });
        d.seats[seat].push = sub;
        break;
      }
      case 'react': {
        // A fixed reaction, by index: seated players only, and only between hands (mid-hand, even a
        // fixed "Nice!" could tell a partner something). Sent to everyone at once; never stored.
        if (seat === null) return reply({ t: 'error', message: 'Sit down to react' });
        if (!isReaction(msg.i)) return reply({ t: 'error', message: 'Bad reaction' });
        if (d.game && d.game.phase !== 'done') return reply({ t: 'error', message: 'Reactions are for between hands' });
        const last = this.reactedAt.get(seat);
        if (last != null && now - last < REACTION_GAP_MS) return reply({ t: 'error', message: 'One reaction at a time' });
        this.reactedAt.set(seat, now);
        for (const other of this.conns.values()) if (other.token) other.send({ t: 'react', seat, i: msg.i });
        return; // nothing to save or re-send: reactions aren't part of the room's state
      }
      case 'visible':
        // The page reports when it's hidden (app in the background, screen locked, another tab).
        c.hidden = msg.visible === false;
        this.queueTurnPush(now);
        return; // nothing anyone else needs to see
      case 'name':
        c.name = cleanName(msg.name);
        if (seat !== null) d.seats[seat].name = c.name;
        break;
      case 'start': {
        if (seat === null) return reply({ t: 'error', message: 'Sit down to start a hand' });
        if (d.game && d.game.phase !== 'done') return reply({ t: 'error', message: 'A hand is in progress' });
        this.startHand(msg.config, now);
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
    this.maybeRematch(now);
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
    // Someone whose seat was given away while they were gone: told once, then they watch (or sit elsewhere).
    const lost = seat === null && (this.data.lostSeats || []).includes(token);
    if (lost) this.data.lostSeats = this.data.lostSeats.filter((t) => t !== token);
    if (seat !== null) {
      const s = this.data.seats[seat];
      s.disconnectedAt = null; // reclaim
      // A fresh turn clock: time spent reconnecting isn't counted against them (the disconnect path had it).
      if (this.data.clock?.seat === seat) this.data.clock = null;
      if (c.net) s.net = c.net; // the network they're on now
      if (!s.pkey && c.pkey) {
        s.pkey = this.freeKey(c.pkey);
        this.lookupRating(s);
      }
    }
    this.data.lastActivity = now;
    c.send({ t: 'welcome', token, code: this.data.code, seat, ...(lost ? { lostSeat: true } : {}) });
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
    // The next player can't act while the finished trick is still showing: their clock starts after it.
    d.readyAt = trickDone ? now + TRICK_PAUSE_MS : null;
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
  // ---------- notifications ----------

  abandonMs(seat) {
    return seat?.push ? ABANDON_PUSH_MS : ABANDON_MS;
  }

  /** Someone with this seat's token has the game open and in front of them. */
  isWatching(token) {
    for (const c of this.conns.values()) if (c.token === token && !c.hidden) return true;
    return false;
  }

  /**
   * If it's a person's turn, they turned notifications on, and they don't have the game in front of
   * them, queue one "your turn" notification. At most one per turn: a turn is identified by where
   * the hand has got to, so reconnecting or hiding the page again doesn't repeat it.
   */
  queueTurnPush(now) {
    const d = this.data;
    const g = d.game;
    if (!g || !['bidding', 'partner', 'play'].includes(g.phase)) return;
    const who = g.turn;
    const seat = d.seats[who];
    if (!seat?.push || this.isBotSeat(who, now) || this.isWatching(seat.token)) return;
    const turnId = `${d.handNo}:${g.phase}:${g.auction.length}:${g.tricks.length}:${g.trick.length}`;
    if (seat.pushedTurn === turnId) return;
    seat.pushedTurn = turnId;
    const what = g.phase === 'bidding' ? 'your bid' : g.phase === 'partner' ? 'call your partner card' : g.trick.length === 0 ? 'your lead' : 'your play';
    this.pushJobs.push({
      seat: who,
      sub: seat.push,
      topic: `fb-${d.code}`,
      message: { title: 'Your turn', body: `Floating Bridge, room ${d.code}: ${what}.`, room: d.code, tag: `fb-${d.code}` },
    });
  }

  /** Notifications queued since the last call: { seat, sub, topic, message }. */
  takePushJobs() {
    const jobs = this.pushJobs;
    this.pushJobs = [];
    return jobs;
  }

  /** The push service says this subscription is gone: forget it (unless the seat has a newer one). */
  dropPush(seatIndex, endpoint) {
    const s = this.data.seats[seatIndex];
    if (s?.push?.endpoint === endpoint) s.push = null;
  }

  takeRatingJobs() {
    const jobs = this.ratingJobs;
    this.ratingJobs = [];
    return jobs;
  }

  /**
   * Ratings back from the store: { key: { rating, games, delta? } }. Seats holding those IDs show the
   * new numbers; for a rated hand (`hand` set), each seat's change is kept for the result card.
   */
  setRatings(byKey, hand, now, why = null) {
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
      d.lastRating = { hand, deltas, why: cleanWhy(why) };
      changed = true;
    }
    if (changed) this.broadcast(now);
  }

  /** Deal the next hand (a player's "Deal", or a quick-match table dealing by itself). */
  startHand(config, now) {
    const d = this.data;
    d.config = { ...d.config, ...cleanConfig(config || {}) };
    // A finished match (or the first hand) starts a new one, at the length asked for.
    if (matchOver(d.match) || d.match.hands === 0) d.match = newMatch(cleanMatchLength(config?.matchLength ?? d.match.length));
    d.dealer = (d.dealer + 1) % 4;
    d.handNo += 1;
    d.game = newGame({ seed: newSeed(), dealer: d.dealer, config: d.config });
    // Who is rated for this hand is fixed when it is dealt, so standing up mid-hand doesn't dodge a loss.
    // Seats on the same network as another rated seat aren't rated (one person with two devices could
    // otherwise feed one rating from the other); the rest of the table still is (DECISIONS.md).
    const nets = d.seats.map((s) => (s?.pkey && Array.isArray(s.net) ? s.net : null));
    d.netHeld = nets.map((n, i) => !!n && nets.some((m, j) => j !== i && sameNet(n, m)));
    d.ratedSeats = d.seats.map((s, i) => (d.netHeld[i] ? null : s?.pkey ?? null));
    d.botDueAt = now + BOT_DELAY_MS;
    d.autoDealAt = null;
    d.clock = null;
    d.readyAt = null;
    d.botMoves = { hand: d.handNo, events: {} };
    d.rematch = [];
  }

  // ---------- the public lobby ----------

  /** What the lobby may show about this table: no names, tokens or IDs. */
  lobbySummary(now) {
    const d = this.data;
    const seated = d.seats.filter(Boolean);
    const rated = seated.map((s) => s.rating?.rating).filter(Number.isFinite);
    return {
      code: d.code,
      // Seats a newcomer could take now: empty ones, and (between hands) ones a bot has taken over for
      // someone long gone. A mid-hand abandoned seat opens when the hand ends, and the lobby hears then.
      seatsFree: d.seats.filter((s, i) => this.isOpenSeat(i, now)).length,
      humans: seated.filter((s) => this.isConnected(s.token)).length,
      avgRating: rated.length ? rated.reduce((a, b) => a + b, 0) / rated.length : null,
      playing: !!d.game && d.game.phase !== 'done',
      quick: !!d.quick,
    };
  }

  /**
   * Quick-match tables keep themselves moving: once someone is sitting there (and here) with no hand
   * on, the next hand deals itself after AUTO_DEAL_MS, bots taking any empty seats.
   */
  scheduleAutoDeal(now) {
    const d = this.data;
    const idle = !d.game || d.game.phase === 'done';
    const someoneHere = d.seats.some((s) => s && this.isConnected(s.token));
    if (!d.quick || !idle || !someoneHere) d.autoDealAt = null;
    else if (d.autoDealAt == null) d.autoDealAt = now + AUTO_DEAL_MS;
    // How long this quick table has been looking for players (the page shows the widening range).
    const looking = d.quick && idle && someoneHere && d.seats.some((s) => !s);
    if (!looking) d.waitingSince = null;
    else if (d.waitingSince == null) d.waitingSince = now;
  }

  // ---------- bots and timers ----------

  /** The next action a bot-controlled seat would take now, if any. */
  // ---------- rematch vote ----------

  /** A match has just ended and no new hand is on the table. */
  matchFinished() {
    const d = this.data;
    return !!d.game && d.game.phase === 'done' && matchOver(d.match);
  }

  /**
   * Who the vote is waiting on: people seated and here right now (not bots, not someone away), checked
   * at the moment it would start, so nobody who stood up or left since voting is dealt in. Returns
   * { voted, needed } as seat lists.
   */
  rematchTally() {
    const d = this.data;
    const votes = new Set(d.rematch || []);
    const needed = d.seats.map((s, i) => (s && !s.idleAway && this.isConnected(s.token) ? i : -1)).filter((i) => i >= 0);
    return { voted: needed.filter((i) => votes.has(d.seats[i].token)), needed };
  }

  /** Everyone still here said yes: deal the first hand of the next match (same length and rules). */
  maybeRematch(now) {
    if (!this.matchFinished() || !(this.data.rematch || []).length) return;
    const { voted, needed } = this.rematchTally();
    if (needed.length && voted.length === needed.length) this.startHand(null, now);
  }

  // ---------- the turn clock ----------

  /** This table's seconds per move: quick tables always the default; friend rooms may choose, or 0 for off. */
  turnSecs() {
    const d = this.data;
    if (d.quick) return TURN_SECS_DEFAULT;
    return TURN_SECS_CHOICES.includes(d.config.turnSecs) ? d.config.turnSecs : TURN_SECS_DEFAULT;
  }

  /**
   * Keep `clock` ({ seat, key, at }) on the person whose turn it is: a new deadline for each new move
   * to make, none for bots, away seats, or someone whose socket has dropped (the 90 s disconnect path
   * handles them, so the two never both act).
   */
  scheduleTurnClock(now) {
    const d = this.data;
    const g = d.game;
    const t = g && g.phase !== 'done' ? g.turn : null;
    const secs = this.turnSecs();
    if (t === null || t === undefined || !secs || !d.seats[t] || this.isBotSeat(t, now) || !this.isConnected(d.seats[t].token)) {
      d.clock = null;
      return;
    }
    const key = `${d.handNo}:${g.events.length}`;
    if (d.clock?.key !== key || d.clock.seat !== t) d.clock = { seat: t, key, at: Math.max(now, d.readyAt || 0) + secs * 1000 };
  }

  /** The clock, if it has run out on a person who is still here and still to act. */
  clockExpired(now) {
    const d = this.data;
    const c = d.clock;
    if (!c || now < c.at || !d.game || d.game.phase === 'done' || d.game.turn !== c.seat) return null;
    const s = d.seats[c.seat];
    if (!s || this.isBotSeat(c.seat, now) || !this.isConnected(s.token)) return null;
    return c;
  }

  /** Someone at a seat said something: they're back, so the bot stops playing for them. */
  backAtTable(seat) {
    const s = this.data.seats[seat];
    if (!s) return;
    s.timeouts = 0;
    s.idleAway = false;
  }

  /**
   * Remember a move the bot made on a person's behalf, so the table can label it ('timeout': the turn
   * clock ran out; 'bot': the seat was away). Kept per hand, by the index of the event the move adds
   * (events run through the whole hand, redeals included, so an index never means two moves).
   */
  markBotMove(a, reason) {
    const d = this.data;
    if (!d.botMoves || d.botMoves.hand !== d.handNo) d.botMoves = { hand: d.handNo, events: {} };
    d.botMoves.events[d.game.events.length] = reason;
  }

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
    this.scheduleAutoDeal(now);
    if (d.autoDealAt != null && now >= d.autoDealAt) {
      this.startHand(null, now);
      this.broadcast(now);
      return { changed: true, expired: false };
    }
    const timedOut = this.clockExpired(now);
    if (timedOut) {
      const seat = timedOut.seat;
      const a = botAction(playerView(d.game, seat));
      d.clock = null;
      if (a) {
        this.markBotMove(a, 'timeout');
        this.apply(a, now);
        const s = d.seats[seat];
        s.timeouts = (s.timeouts || 0) + 1;
        if (s.timeouts >= TIMEOUTS_TO_AWAY) s.idleAway = true;
        this.broadcast(now);
        return { changed: true, expired: false };
      }
    }
    if (d.botDueAt != null && now < d.botDueAt) return { changed: false, expired: false };
    const a = this.pendingBotAction(now);
    if (!a) {
      d.botDueAt = null;
      return { changed: false, expired: false };
    }
    if (d.seats[a.player]) this.markBotMove(a, 'bot'); // a person's seat, played by the bot while they're away
    this.apply(a, now);
    this.broadcast(now);
    return { changed: true, expired: false };
  }

  /** When tick() should next run, or null. */
  nextAlarm(now) {
    const d = this.data;
    const times = [];
    if (d.autoDealAt != null) times.push(d.autoDealAt);
    if (d.clock) times.push(d.clock.at);
    if (this.pendingBotAction(now)) times.push(d.botDueAt ?? now);
    for (const s of d.seats) {
      if (s && s.disconnectedAt != null && !this.isConnected(s.token)) {
        const t = s.disconnectedAt + this.abandonMs(s);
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
      idle: !!s?.idleAway, // timed out twice: the bot plays until they're back
      open: this.isOpenSeat(i, now), // anyone may sit here now (empty, or abandoned between hands)
      rating: s?.rating ?? null, // { rating, games } once known; never the player ID
      // A person who has dropped out: how long until a bot plays for them (counted down by the page).
      botInMs: s && s.disconnectedAt != null && !this.isConnected(s.token) ? Math.max(0, s.disconnectedAt + this.abandonMs(s) - now) : null,
    }));
  }

  /** Message for one connection: only that seat's view of the game. */
  stateFor(token, now) {
    const d = this.data;
    const you = this.seatOf(token);
    // Sat down after this hand was dealt: once it's over, its cards (a washed deal's included) were someone
    // else's, so see it as a spectator would. Mid-hand, sitting in an empty (bot-played) seat takes over
    // its cards as before; an abandoned seat can't be taken mid-hand (isOpenSeat).
    const newcomer = you !== null && d.seats[you].since === d.handNo;
    const spectatorView = newcomer && d.game?.phase === 'done';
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
      match: { length: d.match.length, hands: d.match.hands, over: matchOver(d.match), winners: matchWinners(d.match), history: d.match.history || [] },
      ratingChange: d.lastRating && d.lastRating.hand === d.handNo ? this.ratingChangesNow(d.lastRating.deltas) : null,
      // Why those numbers moved (numbers only; the page shows it only beside your own change).
      ratingWhy: d.lastRating && d.lastRating.hand === d.handNo ? d.lastRating.why ?? null : null,
      // Whether the finished hand on the table counts for your rating: false says "not rated" plainly.
      rated: this.handRatedFor(you),
      notRated: this.notRatedReason(you),
      table: {
        listed: !!d.listed,
        quick: !!d.quick,
        turnSecs: this.turnSecs(), // the time per move this server really gives (older servers don't say)
        autoDealInMs: d.autoDealAt == null ? null : Math.max(0, d.autoDealAt - now),
        lookingForMs: d.waitingSince == null ? null : Math.max(0, now - d.waitingSince),
      },
      // The end-of-match vote: seats that said yes, and seats it's waiting on (names come from the roster).
      rematch: this.matchFinished() ? { in: this.rematchTally().voted, of: this.rematchTally().needed } : null,
      // Everyone sees the turn clock, so nobody is surprised when it runs out.
      clock: d.clock && d.game && d.game.phase !== 'done' ? { seat: d.clock.seat, inMs: Math.max(0, d.clock.at - now), secs: this.turnSecs() } : null,
      // Moves the bot made for a person this hand, by event index: 'timeout' or 'bot' (seat away).
      botMoves: d.botMoves && d.botMoves.hand === d.handNo ? d.botMoves.events : null,
      pushOn: you !== null && !!d.seats[you]?.push, // whether your seat has notifications on (never the subscription itself)
      view: d.game ? playerView(d.game, spectatorView ? null : you) : null,
      // What a newcomer inherited: the seat's place in the running match (DECISIONS.md).
      joined: newcomer && d.match.hands > 0 && !matchOver(d.match) ? { score: d.match.tally[you], rank: 1 + d.match.tally.filter((t) => t > d.match.tally[you]).length, hands: d.match.hands, length: d.match.length } : null,
    };
  }

  /**
   * For a finished hand: true if it is rated for this seat's player, false if it isn't (too few people,
   * or they sat down after the deal); null when there's nothing to say (no finished, scored hand; watching).
   */
  handRatedFor(you) {
    return this.notRatedReason(you) === null ? (you === null || this.data.game?.phase !== 'done' || !this.data.game.result ? null : true) : false;
  }

  /**
   * Why a finished hand isn't rated for this seat: 'network' (another rated seat was on the same
   * network), 'late' (sat down after the deal), 'people' (fewer than two people rated), or null.
   */
  notRatedReason(you) {
    const d = this.data;
    if (you === null || d.game?.phase !== 'done' || !d.game.result) return null;
    const mine = d.ratedSeats?.[you];
    if (d.seats[you].since === d.handNo) return 'late';
    if (d.netHeld?.[you]) return 'network';
    const counted = !!mine && mine === d.seats[you].pkey && isRated(d.game.result, (d.ratedSeats || []).filter(Boolean));
    return counted ? null : 'people';
  }

  /** Last hand's rating changes, blanked for seats someone else has taken since (it wasn't their hand). */
  ratingChangesNow(deltas) {
    const d = this.data;
    return deltas.map((x, i) => {
      const s = d.seats[i];
      return s?.since === d.handNo && s.pkey !== d.ratedSeats?.[i] ? null : x;
    });
  }

  broadcast(now) {
    this.scheduleAutoDeal(now);
    this.scheduleTurnClock(now);
    this.queueTurnPush(now);
    this.data.seq += 1;
    for (const c of this.conns.values()) {
      if (c.token) c.send(this.stateFor(c.token, now));
    }
  }
}
