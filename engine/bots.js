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

/** Rough count of tricks this hand takes by itself with `strain` as trumps ('NT' for none). */
export function estimateTricks(hand, strain) {
  const suits = bySuit(hand);
  let tricks = 0;
  for (const s of SUITS) {
    const cards = suits[s];
    const len = cards.length;
    const has = (r) => cards.some((c) => c[0] === r);
    let t = 0;
    if (has('A')) t += 1;
    if (has('K')) t += len >= 2 ? (has('A') ? 0.9 : 0.6) : 0.2;
    if (has('Q')) t += len >= 3 ? (has('A') || has('K') ? 0.5 : 0.25) : 0;
    if (s === strain) {
      t += Math.max(0, len - 3) * 0.9; // long trumps
    } else if (strain === 'NT') {
      if (len >= 5 && (has('A') || has('K'))) t += (len - 4) * 0.6; // runnable long suit
    } else if (len >= 5 && has('A')) {
      t += (len - 4) * 0.4;
    }
    tricks += Math.min(t, len);
  }
  // Shortness is worth something when we hold trumps to ruff with.
  if (strain !== 'NT' && suits[strain].length >= 4) {
    for (const s of SUITS) if (s !== strain && suits[s].length <= 1) tricks += suits[s].length === 0 ? 0.8 : 0.4;
  }
  return tricks;
}

/**
 * Tricks we count on from the unknown partner, plus some optimism. Tuned by bot-vs-bot tournament
 * (scripts/bot-tourney.mjs): 4.0 beat the previous bots most often (~53% of wins, ~80% of contracts made).
 */
export const PARTNER_TRICKS = 4.0;

/** Best strain for this hand and how high it is willing to bid in it. */
export function evaluateHand(hand) {
  let best = { strain: 'C', tricks: -1 };
  for (const strain of ['C', 'D', 'H', 'S', 'NT']) {
    const suits = bySuit(hand);
    // No-trump only with every suit covered; a trump suit needs some length.
    if (strain === 'NT' && SUITS.some((s) => suits[s].length < 2)) continue;
    if (strain !== 'NT' && suits[strain].length < 4) continue;
    const tricks = estimateTricks(hand, strain);
    if (tricks > best.tricks) best = { strain, tricks };
  }
  if (best.tricks < 0) best = { strain: 'NT', tricks: estimateTricks(hand, 'NT') };
  const maxLevel = Math.max(0, Math.min(7, Math.floor(best.tricks + PARTNER_TRICKS - 6)));
  return { strain: best.strain, maxLevel, tricks: best.tricks, points: handPoints(hand) };
}

export function chooseBid(view) {
  const { strain, maxLevel, tricks } = evaluateHand(view.hand);
  const options = legalBids(view).filter((b) => parseBid(b).strain === strain);
  const pick = options.find((b) => {
    const level = parseBid(b).level;
    if (level > maxLevel) return false;
    // High contracts fail far more often than the trick count suggests (bots made only 13% of
    // 5-level contracts before this), so each level above 3 must be covered by extra tricks.
    return !TUNING.bidCaution || tricks + PARTNER_TRICKS - 6 - BID_CAUTION * Math.max(0, level - 3) >= level;
  });
  return pick || null;
}

/** Extra tricks the hand must show for each level above 3 (see TUNING.bidCaution). */
export const BID_CAUTION = 0.5;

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

/**
 * Play heuristics from standard card-play advice, as switches so each can be measured with
 * scripts/bot-tourney.mjs. Tournaments show them strength-neutral (≈50.6% ±0.65 vs the previous
 * bots over 6,000 hands); they are kept because they make the bots play the way people expect.
 */
export const TUNING = {
  drawTrumps: true, // declarer side leads trumps while opponents may still hold some
  singletonLead: true, // a defender with trumps leads a side-suit singleton, hoping to ruff it later
  topOfSequence: true, // lead the top of touching honours (K-Q, Q-J …) instead of a low card
  bidCaution: true, // levels above 3 need extra tricks (BID_CAUTION each)
  smartDiscard: true, // when not following suit, keep honour guards and shorten a suit to ruff in
};

/**
 * The card to throw when this trick can't (or needn't) be won. Weak hands do this most, so it
 * matters: never bare a guarded king or queen, prefer the shortest side suit (a void lets us ruff
 * later when we still hold trumps), and otherwise the lowest card.
 */
function chooseDiscard(view, legal) {
  const trump = view.trump;
  const nonTrump = legal.filter((c) => suitOf(c) !== trump);
  const pool = nonTrump.length ? nonTrump : legal;
  if (!TUNING.smartDiscard) return lowest(pool);
  const following = view.trick.length > 0 && legal.every((c) => suitOf(c) === suitOf(view.trick[0].card));
  if (following) return lowest(pool); // must follow: just play low
  const suits = bySuit(view.hand);
  const holdsTrumps = !!trump && suits[trump].length > 0;
  const cost = (card) => {
    const s = suitOf(card);
    const cards = suits[s]; // high to low
    const rank = card[0];
    let c = rankValue(card); // throwing a high card costs more
    // A king needs one guard, a queen two: don't throw a guard away (or the honour itself).
    const needsGuard = cards.some((x) => (x[0] === 'K' && cards.length === 2) || (x[0] === 'Q' && cards.length === 3));
    if (needsGuard) c += 20;
    if (rank === 'A' || rank === 'K') c += 30;
    // Shorter suits first; a suit we can empty is best of all when we can ruff it afterwards.
    c += cards.length * 2;
    if (holdsTrumps && cards.length === 1) c -= 6;
    return c;
  };
  return pool.reduce((a, b) => (cost(b) < cost(a) ? b : a));
}

const onDeclarerSide = (view) => view.you === view.declarer || view.partner === view.you || view.hand.includes(view.partnerCard);

/** Trumps not yet played and not in my hand: what the other three might still hold. */
function outstandingTrumps(view, played) {
  if (!view.trump) return 0;
  let n = 0;
  for (const r of RANKS) {
    const c = r + view.trump;
    if (!played.has(c) && !view.hand.includes(c)) n++;
  }
  return n;
}

/**
 * The card to play and why: { card, why }. `why` names the rule that picked it, so the coach
 * (web/coach.js) can give the real reason and never guess one:
 *   leading:   'last' 'master' 'toward' 'drawTrumps' 'singleton' 'sequence' 'spare'
 *   following: 'only' 'sideWinning' 'calledCard' 'cannotWin' 'winLast' 'master' 'ruff' 'thirdHigh' 'duck'
 */
export function playChoice(view, legal) {
  const pick = (card, why) => ({ card, why });
  if (legal.length === 1) return pick(legal[0], view.hand.length === 1 ? 'last' : 'only');
  const trump = view.trump;
  const played = playedCards(view);
  const nonTrump = legal.filter((c) => suitOf(c) !== trump);
  const discard = (why) => pick(chooseDiscard(view, legal), why);

  if (view.trick.length === 0) {
    // Leading: cash a master in a side suit, else draw trumps if long in them, else lead low from longest suit.
    const declSide = onDeclarerSide(view);
    const masters = nonTrump.filter((c) => isMaster(c, view, played));
    if (masters.length) return pick(highest(masters), 'master');
    // Declarer looking for a secret partner: lead low toward the called card.
    const pc = view.partnerCard;
    if (view.you === view.declarer && view.partner === null && pc && suitOf(pc) !== trump && !played.has(pc)) {
      const toward = legal.filter((c) => suitOf(c) === suitOf(pc) && rankValue(c) < rankValue(pc));
      if (toward.length) return pick(lowest(toward), 'toward');
    }
    const trumps = legal.filter((c) => suitOf(c) === trump);
    if (TUNING.drawTrumps) {
      if (declSide && trumps.length >= 2 && outstandingTrumps(view, played) > 0) return pick(highest(trumps), 'drawTrumps');
    } else if (view.you === view.declarer && trumps.length >= 4) return pick(highest(trumps), 'drawTrumps');
    const groups = bySuit(nonTrump.length ? nonTrump : legal);
    if (TUNING.singletonLead && !declSide && trump && view.hand.some((c) => suitOf(c) === trump)) {
      const single = SUITS.find((st) => st !== trump && groups[st].length === 1 && groups[st][0][0] !== 'A' && groups[st][0][0] !== 'K');
      if (single) return pick(groups[single][0], 'singleton');
    }
    const longest = SUITS.map((st) => groups[st]).filter((g) => g.length).sort((a, b) => b.length - a.length)[0];
    if (TUNING.topOfSequence && longest.length >= 2) {
      const [a, b] = longest; // high to low
      if (rankValue(a) >= 11 && rankValue(a) - rankValue(b) === 1) return pick(a, 'sequence'); // K-Q, Q-J, J-10 ...
    }
    return pick(lowest(longest), 'spare');
  }

  const cards = view.trick.map((t) => t.card);
  const winIdx = trickWinnerIndex(cards, trump);
  const winningSeat = view.trick[winIdx].player;
  const team = knownTeam(view);
  const lastToPlay = view.trick.length === 3;

  if (team.has(winningSeat) && winningSeat !== view.you) {
    // The secret partner wins the declarer's lead with the called card (it is about to be revealed anyway).
    const pc = view.partnerCard;
    if (!lastToPlay && legal.includes(pc) && view.trick[0].player === view.declarer && !isMaster(cards[winIdx], view, played)) {
      if (trickWinnerIndex([...cards, pc], trump) === cards.length) return pick(pc, 'calledCard');
    }
    return discard('sideWinning');
  }

  const beaters = legal.filter((c) => trickWinnerIndex([...cards, c], trump) === cards.length);
  if (!beaters.length) return discard('cannotWin');
  const cheapest = beaters.reduce((a, b) => {
    const at = suitOf(a) === trump;
    const bt = suitOf(b) === trump;
    if (at !== bt) return at ? b : a; // prefer winning without trumping
    return rankValue(b) < rankValue(a) ? b : a;
  });
  if (lastToPlay) return pick(cheapest, 'winLast');
  // A low trump usually does it: keep the high ones. (This came after the next line, so bots, and the
  // coach, trumped small tricks with the ace.)
  if (suitOf(cheapest) === trump && suitOf(cards[0]) !== trump) return pick(cheapest, 'ruff');
  const masterBeaters = beaters.filter((c) => isMaster(c, view, played));
  if (masterBeaters.length) return pick(lowest(masterBeaters), 'master');
  if (view.trick.length === 2) return pick(cheapest, 'thirdHigh');
  return discard('duck');
}

export const choosePlay = (view, legal) => playChoice(view, legal).card;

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
