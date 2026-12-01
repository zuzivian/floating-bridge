// Hot-seat play: several people share one device. These pure helpers decide whose cards the
// screen may show; the UI hides every hand behind a "pass the device" screen between players.

/** The seat that must act next, or null if nobody (hand over). */
export function seatToAct(state) {
  if (state.phase === 'partner') return state.declarer;
  if (state.phase === 'bidding' || state.phase === 'play') return state.turn;
  return null;
}

/**
 * Whose hand the screen should show next. A bot acting keeps the current viewer, who is just
 * watching; a human acting takes over the screen.
 */
export function nextViewer(state, humans, current) {
  const s = seatToAct(state);
  if (s === null || !humans.includes(s)) return current;
  return s;
}

/** True when the device must be handed to a different person before anything is shown. */
export function needsHandoff(state, humans, current) {
  if (humans.length < 2) return false;
  const next = nextViewer(state, humans, current);
  return next !== null && next !== current;
}

/** Human seats for "N people at this device": opposite seats first, then the rest, clockwise. */
export function humanSeats(count) {
  const n = Math.max(1, Math.min(4, Math.floor(Number(count)) || 1));
  return [[0], [0, 2], [0, 1, 2], [0, 1, 2, 3]][n - 1];
}
