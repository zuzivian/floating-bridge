// Auto-sit decisions, pure so they're unit-tested (test/autosit.test.js). The page owns the state
// (online.autoSitTries / autoSitGaveUp) and the sending; this decides.

export const MAX_TRIES = 3;

/**
 * Whether to try for a seat now, given the room state: not already seated, not chosen to watch, no
 * hand in progress, and not already tried this join.
 */
export function shouldAutoSit({ you, roster, view, done, watching }) {
  if (done || you !== null || !roster || watching) return false;
  return !view || view.phase === 'done';
}

/**
 * The seat to take: only an empty one, never anyone's. Opposite the first person, then beside;
 * an empty table starts at seat 0. Undefined when the table is full (then we watch).
 */
export function chooseSeat(roster) {
  const humans = roster.map((r, i) => (r.human ? i : -1)).filter((i) => i >= 0);
  const h = humans[0] ?? 0;
  return (humans.length ? [h + 2, h + 1, h + 3] : [0, 2, 1, 3]).map((x) => x % 4).find((x) => !roster[x].human);
}

/**
 * The server said "Seat taken" (two people grabbed it at once). `tries` is how many seats this join
 * has asked for. Retry (with the next state) while under MAX_TRIES; then give up and say so.
 */
export function afterSeatTaken(tries) {
  return tries > 0 && tries < MAX_TRIES ? 'retry' : 'give-up';
}
