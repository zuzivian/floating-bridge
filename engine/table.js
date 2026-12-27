// Table timings shared by the room server and the page, so what the page tells a player (the
// "Ready to play people?" card, web/practice.js) can't drift from what the server does.

// Quick-match tables deal by themselves this long after someone sits down (or after a hand ends), with bots in any empty seats.
export const AUTO_DEAL_MS = 60_000;
// Turn clock: a person who is here but doesn't act within this long has the bot make that one move;
// after TIMEOUTS_TO_AWAY in a row the bot plays their seat until they act again (DECISIONS.md).
export const TURN_SECS_DEFAULT = 20;
export const TURN_SECS_CHOICES = [0, 20, 30, 45, 90]; // 0: off (friend rooms only)
export const TIMEOUTS_TO_AWAY = 2;
// A dropped player's seat is played by a bot after this long (longer with notifications on: see the room).
export const ABANDON_MS = 90_000;
