// Cards are two-character strings: rank + suit, e.g. "AS", "TD", "2C".
// Ranks 2..9, T, J, Q, K, A. Suits C < D < H < S (bidding order).

export const SUITS = ['C', 'D', 'H', 'S'];
export const STRAINS = ['C', 'D', 'H', 'S', 'NT'];
export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

export const SUIT_SYMBOL = { C: '♣', D: '♦', H: '♥', S: '♠', NT: 'NT' };
export const SUIT_NAME = { C: 'Clubs', D: 'Diamonds', H: 'Hearts', S: 'Spades', NT: 'No Trump' };

export const rankOf = (card) => card[0];
export const suitOf = (card) => card[1];
/** Numeric rank, 2..14 (A = 14). */
export const rankValue = (card) => RANKS.indexOf(card[0]) + 2;

export function fullDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(r + s);
  return deck;
}

export function isCard(x) {
  return typeof x === 'string' && x.length === 2 && RANKS.includes(x[0]) && SUITS.includes(x[1]);
}

/** Sort for display: by suit (S, H, C, D alternating colours), high to low within suit. */
const DISPLAY_SUIT_ORDER = { S: 0, H: 1, C: 2, D: 3 };
export function sortHand(cards) {
  return [...cards].sort(
    (a, b) => DISPLAY_SUIT_ORDER[suitOf(a)] - DISPLAY_SUIT_ORDER[suitOf(b)] || rankValue(b) - rankValue(a),
  );
}

export function cardLabel(card) {
  const r = rankOf(card) === 'T' ? '10' : rankOf(card);
  return r + SUIT_SYMBOL[suitOf(card)];
}

/**
 * Hand points for the wash rule: A=4, K=3, Q=2, J=1, plus 1 per card beyond 4 in any suit.
 */
export function handPoints(hand) {
  const hcp = { A: 4, K: 3, Q: 2, J: 1 };
  let pts = 0;
  const counts = { C: 0, D: 0, H: 0, S: 0 };
  for (const c of hand) {
    pts += hcp[rankOf(c)] || 0;
    counts[suitOf(c)]++;
  }
  for (const s of SUITS) if (counts[s] > 4) pts += counts[s] - 4;
  return pts;
}

const RANK_NAME = { A: 'ace', K: 'king', Q: 'queen', J: 'jack', T: '10' };
const STRAIN_SPOKEN = { C: 'clubs', D: 'diamonds', H: 'hearts', S: 'spades', NT: 'no trump' };

/** Spoken name for screen readers, e.g. "queen of hearts". */
export function cardName(card) {
  const r = rankOf(card);
  return `${RANK_NAME[r] || r} of ${STRAIN_SPOKEN[suitOf(card)]}`;
}

/** Spoken name of a bid, e.g. "2 hearts", "3 no trump". */
export function bidName(bid) {
  if (bid === null) return 'pass';
  const strain = bid.slice(1);
  const word = bid[0] === '1' && strain !== 'NT' ? STRAIN_SPOKEN[strain].slice(0, -1) : STRAIN_SPOKEN[strain];
  return `${bid[0]} ${word}`;
}

export const strainName = (strain) => STRAIN_SPOKEN[strain];
