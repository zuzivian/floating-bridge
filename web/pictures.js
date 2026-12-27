// The lessons' small pictures, drawn from the game's own parts: little cards, suit symbols, trick pips,
// tokens, and a few inline SVG marks (lock, crown, tick). The specs come from web/cue.js. Pictures are
// hidden from screen readers, which get the full sentence through the live region.

import { SUIT_SYMBOL } from '../engine/cards.js';

const node = (tag, cls, ...children) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...children.filter((c) => c != null));
  return n;
};

const PATHS = {
  lock: '<path class="shackle" d="M7 11V7.5a5 5 0 0 1 10 0V11"/><rect x="4" y="11" width="16" height="11" rx="2.5"/>',
  open: '<path class="shackle" d="M7 11V6.5a5 5 0 0 1 10 0"/><rect x="4" y="11" width="16" height="11" rx="2.5"/>',
  crown: '<path d="M3 19 2 7l6 4 4-8 4 8 6-4-1 12z"/>',
  tick: '<path class="line" d="M4 13l5 5L20 6"/>',
  cross: '<path class="line" d="M5 5l14 14M19 5 5 19"/>',
};

/** A small original drawing: 'lock' | 'open' | 'crown' | 'tick' | 'cross'. */
export function mark(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `mark mark-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = PATHS[name];
  return svg;
}

const red = (s) => (s === 'H' || s === 'D' ? 'red' : '');
const symbol = (s) => node('span', `sym strain-${s} ${red(s)}`, SUIT_SYMBOL[s]);

/** A card small enough to sit in a line: rank over suit, in the game's card style. */
export function miniCard(card, { crown, gone, low, points } = {}) {
  const s = card[1];
  const n = node('span', `mini suit-${s} ${red(s)}${gone ? ' gone' : ''}${low ? ' low' : ''}`, node('b', '', card[0] === 'T' ? '10' : card[0]), node('i', '', SUIT_SYMBOL[s]));
  if (crown) n.append(mark('crown'));
  if (points) n.append(node('em', '', points));
  return n;
}

const back = (q = '') => node('span', 'mini mini-back', q ? node('b', '', q) : null);

const DRAW = {
  card: (p) => miniCard(p.card, p),
  back: () => back('?'),
  // One card from each of the four players: a trick.
  trick: () => node('span', 'quad', back(), back(), back(), back()),
  pip: () => node('span', 'trick-pips', node('i', 'on')),
  pips: (p) => node('span', 'bid-pips', node('span', 'trick-pips', ...Array.from({ length: 13 }, (_, i) => node('i', i < p.n ? 'on' : ''))), symbol(p.suit)),
  op: (p) => node('span', 'op', p.s),
  gap: () => node('span', 'gap'),
  suit: (p) => node('span', 'token', symbol(p.suit)),
  total: (p) => node('span', 'total', String(p.points)),
  bid: (p) => node('span', 'token', p.bid[0], symbol(p.bid.slice(1))),
  lock: (p) => node('span', 'token locktoken', mark(p.open ? 'open' : 'lock'), symbol(p.suit)),
  // Each of the other three has to spend a trump.
  spend: (p) => node('span', 'spend', ...[0, 1, 2].map(() => node('span', 'mini mini-back', symbol(p.suit)))),
  flip: (p) => node('span', 'flipped token', mark('tick'), p.name),
};

/** The whole picture for a cue. */
export const picture = (parts) => node('span', 'pic', ...parts.map((p) => DRAW[p.t](p)));

/** The lesson's 1-2-3: done ones ticked, this one filled. */
export function progressMarks(current, done) {
  const n = node('span', 'progress', ...[0, 1, 2].map((i) => node('i', i === current ? 'now' : i < done ? 'done' : '', i < done && i !== current ? mark('tick') : String(i + 1))));
  n.setAttribute('role', 'img');
  n.setAttribute('aria-label', `Lesson ${current + 1} of 3`);
  return n;
}
