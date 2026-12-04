// Player ratings storage. One store for the whole service, so a rating changes in one place even when
// the same person plays in two rooms. On Cloudflare it lives in a single RatingsDO (server/worker.js);
// the local server uses an in-memory map.
//
// Players are anonymous: each device makes a random 128-bit player ID and keeps it. The ID is a
// secret (whoever holds it owns the rating), so it never leaves the server and is stored only as a
// SHA-256 hash. Nothing else is kept: no names, no rooms, no history, only { rating, games }.

import { START_RATING, applyRatings } from '../engine/rating.js';

export const PLAYER_ID_RE = /^[0-9a-f]{32}$/;

async function keyFor(pid) {
  const bytes = new TextEncoder().encode(`fb-player:${pid}`);
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return `p:${[...hash.slice(0, 16)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

const fresh = () => ({ rating: START_RATING, games: 0 });

/** Public form of a record: what rooms show next to a name. */
export const publicRating = (r) => ({ rating: Math.round(r.rating), games: r.games });

export class RatingStore {
  /** @param storage  { get(keys[]) → Promise<Map>, put(object) → Promise } (the Durable Object storage API) */
  constructor(storage) {
    this.storage = storage;
  }

  /** Records for these player IDs (fresh ones for IDs never seen). Returns { pid: {rating, games} }. */
  async lookup(pids) {
    const ids = [...new Set(pids.filter((p) => PLAYER_ID_RE.test(p)))];
    const keys = await Promise.all(ids.map(keyFor));
    const got = keys.length ? await this.storage.get(keys) : new Map();
    return Object.fromEntries(ids.map((p, i) => [p, got.get(keys[i]) ?? fresh()]));
  }

  /**
   * Rate one finished hand.
   *   seats:  four player IDs, or null for a seat with no rated player (bot, or an old client)
   *   result: the hand's result (rules.scoreHand)
   * Returns { pid: { rating, games, delta } } for each rated seat.
   */
  async rate(seats, result) {
    const clean = seats.map((p) => (typeof p === 'string' && PLAYER_ID_RE.test(p) ? p : null));
    const before = await this.lookup(clean.filter(Boolean));
    const after = applyRatings(clean.map((p) => (p ? before[p] : null)), result);
    const writes = {};
    const out = {};
    for (let i = 0; i < 4; i++) {
      const p = clean[i];
      if (!p) continue;
      writes[await keyFor(p)] = after[i];
      out[p] = { ...after[i], delta: after[i].rating - before[p].rating };
    }
    await this.storage.put(writes);
    return out;
  }
}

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
      if (job.kind === 'rate') room.setRatings(await store.rate(job.seats, job.result), job.hand, now);
      else room.setRatings(await store.lookup(job.pids), null, now);
    } catch (e) {
      console.warn('ratings:', e?.message || e);
    }
  }
}
