// Pure rules engine for Singaporean (floating) bridge.
//
// State is a plain JSON-serialisable object. `applyAction` never mutates its
// input; it returns a new state or throws a RulesError. This lets the same
// engine run in the browser (local play) and later on a server (online rooms),
// where `playerView` strips hidden information before sending state to a seat.

import { STRAINS, fullDeck, suitOf, rankValue, handPoints, isCard, sortHand } from './cards.js';
import { hashSeed, mulberry32, shuffle } from './rng.js';

export const NUM_PLAYERS = 4;

export const DEFAULT_CONFIG = Object.freeze({
  // 'optional': a player with <= washThreshold points may ask for a redeal before the first bid.
  // 'auto': such hands are redealt automatically. 'off': no washes.
  washRule: 'optional',
  washThreshold: 4,
  // If true, trumps cannot be led until a trump has been played (unless the leader holds only trumps).
  trumpMustBeBroken: true,
  // If true, the declarer may call a card in their own hand and play alone (1 vs 3).
  allowCallOwnCard: false,
  // Who leads first in a no-trump contract: 'declarer' (common) or 'left' (left of declarer, as in suit contracts).
  noTrumpLeader: 'declarer',
  // If true, a hidden partner is revealed automatically once the defenders are one trick from defeating
  // the contract (a common "must declare" house rule). Off by default: Nat's brief keeps the partner
  // secret until the called card is played.
  revealWhenDefendersNeedOne: false,
  // How hands add up over a session: 'hands' (one per hand won) or 'points' (doubling scale, see scoreHand).
  scoring: 'hands',
});

export class RulesError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RulesError';
  }
}

export const nextSeat = (p) => (p + 1) % NUM_PLAYERS;

// ---------- bids ----------

export function parseBid(bid) {
  const m = /^([1-7])(C|D|H|S|NT)$/.exec(bid);
  if (!m) throw new RulesError(`Bad bid: ${bid}`);
  return { level: Number(m[1]), strain: m[2] };
}

/** Total order on bids: 1C=0 ... 7NT=34. */
export function bidRank(bid) {
  const { level, strain } = parseBid(bid);
  return (level - 1) * STRAINS.length + STRAINS.indexOf(strain);
}

export const ALL_BIDS = (() => {
  const out = [];
  for (let l = 1; l <= 7; l++) for (const s of STRAINS) out.push(`${l}${s}`);
  return out;
})();

/** Tricks the declarer's side needs to make a bid. */
export const tricksNeeded = (bid) => 6 + parseBid(bid).level;

// ---------- dealing ----------

/** Deterministically deal 4 hands of 13 from a seed. */
export function dealHands(seed) {
  const deck = shuffle(fullDeck(), mulberry32(seed));
  const hands = [];
  for (let p = 0; p < NUM_PLAYERS; p++) hands.push(sortHand(deck.slice(p * 13, p * 13 + 13)));
  return hands;
}

export const isWashHand = (hand, config) => handPoints(hand) <= config.washThreshold;

function freshDeal(state, dealNumber) {
  const { config } = state;
  let n = dealNumber;
  let hands = dealHands(hashSeed(state.seed, n));
  if (config.washRule === 'auto') {
    // Redeal until nobody holds a wash hand (always terminates in practice; guard anyway).
    while (hands.some((h) => isWashHand(h, config)) && n < dealNumber + 1000) {
      n++;
      hands = dealHands(hashSeed(state.seed, n));
    }
  }
  const first = nextSeat(state.dealer);
  return {
    ...state,
    dealNumber: n,
    phase: 'bidding',
    hands,
    turn: first,
    auction: [], // [{ player, bid: '1C' | null(pass) }]
    highBid: null,
    declarer: null,
    passesSinceBid: 0,
    trump: null, // 'C'|'D'|'H'|'S' or null for no-trump
    contract: null,
    partnerCard: null,
    partner: null,
    partnerRevealed: false,
    trick: [], // [{ player, card }]
    tricks: [], // [{ leader, cards: [{player, card}], winner }]
    trumpBroken: false,
    tricksWon: [0, 0, 0, 0],
    result: null,
  };
}

/**
 * Start a new hand.
 * @param {object} opts { seed, dealer = 0, config }
 */
export function newGame({ seed = 1, dealer = 0, config = {} } = {}) {
  const base = {
    seed,
    dealer,
    config: { ...DEFAULT_CONFIG, ...config },
    events: [],
  };
  return freshDeal(base, 0);
}

// ---------- queries ----------

/** A seat's hand, from a full state or from that seat's own playerView (else empty). */
export function handOf(state, player) {
  if (state.hands) return state.hands[player];
  return state.you === player ? state.hand : [];
}

export function canWash(state, player) {
  return (
    state.phase === 'bidding' &&
    state.config.washRule === 'optional' &&
    state.highBid === null &&
    (state.hands || state.you === player) &&
    isWashHand(handOf(state, player), state.config)
  );
}

export function legalBids(state) {
  if (state.phase !== 'bidding') return [];
  const min = state.highBid === null ? 0 : bidRank(state.highBid) + 1;
  return ALL_BIDS.slice(min);
}

export function isTrump(state, card) {
  return state.trump !== null && suitOf(card) === state.trump;
}

/** Cards `player` may legally play right now (empty if not their turn). */
export function legalPlays(state, player) {
  if (state.phase !== 'play' || state.turn !== player) return [];
  // Works on a full state or on a playerView of the same player.
  const hand = handOf(state, player);
  if (state.trick.length > 0) {
    const led = suitOf(state.trick[0].card);
    const follow = hand.filter((c) => suitOf(c) === led);
    return follow.length ? follow : [...hand];
  }
  // Leading.
  if (state.trump !== null && state.config.trumpMustBeBroken && !state.trumpBroken) {
    const nonTrump = hand.filter((c) => !isTrump(state, c));
    if (nonTrump.length) return nonTrump;
  }
  return [...hand];
}

/** Cards the declarer may call as partner card. */
export function callableCards(state) {
  if (state.phase !== 'partner') return [];
  const own = new Set(handOf(state, state.declarer));
  return fullDeck().filter((c) => state.config.allowCallOwnCard || !own.has(c));
}

/** Index (0..3) within `cards` of the winning play. */
export function trickWinnerIndex(cards, trump) {
  const led = suitOf(cards[0]);
  let best = 0;
  for (let i = 1; i < cards.length; i++) {
    const c = cards[i];
    const b = cards[best];
    const cTrump = trump !== null && suitOf(c) === trump;
    const bTrump = trump !== null && suitOf(b) === trump;
    if (cTrump && !bTrump) best = i;
    else if (cTrump === bTrump && suitOf(c) === suitOf(b) && rankValue(c) > rankValue(b)) best = i;
    else if (!cTrump && !bTrump && suitOf(c) === led && suitOf(b) !== led) best = i;
  }
  return best;
}

/** Seats on the declarer's side (one seat if the declarer called their own card). */
export function declarerSide(state) {
  if (state.declarer === null || state.partner === null) return [];
  return state.partner === state.declarer ? [state.declarer] : [state.declarer, state.partner];
}

// ---------- actions ----------

/**
 * Apply an action and return the new state.
 * Actions:
 *   { type: 'bid', player, bid: '3H' }
 *   { type: 'pass', player }
 *   { type: 'wash', player }
 *   { type: 'callPartner', player, card }
 *   { type: 'play', player, card }
 */
export function applyAction(state, action) {
  const { type, player } = action || {};
  if (!Number.isInteger(player) || player < 0 || player >= NUM_PLAYERS) {
    throw new RulesError('Missing or invalid player');
  }
  switch (type) {
    case 'wash':
      return doWash(state, player);
    case 'bid':
    case 'pass':
      return doBid(state, player, type === 'pass' ? null : action.bid);
    case 'callPartner':
      return doCallPartner(state, player, action.card);
    case 'play':
      return doPlay(state, player, action.card);
    default:
      throw new RulesError(`Unknown action: ${type}`);
  }
}

function withEvent(state, event) {
  return { ...state, events: [...state.events, event] };
}

function doWash(state, player) {
  if (!canWash(state, player)) throw new RulesError('Wash not allowed');
  const next = withEvent(state, { type: 'wash', player, points: handPoints(state.hands[player]) });
  return freshDeal(next, state.dealNumber + 1);
}

function doBid(state, player, bid) {
  if (state.phase !== 'bidding') throw new RulesError('Not in bidding');
  if (state.turn !== player) throw new RulesError('Not your turn');

  if (bid !== null) {
    if (state.highBid !== null && bidRank(bid) <= bidRank(state.highBid)) {
      throw new RulesError(`Bid ${bid} must be higher than ${state.highBid}`);
    }
    bidRank(bid); // validates format
    const s = withEvent(state, { type: 'bid', player, bid });
    return {
      ...s,
      auction: [...state.auction, { player, bid }],
      highBid: bid,
      declarer: player,
      passesSinceBid: 0,
      turn: nextSeat(player),
    };
  }

  // Pass.
  let s = withEvent(state, { type: 'pass', player });
  s = { ...s, auction: [...state.auction, { player, bid: null }], passesSinceBid: state.passesSinceBid + 1 };
  if (state.highBid === null && s.auction.length === NUM_PLAYERS) {
    // Everyone passed: redeal.
    return freshDeal(withEvent(s, { type: 'passedOut' }), state.dealNumber + 1);
  }
  if (state.highBid !== null && s.passesSinceBid === NUM_PLAYERS - 1) {
    const { level, strain } = parseBid(state.highBid);
    return withEvent(
      {
        ...s,
        phase: 'partner',
        turn: state.declarer,
        contract: { bid: state.highBid, level, strain, declarer: state.declarer },
        trump: strain === 'NT' ? null : strain,
      },
      { type: 'auctionWon', player: state.declarer, bid: state.highBid },
    );
  }
  return { ...s, turn: nextSeat(player) };
}

function doCallPartner(state, player, card) {
  if (state.phase !== 'partner') throw new RulesError('Not calling partner now');
  if (player !== state.declarer) throw new RulesError('Only the declarer calls the partner card');
  if (!isCard(card)) throw new RulesError(`Bad card: ${card}`);
  if (!callableCards(state).includes(card)) throw new RulesError(`Cannot call ${card}`);
  const partner = state.hands.findIndex((h) => h.includes(card));
  // In no-trump the declarer leads; otherwise the player to the declarer's left leads.
  const declarerLeads = state.trump === null && state.config.noTrumpLeader !== 'left';
  const leader = declarerLeads ? state.declarer : nextSeat(state.declarer);
  const s = withEvent(
    { ...state, phase: 'play', partnerCard: card, partner, turn: leader },
    { type: 'partnerCalled', player, card },
  );
  return maybeForceReveal(s);
}

/**
 * The "must declare" rule: once the defenders need just one more trick to defeat the contract,
 * a still-hidden partner is revealed. (At level 7 that is from the first lead.)
 */
function maybeForceReveal(s) {
  if (!s.config.revealWhenDefendersNeedOne || s.partnerRevealed || s.partner === s.declarer) return s;
  const side = declarerSide(s);
  const defenderTricks = s.tricksWon.reduce((n, t, p) => (side.includes(p) ? n : n + t), 0);
  const defendersNeed = 14 - tricksNeeded(s.contract.bid);
  if (defenderTricks < defendersNeed - 1) return s;
  return withEvent({ ...s, partnerRevealed: true }, { type: 'partnerRevealed', player: s.partner, forced: true });
}

function doPlay(state, player, card) {
  if (state.phase !== 'play') throw new RulesError('Not in play');
  if (state.turn !== player) throw new RulesError('Not your turn');
  if (!state.hands[player].includes(card)) throw new RulesError(`You do not hold ${card}`);
  if (!legalPlays(state, player).includes(card)) {
    if (state.trick.length === 0) throw new RulesError('Trumps have not been broken');
    throw new RulesError('You must follow suit');
  }

  const hands = state.hands.map((h, i) => (i === player ? h.filter((c) => c !== card) : h));
  const trick = [...state.trick, { player, card }];
  let s = withEvent(
    {
      ...state,
      hands,
      trick,
      trumpBroken: state.trumpBroken || isTrump(state, card),
      partnerRevealed: state.partnerRevealed || card === state.partnerCard,
    },
    { type: 'play', player, card },
  );
  if (card === state.partnerCard && !state.partnerRevealed) s = withEvent(s, { type: 'partnerRevealed', player });

  if (trick.length < NUM_PLAYERS) return { ...s, turn: nextSeat(player) };

  // Trick complete.
  const winner = trick[trickWinnerIndex(trick.map((t) => t.card), state.trump)].player;
  const tricksWon = state.tricksWon.map((n, i) => (i === winner ? n + 1 : n));
  const tricks = [...state.tricks, { leader: trick[0].player, cards: trick, winner }];
  s = withEvent({ ...s, trick: [], tricks, tricksWon, turn: winner }, { type: 'trickWon', player: winner });
  if (tricks.length < 13) s = maybeForceReveal(s);

  if (tricks.length === 13) {
    s = { ...s, phase: 'done', turn: null };
    s.result = scoreHand(s);
    s = withEvent(s, { type: 'handOver', made: s.result.made });
  }
  return s;
}

/** Score a finished (or in-progress) hand. */
export function scoreHand(state) {
  const side = declarerSide(state);
  const needed = tricksNeeded(state.contract.bid);
  const won = side.reduce((n, p) => n + state.tricksWon[p], 0);
  const defenders = [0, 1, 2, 3].filter((p) => !side.includes(p));
  const made = won >= needed;
  // Doubling scale (the most common points system): a made contract of level L scores 2^(L-1) to each
  // member of the declaring side (1, 2, 4 … 64); a defeated one scores 2^(U-1) to each defender for U undertricks.
  const level = Number(state.contract.bid[0]);
  const points = [0, 0, 0, 0];
  if (made) for (const p of side) points[p] = 2 ** (level - 1);
  else for (const p of defenders) points[p] = 2 ** (needed - won - 1);
  return {
    bid: state.contract.bid,
    declarerSide: side,
    defenders,
    needed,
    defendersNeeded: 14 - needed,
    declarerTricks: won,
    defenderTricks: 13 - won,
    made,
    winners: made ? side : defenders,
    points,
  };
}

/** Session totals: hands won, or points on the doubling scale, per the hand's config. */
export function addToTally(tally, game) {
  const r = game.result;
  if (game.config.scoring === 'points') r.points.forEach((n, p) => (tally[p] += n));
  else for (const p of r.winners) tally[p] += 1;
}

// ---------- hidden information ----------

/**
 * What `player` is allowed to see. Other hands are replaced by counts and the
 * partner's identity is hidden until revealed (except to the partner themself).
 * Pass player = null for a spectator view (no hands at all).
 */
export function playerView(state, player) {
  const done = state.phase === 'done';
  const knowsPartner = done || state.partnerRevealed || (player !== null && player === state.partner);
  // Events carry no hidden info: no dealt cards and no partner seat.
  const { hands, seed, dealNumber, ...rest } = state; // the seed would let a client rebuild every hand
  return {
    ...rest,
    you: player,
    hand: player === null ? [] : [...hands[player]],
    handCounts: hands.map((h) => h.length),
    partner: knowsPartner ? state.partner : null,
  };
}


