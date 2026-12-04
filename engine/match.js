// Matches ("sessions"): a fixed number of scored hands, then the highest total wins and ties share
// the win (rules catalogue case 49). Washes and passed-out deals never reach a result, so they never count.
// Pure and immutable, like the rules engine.

import { addToTally } from './rules.js';

// The match's hands, newest last, for the "This match" list. A running tally keeps only the latest.
export const HISTORY_MAX = 20;

export const MATCH_LENGTHS = [0, 4, 8]; // 0 = no end: a running tally, as before matches existed
export const DEFAULT_MATCH_LENGTH = 4;

export function cleanMatchLength(n) {
  const v = Number(n);
  return MATCH_LENGTHS.includes(v) ? v : DEFAULT_MATCH_LENGTH;
}

export function newMatch(length = DEFAULT_MATCH_LENGTH) {
  return { length: cleanMatchLength(length), hands: 0, tally: [0, 0, 0, 0], history: [] };
}

export const matchOver = (m) => m.length > 0 && m.hands >= m.length;

/** Add a finished hand (phase 'done'). Returns a new match; a finished match is left unchanged. */
export function recordHand(match, game) {
  if (!game || game.phase !== 'done' || !game.result) throw new Error('recordHand needs a finished hand');
  if (matchOver(match)) return match;
  const tally = [...match.tally];
  addToTally(tally, game);
  const before = match.tally;
  const r = game.result;
  const entry = {
    hand: match.hands + 1,
    bid: r.bid,
    declarer: game.declarer,
    partner: game.partner === game.declarer ? null : game.partner, // null: played alone
    made: r.made,
    tricks: r.declarerTricks,
    needed: r.needed,
    gains: tally.map((t, i) => t - before[i]),
  };
  const history = [...(match.history || []), entry].slice(-HISTORY_MAX);
  return { ...match, hands: match.hands + 1, tally, history };
}

/** Seats in order of score, with standard competition ranks (1, 1, 3, 4): ties share a rank. */
export function standings(match) {
  const order = [0, 1, 2, 3].sort((a, b) => match.tally[b] - match.tally[a] || a - b);
  return order.map((seat) => ({ seat, score: match.tally[seat], rank: 1 + match.tally.filter((t) => t > match.tally[seat]).length }));
}

/** Seats sharing first place once the match is over (everyone ties if nobody scored); otherwise []. */
export function matchWinners(match) {
  if (!matchOver(match)) return [];
  return standings(match).filter((s) => s.rank === 1).map((s) => s.seat);
}
