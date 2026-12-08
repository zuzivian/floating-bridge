// "My profile": this device's rating history. Pure helpers, no DOM, so they're unit-tested.
//
// The room server keeps only { rating, games } per player (no history), and the device's player ID
// is anonymous, so the history lives on the device: one entry per rated online hand, written when
// the hand's rating change arrives. Clearing site data clears it, like the rating itself.

import { bidName } from '../engine/cards.js';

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

/**
 * "Why did my rating move?": two short sentences under the change on the result card.
 *   why:    the server's numbers ({ declMean, defMean, chance, margin, k })
 *   result: the hand's result (bid, declarerSide, needed, declarerTricks, made)
 *   seat:   yours
 * Ratings shown are side averages (a lone declarer's own).
 * Empty when there's nothing true to say (no explanation, or you weren't in the hand).
 */
export function whyText(why, result, seat) {
  if (!why || !result || seat == null) return '';
  const decl = result.declarerSide.includes(seat);
  if (!decl && !result.defenders?.includes(seat)) return '';
  if (why.held?.[seat]) return HELD_TEXT;
  const pct = Math.min(99, Math.max(1, Math.round(why.chance * 100)));
  const alone = result.declarerSide.length === 1;
  const a = /^(8|11|18)/.test(String(pct)) ? 'an' : 'a';
  const chance = `had ${a} ${pct}% chance to make ${bidName(result.bid)}`;
  const first = !decl
    ? `Declarers (${why.declMean} vs your ${why.defMean}) ${chance}.`
    : alone
      ? `Alone (${why.declMean} vs ${why.defMean}), you ${chance}.`
      : `Your side (${why.declMean} vs ${why.defMean}) ${chance}.`;
  const by = result.made ? result.declarerTricks - result.needed : result.needed - result.declarerTricks;
  const outcome = result.made ? (by > 0 ? `Made, ${by} over` : 'Made exactly') : `Down ${by}`;
  const counts = why.margin > 1 ? `: counts ${why.margin}×` : '';
  return `${first} ${outcome}${counts}.`;
}

/** Your change was held by the farming guard (server/ratings.js rateHand). */
export const HELD_TEXT = 'Held at ±0: a lot of rating has already moved between you and one opponent today.';

/**
 * The plain line for a finished hand that doesn't count for you (the server's `notRated`), or '' when
 * there's nothing to say (you sat down after the deal: that hand wasn't yours).
 */
export function notRatedText(reason) {
  if (reason === 'people') return 'Not rated: a hand counts only with two or more people seated from the deal.';
  if (reason === 'network') return "Not rated: players on the same network aren't rated against each other.";
  return '';
}

/**
 * The player's role in a finished hand, from its result and view: 'declarer', 'partner' (on the
 * declaring side, not the declarer) or 'defender'. Null when it can't be told.
 */
export function roleIn(view, seat) {
  const r = view?.result;
  if (!r || seat == null) return null;
  if (view.declarer === seat) return 'declarer';
  if (r.declarerSide.includes(seat)) return 'partner';
  if (r.defenders?.includes(seat)) return 'defender';
  return null;
}

/** Whether the bot made any of this seat's moves this hand (turn clock or away; server botMoves). */
export function botPlayedFor(view, seat, botMoves) {
  if (!botMoves || !view?.events) return false;
  return Object.keys(botMoves).some((i) => view.events[Number(i)]?.player === seat);
}

const ROLES = ['declarer', 'partner', 'defender'];
export const STATS_PCT_FROM = 10; // fewer than this and a fact shows "3 of 4", never "75%"

/** "3 of 4", or "12 of 20 (60%)" once there are enough hands for a percentage to mean something. */
export function countText(n, of) {
  return of < STATS_PCT_FROM ? `${n} of ${of}` : `${n} of ${of} (${Math.round((100 * n) / of)}%)`;
}

/**
 * Personal stats from the device's rating history. Hands where the bot made any of the player's moves
 * (timed out, or away) count in the totals and the rating, but not in the role figures: they weren't
 * the player's play, so they're counted separately as `botHands`. Entries from before roles were
 * recorded count by side only (`declaringOld`, or as defender).
 */
export function stats(history) {
  if (!history.length) return null;
  const out = {
    hands: history.length,
    wins: history.filter((e) => e.won).length,
    declarer: { n: 0, of: 0 }, // contracts made as declarer
    partner: { n: 0, of: 0 }, // hands won as the partner
    defender: { n: 0, of: 0 }, // contracts beaten
    declaringOld: { n: 0, of: 0 }, // older entries: on the declaring side, role unknown
    botHands: 0,
    avgDelta: Math.round((10 * history.reduce((s, e) => s + e.delta, 0)) / history.length) / 10,
    best: null,
  };
  for (const e of history) {
    if (!out.best || e.delta > out.best.delta) out.best = { delta: e.delta, bid: e.bid };
    if (e.bot === true) {
      out.botHands++;
      continue;
    }
    const role = ROLES.includes(e.role) ? e.role : e.declaring ? null : 'defender';
    const bucket = role ? out[role] : out.declaringOld;
    bucket.of++;
    if (e.won) bucket.n++;
  }
  return out;
}
