// Player ratings storage. One store for the whole service, so a rating changes in one place even when
// the same person plays in two rooms. On Cloudflare it lives in a single RatingsDO (server/worker.js);
// the local server uses an in-memory map.
//
// Players are anonymous: each device makes a random 128-bit player ID and keeps it. The ID is a
// secret (whoever holds it owns the rating), so the room hashes it the moment it arrives
// (playerKey) and only the hash is kept anywhere: in the room's seats, in rating jobs and here.
// Nothing else is stored: no names, no rooms, no history, only { rating, games } per key.

import { START_RATING, applyRatings } from '../engine/rating.js';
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
    const clean = seats.map(cleanKey);
    const before = await this.lookup(clean.filter(Boolean));
    const after = applyRatings(clean.map((k) => (k ? before[k] : null)), result);
    const writes = {};
    const out = {};
    clean.forEach((k, i) => {
      if (!k) return;
      writes[k] = after[i];
      out[k] = { ...after[i], delta: after[i].rating - before[k].rating };
    });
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
      else room.setRatings(await store.lookup(job.keys), null, now);
    } catch (e) {
      console.warn('ratings:', e?.message || e);
    }
  }
}
