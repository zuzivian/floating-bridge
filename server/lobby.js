// The public lobby: open tables anyone can join, and "find a game". One store for the service
// (a single LobbyDO on Cloudflare, a Map locally). It holds only what a stranger may see about an
// open table: its code, free seats, how many people, their average rating, and whether a hand is
// on. No names, no tokens, no player IDs.

export const STALE_MS = 10 * 60 * 1000; // a table that hasn't reported in this long is dropped from the list
export const MAX_TABLES = 200;
export const LIST_LIMIT = 20;

const CODE_RE = /^[A-Z0-9]{5}$/;

/** A room's report, checked and trimmed (rooms are trusted, but the shape is still enforced). */
export function cleanSummary(s) {
  if (!s || !CODE_RE.test(s.code)) return null;
  const n = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
  const seatsFree = n(s.seatsFree, 0, 4);
  const humans = n(s.humans, 0, 4);
  if (seatsFree === null || humans === null) return null;
  const avg = Number.isFinite(s.avgRating) ? Math.round(s.avgRating) : null;
  return { code: s.code, seatsFree, humans, avgRating: avg, playing: !!s.playing, quick: !!s.quick };
}

export class LobbyStore {
  /** @param storage  { get(key) → Promise<any>, put(key, value) → Promise } (Durable Object storage) */
  constructor(storage) {
    this.storage = storage;
  }

  async tables() {
    return (await this.storage.get('tables')) || {};
  }

  async save(tables, now) {
    // Keep the freshest MAX_TABLES; drop stale ones while we're here.
    const live = Object.values(tables)
      .filter((t) => now - t.at < STALE_MS)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_TABLES);
    await this.storage.put('tables', Object.fromEntries(live.map((t) => [t.code, t])));
  }

  /** A listed room reports its state. A table with no one in it is removed. */
  async update(summary, now) {
    const s = cleanSummary(summary);
    if (!s) return false;
    const tables = await this.tables();
    if (s.humans === 0) delete tables[s.code];
    else tables[s.code] = { ...s, at: now };
    await this.save(tables, now);
    return true;
  }

  async remove(code, now) {
    const tables = await this.tables();
    delete tables[code];
    await this.save(tables, now);
  }

  /** Open tables with a free seat, waiting ones first, then fullest (most people), then newest. */
  async list(now) {
    return Object.values(await this.tables())
      .filter((t) => now - t.at < STALE_MS && t.seatsFree > 0)
      .sort((a, b) => a.playing - b.playing || b.humans - a.humans || b.at - a.at)
      .slice(0, LIST_LIMIT)
      .map(({ at, ...t }) => t);
  }

  /**
   * "Find a game": the quick-match table with a free seat, no hand on, and at least one person
   * waiting, whose average rating is nearest the player's. Null if there's none (open a new one).
   */
  async match(rating, now) {
    const r = Number.isFinite(rating) ? rating : 1200;
    const fits = Object.values(await this.tables()).filter((t) => t.quick && now - t.at < STALE_MS && t.seatsFree > 0 && !t.playing && t.humans > 0);
    fits.sort((a, b) => Math.abs((a.avgRating ?? 1200) - r) - Math.abs((b.avgRating ?? 1200) - r) || b.humans - a.humans);
    return fits[0]?.code ?? null;
  }
}

/** A Map wearing the bits of the Durable Object storage API the lobby uses (local server, tests). */
export function memoryKV() {
  const m = new Map();
  return {
    get: async (k) => structuredClone(m.get(k)),
    put: async (k, v) => void m.set(k, structuredClone(v)),
  };
}
