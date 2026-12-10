// After the guided hand: a few practice hands against the bots with coach tips on, then a plain-words
// "Ready to play people?" card. Pure (no DOM), so it's unit-tested (test/practice.test.js).
// Everything the card claims is built from the constants the server and engine actually use.

import { AUTO_DEAL_MS, TURN_SECS_DEFAULT } from '../engine/table.js';
import { MIN_HUMANS, PROVISIONAL_GAMES } from '../engine/rating.js';

export const PRACTICE_HANDS = 3;
export const PRACTICE_KEY = 'fb-practice'; // hands of practice played so far, on this device only
export const READY_SEEN_KEY = 'fb-ready-seen';

/** The practice state from what's stored: { played, active } (active while under PRACTICE_HANDS). */
export function practiceState(raw) {
  const played = Math.max(0, Math.min(PRACTICE_HANDS, Number.parseInt(raw ?? '', 10) || 0));
  return { played, active: raw != null && played < PRACTICE_HANDS };
}

/** "Practice hand 2 of 3", for the hand about to be played. */
export const practiceLabel = (played) => `Practice hand ${played + 1} of ${PRACTICE_HANDS}`;

const durationWords = (ms) => {
  const s = Math.round(ms / 1000);
  if (s === 60) return 'a minute';
  if (s % 60 === 0) return `${s / 60} minutes`;
  return `${s} seconds`;
};

/** The "Ready to play people?" card, one plain sentence per point. */
export function readyLines() {
  return [
    'Find a game seats you at a table with players near your level, or starts one for you.',
    `Empty seats are played by bots, and a waiting table deals by itself after ${durationWords(AUTO_DEAL_MS)}.`,
    `A hand counts for your rating only when ${MIN_HUMANS} or more people are playing, and your first ${PROVISIONAL_GAMES} rated hands settle it.`,
    `On those tables you have ${TURN_SECS_DEFAULT} seconds for each move, then the bot makes it for you.`,
    'You can leave between hands at any time; if you leave during one, a bot finishes it and it still counts.',
  ];
}
