// Simple rule-of-thumb bots. They only see a playerView (no peeking at other hands).

import { SUITS, RANKS, suitOf, rankValue, handPoints } from './cards.js';
import { legalBids, legalPlays, parseBid, trickWinnerIndex, isWashHand } from './rules.js';

const bySuit = (hand) => {
  const m = { C: [], D: [], H: [], S: [] };
  for (const c of hand) m[suitOf(c)].push(c);
  for (const s of SUITS) m[s].sort((a, b) => rankValue(b) - rankValue(a)); // high to low
  return m;
};

const lowest = (cards) => cards.reduce((a, b) => (rankValue(b) < rankValue(a) ? b : a));
const highest = (cards) => cards.reduce((a, b) => (rankValue(b) > rankValue(a) ? b : a));

/** Strain the bot would like to play in, and how high it is willing to go. */
export function evaluateHand(hand) {
  const suits = bySuit(hand);
  const pts = handPoints(hand);
  const hcp = (cards) => cards.reduce((n, c) => n + ({ A: 4, K: 3, Q: 2, J: 1 }[c[0]] || 0), 0);
  let best = 'C';
  for (const s of SUITS) {
    const a = suits[s];
    const b = suits[best];
    if (a.length > b.length || (a.length === b.length && hcp(a) >= hcp(b))) best = s;
  }
  const balanced = SUITS.every((s) => suits[s].length >= 2 && suits[s].length <= 4);
  const strain = balanced && pts >= 15 ? 'NT' : best;
  // Very rough: 11–14 pts → level 1, 15–18 → 2, 19–22 → 3, ...
  const maxLevel = pts < 11 ? 0 : Math.min(7, Math.floor((pts - 11) / 4) + 1);
  return { strain, maxLevel, points: pts };
}

export function chooseBid(view) {
  const { strain, maxLevel } = evaluateHand(view.hand);
  const options = legalBids(view).filter((b) => parseBid(b).strain === strain);
  const pick = options.find((b) => parseBid(b).level <= maxLevel);
  return pick || null;
}

export function choosePartnerCard(view) {
  const own = new Set(view.hand);
  const trump = view.contract.strain;
  const order = [...RANKS].reverse(); // A, K, Q, ...
  const candidates = [];
  if (trump !== 'NT') for (const r of order) candidates.push(r + trump);
  for (const r of order) for (const s of ['S', 'H', 'D', 'C']) candidates.push(r + s);
  return candidates.find((c) => !own.has(c));
}

function playedCards(view) {
  const out = new Set();
  for (const t of view.tricks) for (const p of t.cards) out.add(p.card);
  for (const p of view.trick) out.add(p.card);
  return out;
}

/** Is `card` the highest unplayed card of its suit (from this player's point of view)? */
function isMaster(card, view, played) {
  const s = suitOf(card);
  for (let v = rankValue(card) + 1; v <= 14; v++) {
    const c = RANKS[v - 2] + s;
    if (!played.has(c) && !view.hand.includes(c)) return false;
  }
  return true;
}

/** Seats this bot believes are on its own side (may be just itself if unknown). */
function knownTeam(view) {
  const me = view.you;
  const holdsPartnerCard = view.hand.includes(view.partnerCard);
  const iAmDeclSide = me === view.declarer || holdsPartnerCard || view.partner === me;
  if (iAmDeclSide) {
    const team = new Set([me, view.declarer]);
    if (view.partner !== null) team.add(view.partner);
    return team;
  }
  // Defender.
  if (view.partner === null) return new Set([me]);
  return new Set([0, 1, 2, 3].filter((p) => p !== view.declarer && p !== view.partner));
}

export function choosePlay(view, legal) {
  if (legal.length === 1) return legal[0];
  const trump = view.trump;
  const played = playedCards(view);
  const nonTrump = legal.filter((c) => suitOf(c) !== trump);
  const discard = () => lowest(nonTrump.length ? nonTrump : legal);

  if (view.trick.length === 0) {
    // Leading: cash a master in a side suit, else draw trumps if long in them, else lead low from longest suit.
    const masters = nonTrump.filter((c) => isMaster(c, view, played));
    if (masters.length) return highest(masters);
    const trumps = legal.filter((c) => suitOf(c) === trump);
    if (view.you === view.declarer && trumps.length >= 4) return highest(trumps);
    const groups = bySuit(nonTrump.length ? nonTrump : legal);
    const longest = SUITS.map((s) => groups[s]).filter((g) => g.length).sort((a, b) => b.length - a.length)[0];
    return lowest(longest);
  }

  const cards = view.trick.map((t) => t.card);
  const winIdx = trickWinnerIndex(cards, trump);
  const winningSeat = view.trick[winIdx].player;
  const team = knownTeam(view);
  const lastToPlay = view.trick.length === 3;

  if (team.has(winningSeat) && winningSeat !== view.you) return discard();

  const beaters = legal.filter((c) => trickWinnerIndex([...cards, c], trump) === cards.length);
  if (!beaters.length) return discard();
  const cheapest = beaters.reduce((a, b) => {
    const at = suitOf(a) === trump;
    const bt = suitOf(b) === trump;
    if (at !== bt) return at ? b : a; // prefer winning without trumping
    return rankValue(b) < rankValue(a) ? b : a;
  });
  if (lastToPlay) return cheapest;
  const masterBeaters = beaters.filter((c) => isMaster(c, view, played));
  if (masterBeaters.length) return lowest(masterBeaters);
  if (suitOf(cheapest) === trump && suitOf(cards[0]) !== trump) return cheapest; // ruff
  return discard();
}

/** Decide the bot's next action, or null if it has nothing to do. */
export function botAction(view) {
  const me = view.you;
  if (view.phase === 'bidding') {
    if (view.config.washRule === 'optional' && view.highBid === null && isWashHand(view.hand, view.config)) {
      return { type: 'wash', player: me };
    }
    if (view.turn !== me) return null;
    const bid = chooseBid(view);
    return bid ? { type: 'bid', player: me, bid } : { type: 'pass', player: me };
  }
  if (view.phase === 'partner' && view.declarer === me) {
    return { type: 'callPartner', player: me, card: choosePartnerCard(view) };
  }
  if (view.phase === 'play' && view.turn === me) {
    return { type: 'play', player: me, card: choosePlay(view, legalPlays(view, me)) };
  }
  return null;
}
