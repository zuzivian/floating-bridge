// Quick reactions: a fixed set, sent as an index only, so there's no free text to moderate.
// The server checks the index; the page draws the label and an original glyph (web/app.js).

export const REACTIONS = Object.freeze(['Nice!', 'Well played', 'Oops', 'Thanks', 'Sorry', 'Good luck']);

/** How long a reaction shows at the sender's seat, and the gap one seat must leave between two. */
export const REACTION_SHOW_MS = 3000;
export const REACTION_GAP_MS = 3000;

export const isReaction = (i) => Number.isInteger(i) && i >= 0 && i < REACTIONS.length;
