// "My profile": this device's rating history. Pure helpers, no DOM, so they're unit-tested.
//
// The room server keeps only { rating, games } per player (no history), and the device's player ID
// is anonymous, so the history lives on the device: one entry per rated online hand, written when
// the hand's rating change arrives. Clearing site data clears it, like the rating itself.

export const HISTORY_KEY = 'fb-rating-history';
export const HISTORY_LIMIT = 50;

/** Parse stored history defensively: anything malformed is dropped, not trusted. */
export function readHistory(raw) {
  try {
    const a = JSON.parse(raw || '[]');
    if (!Array.isArray(a)) return [];
    return a
      .filter((e) => e && typeof e.id === 'string' && Number.isFinite(e.rating) && Number.isFinite(e.delta) && /^[1-7](C|D|H|S|NT)$/.test(e.bid))
      .slice(-HISTORY_LIMIT);
  } catch {
    return [];
  }
}

/**
 * Add one rated hand. `id` is "<room>:<hand number>", so a state message seen twice (reconnects)
 * records the hand once. Returns the new list (oldest first, at most HISTORY_LIMIT).
 */
export function addHand(history, entry) {
  if (history.some((e) => e.id === entry.id)) return history;
  return [...history, entry].slice(-HISTORY_LIMIT);
}

/** Summary for the profile header. */
export function summarize(history) {
  if (!history.length) return null;
  const last = history.at(-1);
  const wins = history.filter((e) => e.won).length;
  const best = Math.max(...history.map((e) => e.rating));
  const start = history[0].rating - history[0].delta; // the rating before the first hand listed
  return { rating: last.rating, games: last.games, wins, hands: history.length, best, start, change: last.rating - start };
}

/**
 * Points for an SVG sparkline of the ratings, scaled into width × height with a little padding.
 * Returns { d, min, max, first, last } (d is a path), or null with fewer than two hands.
 */
export function sparkline(history, width = 280, height = 64, pad = 4) {
  if (history.length < 2) return null;
  const ys = history.map((e) => e.rating);
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const span = Math.max(max - min, 10); // flat-ish lines stay flat, not stretched to the full height
  const x = (i) => pad + (i * (width - 2 * pad)) / (ys.length - 1);
  const y = (v) => height - pad - ((v - min) * (height - 2 * pad)) / span;
  const d = ys.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  return { d, min, max, first: ys[0], last: ys.at(-1) };
}
