// Pure and shared by the lobby (server/lobby.js) and the page, which shows the current range.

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
