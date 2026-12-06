// Player ratings storage. One store for the whole service, so a rating changes in one place even when
// the same person plays in two rooms. On Cloudflare it lives in a single RatingsDO (server/worker.js);
// the local server uses an in-memory map.
//
// Players are anonymous: each device makes a random 128-bit player ID and keeps it. The ID is a
// secret (whoever holds it owns the rating), so the room hashes it the moment it arrives
// (playerKey) and only the hash is kept anywhere: in the room's seats, in rating jobs and here.
// Nothing else is stored: no names, no rooms, no history, only { rating, games } per key.

import { START_RATING, applyRatings, explainHand, PROVISIONAL_GAMES } from '../engine/rating.js';
import { cleanName, isBlockedName, tidyName } from '../engine/names.js';
import { sha256 } from './sha256.js';

export const PLAYER_ID_RE = /^[0-9a-f]{32}$/;
export const PLAYER_KEY_RE = /^p:[0-9a-f]{32}$/;

const hex = (bytes) => [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('');

/** The stored key for a player ID: "p:" + the first 16 bytes of SHA-256("fb-player:" + id). Null if the ID is malformed. */
export function playerKey(pid) {
  if (typeof pid !== 'string' || !PLAYER_ID_RE.test(pid)) return null;
  return `p:${hex(sha256(new TextEncoder().encode(`fb-player:${pid}`)).slice(0, 16))}`;
}

const fresh = () => ({ rating: START_RATING, games: 0 });
const cleanKey = (k) => (typeof k === 'string' && PLAYER_KEY_RE.test(k) ? k : null);

/** Public form of a record: what rooms show next to a name. */
export const publicRating = (r) => ({ rating: Math.round(r.rating), games: r.games });

export class RatingStore {
  /** @param storage  { get(keys[]) → Promise<Map>, put(object) → Promise } (the Durable Object storage API) */
  constructor(storage) {
    this.storage = storage;
  }

  /** Records for these player keys (fresh ones for keys never seen). Returns { key: {rating, games} }. */
  async lookup(keys) {
    const ks = [...new Set(keys.map(cleanKey).filter(Boolean))];
    const got = ks.length ? await this.storage.get(ks) : new Map();
    return Object.fromEntries(ks.map((k) => [k, got.get(k) ?? fresh()]));
  }

  /**
   * Rate one finished hand.
   *   seats:  four player keys, or null for a seat with no rated player (bot, or an old client)
   *   result: the hand's result (rules.scoreHand)
   * Returns { key: { rating, games, delta } } for each rated seat.
   */
  async rate(seats, result) {
    return (await this.rateHand(seats, result)).byKey;
  }

  /**
   * rate(), plus why the numbers moved: { byKey, why }. `why` is numbers only (no keys or names):
   * { declMean, defMean, chance, margin, k } from engine/rating.js explainHand, rounded for display.
   */
  async rateHand(seats, result) {
    const clean = seats.map(cleanKey);
    const before = await this.lookup(clean.filter(Boolean));
    const players = clean.map((k) => (k ? before[k] : null));
    const after = applyRatings(players, result);
    const x = explainHand(players, result);
    const why = { declMean: Math.round(x.declMean), defMean: Math.round(x.defMean), chance: Math.round(x.chance * 100) / 100, margin: x.margin, k: x.k };
    const writes = {};
    const out = {};
    clean.forEach((k, i) => {
      if (!k) return;
      writes[k] = after[i];
      out[k] = { ...after[i], delta: after[i].rating - before[k].rating };
    });
    await this.storage.put(writes);
    await this.refreshBoard(Object.fromEntries(Object.entries(out).map(([k, r]) => [k, r])));
    return { byKey: out, why };
  }

  // ---------- the leaderboard (opt-in) and its reports ----------
  //
  // A player may list themselves under a nickname. The board is kept as one small index ('board':
  // key -> { nick, rating, games }) so reading it never scans every player. Only established
  // ratings (PROVISIONAL_GAMES or more) are shown. Reports are kept here too, beside the nicknames
  // they're about: a capped queue, one report per client per nickname, and a nickname reported by
  // REPORTS_TO_HIDE different clients is hidden until someone reviews it.

  async boardIndex() {
    return (await this.storage.get(['board'])).get('board') || {};
  }

  /** Keep listed players' board entries in step with their ratings. */
  async refreshBoard(byKey) {
    const board = await this.boardIndex();
    let changed = false;
    for (const [k, r] of Object.entries(byKey)) {
      if (board[k]) {
        board[k] = { ...board[k], rating: r.rating, games: r.games };
        changed = true;
      }
    }
    if (changed) await this.storage.put({ board });
  }

  /** List (or unlist) a player under a nickname. Returns { ok, nick } or { ok: false, error }. */
  async setListing(key, { nick, listed }) {
    if (!cleanKey(key)) return { ok: false, error: 'Bad player' };
    const board = await this.boardIndex();
    if (!listed) {
      delete board[key];
      await this.storage.put({ board });
      return { ok: true, listed: false };
    }
    const n = tidyName(nick);
    if (!n || isBlockedName(n) || cleanName(n) !== n) return { ok: false, error: 'Please choose another nickname.' };
    const hidden = (await this.storage.get(['hiddenNicks'])).get('hiddenNicks') || [];
    if (hidden.includes(n.toLowerCase())) return { ok: false, error: 'That nickname is not available.' };
    if (Object.entries(board).some(([k, e]) => k !== key && e.nick.toLowerCase() === n.toLowerCase())) return { ok: false, error: 'That nickname is taken.' };
    const rec = (await this.lookup([key]))[key];
    board[key] = { nick: n, rating: rec.rating, games: rec.games };
    const entries = Object.entries(board);
    if (entries.length > BOARD_MAX) entries.sort((a, b) => b[1].rating - a[1].rating).splice(BOARD_MAX);
    await this.storage.put({ board: Object.fromEntries(entries.slice(0, BOARD_MAX)) });
    return { ok: true, listed: true, nick: n };
  }

  /**
   * For the player's own profile: whether they're listed (and as what), and their own rating and
   * game count. Only ever called with the key of the device asking; returns no key or ID.
   */
  async listing(key) {
    const e = (await this.boardIndex())[key];
    const rec = cleanKey(key) ? (await this.lookup([key]))[key] : null;
    const own = rec && rec.games > 0 ? { rating: Math.round(rec.rating), games: rec.games } : { rating: null, games: 0 };
    return e ? { listed: true, nick: e.nick, ...own } : { listed: false, ...own };
  }

  /** The top of the board: established ratings only, hidden nicknames left out. */
  async board(limit = BOARD_SHOW) {
    const hidden = new Set((await this.storage.get(['hiddenNicks'])).get('hiddenNicks') || []);
    return Object.values(await this.boardIndex())
      .filter((e) => e.games >= PROVISIONAL_GAMES && !hidden.has(e.nick.toLowerCase()))
      .sort((a, b) => b.rating - a.rating || b.games - a.games)
      .slice(0, limit)
      .map((e, i) => ({ rank: i + 1, nick: e.nick, rating: Math.round(e.rating), games: e.games }));
  }

  /** A report about a nickname on the board. `by` is a hashed client address (one report each). */
  async report({ nick, reason }, by, now) {
    const n = tidyName(nick).toLowerCase();
    if (!n || !Object.values(await this.boardIndex()).some((e) => e.nick.toLowerCase() === n)) return { ok: false, error: 'No such nickname on the board.' };
    const got = await this.storage.get(['reports', 'hiddenNicks']);
    const reports = got.get('reports') || [];
    const hidden = got.get('hiddenNicks') || [];
    if (reports.some((r) => r.nick === n && r.by === by)) return { ok: true, duplicate: true };
    const why = REPORT_REASONS.includes(reason) ? reason : 'other';
    reports.push({ nick: n, reason: why, by, at: now });
    const distinct = new Set(reports.filter((r) => r.nick === n).map((r) => r.by)).size;
    let hiddenNow = false;
    if (distinct >= REPORTS_TO_HIDE && !hidden.includes(n)) {
      hidden.push(n);
      hiddenNow = true;
    }
    await this.storage.put({ reports: reports.slice(-REPORTS_MAX), hiddenNicks: hidden });
    return { ok: true, hidden: hiddenNow };
  }

  /** For review: open reports grouped by nickname (no client hashes). */
  async reviewQueue() {
    const got = await this.storage.get(['reports', 'hiddenNicks']);
    const hidden = new Set(got.get('hiddenNicks') || []);
    const by = {};
    for (const r of got.get('reports') || []) {
      by[r.nick] ??= { nick: r.nick, count: 0, reasons: {}, first: r.at, last: r.at, hidden: hidden.has(r.nick) };
      const g = by[r.nick];
      g.count++;
      g.reasons[r.reason] = (g.reasons[r.reason] || 0) + 1;
      g.last = Math.max(g.last, r.at);
    }
    return Object.values(by).sort((a, b) => b.count - a.count || b.last - a.last);
  }

  /** Review decision: 'hide' keeps the nickname off the board, 'restore' clears its reports and shows it. */
  async resolve(nick, action) {
    const n = tidyName(nick).toLowerCase();
    const got = await this.storage.get(['reports', 'hiddenNicks']);
    let hidden = got.get('hiddenNicks') || [];
    let reports = got.get('reports') || [];
    if (action === 'hide' && !hidden.includes(n)) hidden.push(n);
    if (action === 'restore') hidden = hidden.filter((x) => x !== n);
    reports = reports.filter((r) => r.nick !== n);
    await this.storage.put({ reports, hiddenNicks: hidden });
    return { ok: true };
  }
}

export const BOARD_MAX = 500;
export const BOARD_SHOW = 20;
export const REPORTS_MAX = 500;
export const REPORTS_TO_HIDE = 3;
export const REPORT_REASONS = ['offensive', 'impersonation', 'spam', 'other'];

/** A Map wearing the Durable Object storage API, for the local server and tests. */
export function memoryStorage() {
  const m = new Map();
  return {
    async get(keys) {
      return new Map(keys.filter((k) => m.has(k)).map((k) => [k, structuredClone(m.get(k))]));
    },
    async put(obj) {
      for (const [k, v] of Object.entries(obj)) m.set(k, structuredClone(v));
    },
    size: () => m.size,
    keys: () => [...m.keys()],
  };
}

/**
 * Run a room's queued rating work against a store and feed the answers back. Adapters call this
 * after every room.message / room.tick. A failure is logged and dropped: ratings never block play.
 */
export async function runRatingJobs(room, store, now) {
  for (const job of room.takeRatingJobs()) {
    try {
      if (job.kind === 'rate') {
        const { byKey, why } = await store.rateHand(job.seats, job.result);
        room.setRatings(byKey, job.hand, now, why);
      }
      else room.setRatings(await store.lookup(job.keys), null, now);
    } catch (e) {
      console.warn('ratings:', e?.message || e);
    }
  }
}
