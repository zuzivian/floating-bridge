// Player ratings: Elo for a game of uneven, changing sides. Pure, so it is unit-tested; the server
// stores the numbers (server/ratings.js) and calls rateHand once per finished, rated hand.
//
// The model, in one paragraph: each side's strength is the mean rating of its players (bots count at
// BOT_RATING and never change). The declaring side's expected score is the usual Elo curve, shifted by
// how hard the contract is: a 1-level contract is easy to make, a 7 is nearly hopeless, and playing
// alone is harder still. So making a big contract earns much more than making a small one, and going
// down in it costs less. The margin then scales the result: each trick beyond what was needed (or
// short of it) adds MARGIN_STEP, up to MARGIN_CAP. Points are zero-sum between the two sides before
// the per-player K: the side's change is shared out so a lone declarer carries the whole stake.

export const START_RATING = 1200;
export const BOT_RATING = 1200;
export const PROVISIONAL_GAMES = 20; // games with the higher K, so new ratings settle quickly
export const K_PROVISIONAL = 40;
export const K_ESTABLISHED = 20;
export const MARGIN_STEP = 0.25;
export const MARGIN_CAP = 2;
export const MIN_HUMANS = 2; // a hand only counts with at least this many people at the table

/**
 * How many Elo points the declaring side is "spotted" for a contract: positive means it should
 * usually be made. Fitted to 4,000 bot-played hands (scripts/calibrate-ratings.mjs): equal sides make
 * a 1-level contract 92% of the time, 2: 83%, 3: 72%, 4: 55%, 5: 13%. Levels 6 and 7 are too rare to
 * measure and continue the slope. Playing alone (the declarer called their own card) costs 150 more.
 */
export const CONTRACT_EDGE = [420, 280, 160, 35, -150, -300, -450];
export function contractEdge(level, alone = false) {
  return CONTRACT_EDGE[level - 1] - (alone ? 150 : 0);
}

/** Elo expected score for a side of strength `a` against `b`, with `edge` points in its favour. */
export function expected(a, b, edge = 0) {
  return 1 / (1 + 10 ** ((b - a - edge) / 400));
}

/** 1 for a bare make or a one-trick defeat, up to MARGIN_CAP for a big one. */
export function marginFactor(tricks, needed) {
  const by = tricks >= needed ? tricks - needed : needed - tricks - 1;
  return Math.min(MARGIN_CAP, 1 + MARGIN_STEP * by);
}

export const kFor = (games) => (games < PROVISIONAL_GAMES ? K_PROVISIONAL : K_ESTABLISHED);

/** Whether a finished hand should be rated: enough people, and it was played (not washed). */
export function isRated(result, humanSeats) {
  return !!result && humanSeats.length >= MIN_HUMANS;
}

/**
 * Rating changes for one finished hand.
 *   players: four entries, one per seat: { rating, games } for a person, or null for a bot.
 *   result:  the hand's result from rules.scoreHand (declarerSide, defenders, needed, declarerTricks, made, bid).
 * Returns four numbers (0 for bots): the change to add to each seat's rating.
 */
export function rateHand(players, result) {
  const rating = (p) => players[p]?.rating ?? BOT_RATING;
  const mean = (seats) => seats.reduce((n, p) => n + rating(p), 0) / seats.length;
  const decl = result.declarerSide;
  const defs = result.defenders;
  const level = Number(result.bid[0]);
  const e = expected(mean(decl), mean(defs), contractEdge(level, decl.length === 1));
  const swing = marginFactor(result.declarerTricks, result.needed) * ((result.made ? 1 : 0) - e);
  // `swing` is per unit of K for the declaring side as a whole; the defenders lose the same. Each side
  // spreads its share over its members, scaled so a 2-v-2 hand moves each player by K × swing.
  const deltas = [0, 0, 0, 0];
  for (const p of decl) if (players[p]) deltas[p] = (kFor(players[p].games) * swing * 2) / decl.length;
  for (const p of defs) if (players[p]) deltas[p] = (-kFor(players[p].games) * swing * 2) / defs.length;
  return deltas;
}

/** Apply rateHand to stored records, returning new records ({ rating, games }) for people, null for bots. */
export function applyRatings(players, result) {
  const d = rateHand(players, result);
  return players.map((r, p) => (r ? { rating: r.rating + d[p], games: r.games + 1 } : null));
}
