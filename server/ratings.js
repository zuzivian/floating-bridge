// Player ratings storage. One store for the whole service, so a rating changes in one place even when
// the same person plays in two rooms. On Cloudflare it lives in a single RatingsDO (server/worker.js);
// the local server uses an in-memory map.
//
// Players are anonymous: each device makes a random 128-bit player ID and keeps it. The ID is a
// secret (whoever holds it owns the rating), so the room hashes it the moment it arrives
// (playerKey) and only the hash is kept anywhere: in the room's seats, in rating jobs and here.
// Nothing else is stored: no names, no rooms, no history, only { rating, games } per key.

import { START_RATING, explainHand, PROVISIONAL_GAMES, WEEKLY_MIN_HANDS } from '../engine/rating.js';
import { cleanName, isBlockedName, tidyName } from '../engine/names.js';
import { sha256 } from './sha256.js';
import { reporterKeys, rotateSalts } from './limiter.js';

export const PLAYER_ID_RE = /^[0-9a-f]{32}$/;
export const PLAYER_KEY_RE = /^p:[0-9a-f]{32}$/;

const hex = (bytes) => [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('');

/** The stored key for a player ID: "p:" + the first 16 bytes of SHA-256("fb-player:" + id). Null if the ID is malformed. */
export function playerKey(pid) {
  if (typeof pid !== 'string' || !PLAYER_ID_RE.test(pid)) return null;
  return `p:${hex(sha256(new TextEncoder().encode(`fb-player:${pid}`)).slice(0, 16))}`;
}

const fresh = () => ({ rating: START_RATING, games: 0 });

// The weekly board: UTC weeks from Monday 00:00. Day 0 (1 Jan 1970) was a Thursday.
const DAY_MS = 86_400_000;
export { WEEKLY_MIN_HANDS }; // lives in engine/rating.js so the pages share it
export const weekOf = (now) => Math.floor((Math.floor(now / DAY_MS) + 3) / 7);
export const weekStart = (week) => (week * 7 - 3) * DAY_MS;
/** Keep only this week and last week. */
function pruneWeeks(weekly, week) {
  return Object.fromEntries(Object.entries(weekly).filter(([w]) => Number(w) === week || Number(w) === week - 1));
}

// Farming guard (see rateHand): how much rating may move one way between two people in a day.
export const PAIR_WINDOW_MS = 24 * 60 * 60 * 1000;
export const PAIR_FLOW_MAX = 150;
export const PAIRS_MAX = 5000; // pairs remembered at once; the oldest go first

/** A pair's stored id: a hash of the two (already hashed) player keys, in sorted order. */
export function pairId(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  return `q:${hex(sha256(new TextEncoder().encode(`fb-pair:${x}|${y}`)).slice(0, 16))}`;
}

/** Drop pairs whose day is over: nothing is kept longer than PAIR_WINDOW_MS. */
function prunePairs(pairs, now) {
  return Object.fromEntries(Object.entries(pairs).filter(([, p]) => p && Number.isFinite(p.start) && now - p.start < PAIR_WINDOW_MS));
}

function capPairs(pairs) {
  const e = Object.entries(pairs);
  return e.length <= PAIRS_MAX ? pairs : Object.fromEntries(e.sort((a, b) => b[1].start - a[1].start).slice(0, PAIRS_MAX));
}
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
   * { declMean, defMean, chance, margin, k, held } from engine/rating.js explainHand, rounded for display.
   *
   * Farming guard: for each pair of people on opposite sides, the store keeps how much rating has moved
   * between them in the last PAIR_WINDOW_MS (under a hash of the two keys). Once PAIR_FLOW_MAX has gone
   * one way, a hand that would move more the same way is held for both of them: no change, no game
   * counted (`held`). Everyone else at the table is rated as usual (DECISIONS.md).
   */
  async rateHand(seats, result, now = Date.now()) {
    const clean = seats.map(cleanKey);
    const before = await this.lookup(clean.filter(Boolean));
    const players = clean.map((k) => (k ? before[k] : null));
    const x = explainHand(players, result);
    const pairs = prunePairs((await this.storage.get(['pairs'])).get('pairs') || {}, now);
    const held = [false, false, false, false];
    const opposed = [];
    for (const p of result.declarerSide) {
      for (const q of result.defenders) {
        if (!clean[p] || !clean[q] || clean[p] === clean[q]) continue;
        const [a, b] = clean[p] < clean[q] ? [p, q] : [q, p];
        const id = pairId(clean[a], clean[b]);
        const toA = x.deltas[a]; // what a gains this hand (b, opposite, loses)
        const flow = pairs[id]?.flow ?? 0;
        if (Math.sign(flow) === Math.sign(toA) && toA !== 0 && Math.abs(flow) >= PAIR_FLOW_MAX) held[p] = held[q] = true;
        opposed.push({ a, b, id, toA });
      }
    }
    for (const { a, b, id, toA } of opposed) {
      if (held[a] || held[b]) continue;
      pairs[id] = { start: pairs[id]?.start ?? now, flow: (pairs[id]?.flow ?? 0) + toA };
    }
    const why = { declMean: Math.round(x.declMean), defMean: Math.round(x.defMean), chance: Math.round(x.chance * 100) / 100, margin: x.margin, k: x.k, held };
    const writes = { pairs: capPairs(pairs) };
    const out = {};
    clean.forEach((k, i) => {
      if (!k) return;
      const r = held[i] ? before[k] : { rating: before[k].rating + x.deltas[i], games: before[k].games + 1 };
      writes[k] = r;
      out[k] = { ...r, delta: r.rating - before[k].rating };
    });
    const weekly = await this.addWeekly(out, held, clean, now);
    if (weekly) writes.weekly = weekly;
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

  // ---------- this week's board (opt-in, like the all-time board) ----------
  //
  // Stored as 'weekly': { [week]: { [playerKey]: { gain, hands } } } for listed players only, this UTC
  // week (from Monday) and last week; anything older is dropped on each write. Held hands (the farming
  // guard) don't count. Leaving the board deletes the player's entries.

  /** The new 'weekly' object after a rated hand, or null when no listed player was rated. */
  async addWeekly(out, held, clean, now) {
    const board = await this.boardIndex();
    const counted = clean.map((k, i) => (k && board[k] && !held[i] && out[k] ? k : null)).filter(Boolean);
    if (!counted.length) return null;
    const week = weekOf(now);
    const weekly = pruneWeeks((await this.storage.get(['weekly'])).get('weekly') || {}, week);
    const cur = (weekly[week] ??= {});
    for (const k of counted) {
      const e = (cur[k] ??= { gain: 0, hands: 0 });
      e.gain += out[k].delta;
      e.hands += 1;
    }
    return weekly;
  }

  /**
   * This week's board: listed, established players with at least WEEKLY_MIN_HANDS rated hands this
   * week, by rating gained; plus last week's top three. Nicknames and numbers only.
   */
  async weeklyBoard(now, limit = BOARD_SHOW) {
    const week = weekOf(now);
    const [board, hiddenList, weeklyRaw] = await Promise.all([this.boardIndex(), this.storage.get(['hiddenNicks']).then((m) => m.get('hiddenNicks') || []), this.storage.get(['weekly']).then((m) => m.get('weekly') || {})]);
    const hidden = new Set(hiddenList);
    const rows = (w) =>
      Object.entries(weeklyRaw[w] || {})
        .map(([k, e]) => ({ e, b: board[k] }))
        .filter(({ e, b }) => b && b.games >= PROVISIONAL_GAMES && e.hands >= WEEKLY_MIN_HANDS && !hidden.has(b.nick.toLowerCase()))
        .sort((x, y) => y.e.gain - x.e.gain || y.e.hands - x.e.hands)
        .map(({ e, b }, i) => ({ rank: i + 1, nick: b.nick, gain: Math.round(e.gain), hands: e.hands }));
    return { since: weekStart(week), board: rows(week).slice(0, limit), lastWeek: rows(week - 1).slice(0, 3) };
  }

  /** List (or unlist) a player under a nickname. Returns { ok, nick } or { ok: false, error }. */
  async setListing(key, { nick, listed }) {
    if (!cleanKey(key)) return { ok: false, error: 'Bad player' };
    const board = await this.boardIndex();
    if (!listed) {
      delete board[key];
      // Their weekly numbers go too: only listed players are counted at all.
      const weekly = (await this.storage.get(['weekly'])).get('weekly') || {};
      for (const w of Object.values(weekly)) delete w[key];
      await this.storage.put({ board, weekly });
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

  /**
   * A report from a client address: keyed at once under this store's secret salts (reporterKeys,
   * rotated each UTC day; today's and yesterday's kept in storage as 'reporterSalts'), then filed. The
   * address itself is never stored.
   */
  async reportFrom(body, ip, now) {
    const had = (await this.storage.get(['reporterSalts'])).get('reporterSalts') || {};
    const salts = rotateSalts(had, now);
    if (JSON.stringify(salts) !== JSON.stringify(had)) await this.storage.put({ reporterSalts: salts });
    return this.report(body, reporterKeys(ip, salts), now);
  }

  /**
   * File a report. `by` is the reporter's keys (a list; a single string is taken as a list of one).
   * One report per reporter per nickname; a nickname reported by REPORTS_TO_HIDE different reporters
   * within REPORT_WINDOW_MS is hidden until reviewed. The window matches how long a reporter's keys
   * can be recognised (two days of salts), so one person can't count as several across days.
   */
  async report({ nick, reason }, by, now) {
    const keys = (Array.isArray(by) ? by : [by]).filter((k) => typeof k === 'string' && k);
    const n = tidyName(nick).toLowerCase();
    if (!n || !Object.values(await this.boardIndex()).some((e) => e.nick.toLowerCase() === n)) return { ok: false, error: 'No such nickname on the board.' };
    const { reports, hidden } = await this.loadReports();
    const same = (r) => r.by.some((k) => keys.includes(k));
    if (reports.some((r) => r.nick === n && same(r))) return { ok: true, duplicate: true };
    const why = REPORT_REASONS.includes(reason) ? reason : 'other';
    reports.push({ nick: n, reason: why, by: keys, at: now });
    // Distinct reporters of this nickname in the window: each report counts unless it shares a key
    // with one already counted. A report with no keys (migrated, see loadReports) counts on its own.
    const counted = [];
    for (const r of reports.filter((x) => x.nick === n && now - x.at < REPORT_WINDOW_MS)) {
      if (!r.by.length || !counted.some((c) => c.some((k) => r.by.includes(k)))) counted.push(r.by);
    }
    let hiddenNow = false;
    if (counted.length >= REPORTS_TO_HIDE && !hidden.includes(n)) {
      hidden.push(n);
      hiddenNow = true;
    }
    await this.storage.put({ reports: reports.slice(-REPORTS_MAX), hiddenNicks: hidden });
    return { ok: true, hidden: hiddenNow };
  }

  /**
   * The report queue. Reports filed before reporter keys were salted kept a plain SHA-256 of the
   * address (reversible across IPv4): those are dropped from storage the first time this runs, keeping
   * the report itself (nickname, reason, time) with no reporter.
   */
  async loadReports() {
    const got = await this.storage.get(['reports', 'hiddenNicks']);
    const stored = got.get('reports') || [];
    let migrated = false;
    const reports = stored.map((r) => {
      if (Array.isArray(r.by)) return r;
      migrated = true;
      const { by, ...rest } = r;
      return { ...rest, by: [] };
    });
    if (migrated) await this.storage.put({ reports });
    return { reports, hidden: got.get('hiddenNicks') || [] };
  }

  async reviewQueue() {
    const { reports, hidden: h } = await this.loadReports();
    const hidden = new Set(h);
    const by = {};
    for (const r of reports) {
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
    let { reports, hidden } = await this.loadReports();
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
export const REPORT_WINDOW_MS = 48 * 60 * 60 * 1000; // distinct reporters are counted over this long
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
        const { byKey, why } = await store.rateHand(job.seats, job.result, now);
        room.setRatings(byKey, job.hand, now, why);
      }
      else room.setRatings(await store.lookup(job.keys), null, now);
    } catch (e) {
      console.warn('ratings:', e?.message || e);
    }
  }
}
