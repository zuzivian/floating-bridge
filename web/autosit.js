// Auto-sit decisions, pure so they're unit-tested (test/autosit.test.js). The page owns the state
// (online.autoSitTries / autoSitGaveUp) and the sending; this decides.

// Four people on an empty table can each lose three races and still find the fourth seat free.
export const MAX_TRIES = 4;

/**
 * Whether to try for a seat now, given the room state: not already seated, not chosen to watch, no
 * hand in progress, and not already tried this join.
 */
export function shouldAutoSit({ you, roster, view, done, watching }) {
  if (done || you !== null || !roster || watching) return false;
  return !view || view.phase === 'done';
}

/** A seat anyone may sit in now: empty, or (server's `open`) left by someone long gone, between hands. */
export const isFree = (r) => !r.human || !!r.open;

/**
 * The seat to take: an empty one first, else one its owner abandoned (the server says `open`), never
 * a present player's. Opposite the first person, then beside; an empty table starts at seat 0.
 * Undefined when no seat is free (then we watch).
 */
export function chooseSeat(roster) {
  const people = roster.map((r, i) => (isFree(r) ? -1 : i)).filter((i) => i >= 0);
  const h = people[0] ?? 0;
  const order = (people.length ? [h + 2, h + 1, h + 3] : [0, 2, 1, 3]).map((x) => x % 4);
  return order.find((x) => !roster[x].human) ?? order.find((x) => isFree(roster[x]));
}

/**
 * The server said "Seat taken" (two people grabbed it at once). `tries` is how many seats this join
 * has asked for. Retry at once (from the last state) while under MAX_TRIES; then give up and say so.
 */
export function afterSeatTaken(tries) {
  return tries > 0 && tries < MAX_TRIES ? 'retry' : 'give-up';
}

const ORDINAL = ['', '1st', '2nd', '3rd', '4th'];

/**
 * The note for someone who sat down in a match already under way (the server's `joined`): the seat's
 * score carries on (DECISIONS.md). `unit` is 'points' or 'hands' (the table's scoring).
 */
export function joinedText(j, unit = 'hands') {
  if (!j) return '';
  const so = j.length ? `${j.hands} of ${j.length} hands` : `${j.hands} hand${j.hands === 1 ? '' : 's'}`;
  const score = unit === 'points' ? `${j.score} point${Math.abs(j.score) === 1 ? '' : 's'}` : `${j.score} hand${j.score === 1 ? '' : 's'} won`;
  return `You've joined a match in progress, ${so} in. This seat's score carries on: ${score}, ${ORDINAL[j.rank] || `${j.rank}th`} of 4.`;
}

/** The note for someone whose seat was given away while they were gone (welcome's `lostSeat`). */
export const LOST_SEAT_TEXT = 'You were away long enough that your seat went to another player.';
