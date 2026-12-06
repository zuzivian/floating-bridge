// The public lobby: open tables anyone can join, and "find a game". One store for the service
// (a single LobbyDO on Cloudflare, a Map locally). It holds only what a stranger may see about an
// open table: its code, free seats, how many people, their average rating, and whether a hand is
// on. No names, no tokens, no player IDs.

export const STALE_MS = 10 * 60 * 1000; // a table that hasn't reported in this long is dropped from the list
export const MAX_TABLES = 200;
export const LIST_LIMIT = 20;

// Rating-aware quick match. A player joins a waiting table only if its average rating is within a
// window of theirs; the window starts narrow and widens the longer the table has been waiting, so
// close matches happen when there are people to match and nobody waits long when there aren't. It
// reaches "anyone" before a quick table deals itself with bots (AUTO_DEAL_MS, 60 s).
export const MATCH_WINDOW_START = 150; // rating points either side, for a table that has just opened
export const MATCH_WINDOW_GROWTH = 20; // points added per second the table has waited
export const MATCH_WINDOW_ANYONE = 1000; // at this width, anyone fits (about 43 s of waiting)
export const PROVISIONAL_EXTRA = 200; // a player still settling (few rated hands) is matched more loosely

/** How far apart a player and a table may be, given how long the table has waited. */
export function matchWindow(waitedMs, provisional = false) {
  const w = MATCH_WINDOW_START + (MATCH_WINDOW_GROWTH * Math.max(0, waitedMs)) / 1000 + (provisional ? PROVISIONAL_EXTRA : 0);
  return w >= MATCH_WINDOW_ANYONE ? Infinity : w;
}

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
    const prev = tables[s.code];
    // How long it has been waiting for players: reset whenever a hand starts, or it fills up.
    const waiting = !s.playing && s.seatsFree > 0;
    const since = waiting ? (prev?.waitingSince != null && !prev.playing && prev.seatsFree > 0 ? prev.waitingSince : now) : null;
    if (s.humans === 0) delete tables[s.code];
    else tables[s.code] = { ...s, at: now, waitingSince: since };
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
      .map(({ at, waitingSince, ...t }) => t);
  }

  /**
   * "Find a game": among waiting quick tables (a free seat, no hand on, someone there), those whose
   * average rating is within the widening window of the player's; the nearest wins, then the one
   * with more people. Returns { code, gap, window } or null (then open a new table, which waits in
   * its turn and widens until someone comes).
   */
  async match(rating, now, { provisional = false } = {}) {
    const r = Number.isFinite(rating) ? rating : 1200;
    const fits = Object.values(await this.tables())
      .filter((t) => t.quick && now - t.at < STALE_MS && t.seatsFree > 0 && !t.playing && t.humans > 0)
      .map((t) => ({ t, gap: Math.abs((t.avgRating ?? 1200) - r), window: matchWindow(now - (t.waitingSince ?? t.at), provisional) }))
      .filter((x) => x.gap <= x.window);
    fits.sort((a, b) => a.gap - b.gap || b.t.humans - a.t.humans);
    const best = fits[0];
    return best ? { code: best.t.code, gap: Math.round(best.gap), window: best.window === Infinity ? null : Math.round(best.window) } : null;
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
