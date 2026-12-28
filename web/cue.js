// What a lesson shows at each of your moves instead of a sentence: what to glow, what to lift, a label of
// at most six words, and a small picture made of cards, suit symbols and trick pips. Pure (no DOM) and
// unit-tested (test/cue.test.js). The move and its reason are the coach's (web/coach.js, engine/bots.js),
// so the picture never disagrees with the sentence behind "?". web/pictures.js draws the pictures.

import { legalPlays, trickWinnerIndex } from '../engine/rules.js';
import { playChoice } from '../engine/bots.js';
import { suitOf, rankValue, handPoints, SUIT_SYMBOL, RANKS } from '../engine/cards.js';
import { bidLimit, OPENING_POINTS } from './coach.js';

export const LABEL_WORDS = 6;

/** Words as a reader counts them: anything with a letter or a digit in it. */
export const wordCount = (text) => text.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;

const face = (c) => (c[0] === 'T' ? '10' : c[0]);
const card = (c, more) => ({ t: 'card', card: c, ...more });
const op = (s) => ({ t: 'op', s });
const suit = (s) => ({ t: 'suit', suit: s });

/** The suit to lift while bidding: the longest, and between equals the one with the better cards. */
export function longestSuit(hand) {
  const of = (s) => hand.filter((c) => suitOf(c) === s);
  const worth = (s) => of(s).reduce((n, c) => n + 2 ** rankValue(c), 0);
  return [...'SHDC'].sort((a, b) => of(b).length - of(a).length || worth(b) - worth(a))[0];
}

/** The data-key of the thing on the table the coach's move is made with. */
export function moveKey(a) {
  if (a.type === 'play') return `hand:${a.card}`;
  if (a.type === 'bid') return `bid:${a.bid}`;
  if (a.type === 'callPartner') return `call:${a.card}`;
  return a.type; // 'pass' | 'wash'
}

/** Trumps in hand that can't be led yet (marked with a small lock). */
export function lockedCards(view) {
  if (view?.phase !== 'play' || !view.trump || view.trumpBroken || view.trick.length || !view.config.trumpMustBeBroken) return [];
  if (view.hand.every((c) => suitOf(c) === view.trump)) return [];
  return view.hand.filter((c) => suitOf(c) === view.trump);
}

/**
 * The cue for your move: { kind, label, pic, glow }. `seen` (a Set, kept for the lesson) holds the ideas
 * already shown, so the ones that only need showing once are. `names` are the seats as the table shows them.
 */
export function lessonCue(view, action, names, seen = new Set()) {
  const me = view.you ?? 0;
  const glow = moveKey(action);
  const cue = (kind, label, pic) => ({ kind, label, pic, glow });
  const hand = view.hand;

  if (action.type === 'wash') return cue('wash', 'Weak hand: deal again', [{ t: 'total', points: handPoints(hand) }]);

  if (action.type === 'bid') {
    const level = Number(action.bid[0]);
    const strain = action.bid.slice(1);
    const first = !seen.has('tricks');
    seen.add('tricks');
    const pips = { t: 'pips', n: 6 + level, suit: strain };
    // The first time, a trick itself: four cards, one from each player, make one pip.
    const pic = first ? [{ t: 'trick' }, op('='), { t: 'pip' }, { t: 'gap' }, pips] : [pips];
    return cue('bid', `${level}${SUIT_SYMBOL[strain]} = win ${6 + level} tricks`, pic);
  }

  if (action.type === 'pass') {
    const limit = bidLimit(view);
    if (!limit && handPoints(hand) < OPENING_POINTS) return cue('pass', `Under ${OPENING_POINTS} points: pass`, [{ t: 'total', points: handPoints(hand) }, op('<'), { t: 'total', points: OPENING_POINTS }]);
    if (!limit || !view.highBid) return cue('pass', 'Too weak to bid: pass', [{ t: 'total', points: handPoints(hand) }]);
    return cue('pass', 'Too high for you: pass', [{ t: 'bid', bid: limit }, op('<'), { t: 'bid', bid: view.highBid }]);
  }

  if (action.type === 'callPartner') {
    return cue('callPartner', 'Its holder is your secret partner', [card(action.card), op('→'), { t: 'back' }]);
  }

  const legal = legalPlays(view, me);
  const { why } = playChoice({ ...view, you: me }, legal);
  const c = action.card;
  const t = view.trump;
  const down = view.trick.map((x) => x.card);
  const best = down.length ? view.trick[trickWinnerIndex(down, t)] : null;
  const led = down.length ? suitOf(down[0]) : null;
  const sym = (s) => SUIT_SYMBOL[s];
  const declSide = me === view.declarer || hand.includes(view.partnerCard) || view.partner === me;
  const ally = best && (declSide ? 'Partner' : names[best.player]);
  const follows = !!led && suitOf(c) === led;

  // The called card has been played since your last move: the face-down partner turns over, once.
  const revealed = view.partner !== null && view.partner !== undefined && view.partner !== view.declarer && !seen.has('reveal');
  const trumping = !!led && !follows && suitOf(c) === t && why !== 'sideWinning' && why !== 'cannotWin';
  if (revealed && !trumping && why !== 'calledCard') {
    seen.add('reveal');
    const p = view.partner;
    const label = p === me ? 'You are the secret partner' : view.declarer === me ? `${names[p]} is your partner` : `${names[p]} is ${names[view.declarer]}’s partner`;
    return cue('reveal', label, [card(view.partnerCard), op('→'), { t: 'flip', name: names[p] }]);
  }

  // Leading for the first time after a trump has been played: the lock is open.
  if (!down.length && t && view.trumpBroken && seen.has('lock') && !seen.has('unlocked') && suitOf(c) === t) {
    seen.add('unlocked');
    return cue('unlocked', `${sym(t)} unlocked: pull theirs out`, [{ t: 'lock', open: true, suit: t }, card(c)]);
  }

  const locked = lockedCards(view).length > 0;
  if (!down.length && locked && !seen.has('lock')) {
    seen.add('lock');
    return cue('lock', `Can’t lead ${sym(t)} yet`, [{ t: 'lock', open: false, suit: t }, op('→'), card(c)]);
  }

  if (why === 'last') return cue('last', 'Your last card', [card(c)]);
  if (!down.length) {
    if (why === 'only') return cue('only', 'Your only choice', [card(c)]);
    if (why === 'master') return cue('master', `Highest ${sym(suitOf(c))} left: lead it`, masterPic(view, c));
    if (why === 'toward') return cue('toward', `Low ${sym(suitOf(c))}: partner wins`, [card(c), op('→'), card(view.partnerCard, { crown: true })]);
    if (why === 'drawTrumps') return cue('drawTrumps', 'Pull out their trumps', [card(c), op('→'), { t: 'spend', suit: t }]);
    if (why === 'singleton') return cue('singleton', `Only ${sym(suitOf(c))}: trump later`, [card(c), op('→'), suit(t)]);
    if (why === 'sequence') {
      const below = RANKS[RANKS.indexOf(c[0]) - 1] + suitOf(c);
      return cue('sequence', `${face(c)}-${face(below)} together: lead ${face(c)}`, [card(c), card(below)]);
    }
    return cue('spare', 'Nothing sure: lead low', [card(c, { low: true })]);
  }

  if (why === 'calledCard') return cue('calledCard', 'Called card: win this trick', [card(c), op('>'), card(best.card)]);
  if (trumping) {
    // Your small trump over the biggest card of the suit that was led (and over any trump already there).
    const high = down.filter((x) => suitOf(x) === led).sort((a, b) => rankValue(b) - rankValue(a))[0];
    const beaten = suitOf(best.card) === t && led !== t ? [op('>'), card(best.card)] : [];
    return cue('trump', `No ${sym(led)}: trump wins`, [card(c, { crown: true }), ...beaten, op('>'), card(high)]);
  }
  if (why === 'sideWinning') {
    const pic = [card(best.card, { crown: true }), { t: 'gap' }, card(c, { low: true })];
    if (follows) return cue('sideWinning', `${ally} winning: play low`, pic);
    return cue('discard', suitOf(c) === t ? `${ally} winning: spend lowest` : `${ally} winning: throw low`, pic);
  }
  if (why === 'cannotWin') {
    const pic = [card(best.card, { crown: true }), op('>'), card(c, { low: true })];
    return follows ? cue('cannotWin', 'Can’t win: play low', pic) : cue('discard', `No ${sym(led)}: throw one away`, pic);
  }
  if (why === 'only') return cue('follow', `Must follow ${sym(led)}: only one`, [suit(led), op('→'), card(c)]);
  if (why === 'winLast') return cue('winLast', 'You’re last: just beat it', [card(c), op('>'), card(best.card)]);
  if (why === 'master') return cue('master', `Highest ${sym(suitOf(c))} left: win`, masterPic(view, c));
  if (why === 'thirdHigh') return cue('thirdHigh', 'Beat it cheaply', [card(c), op('>'), card(best.card)]);
  if (why === 'duck') return cue('duck', 'Two still to play: low', [card(c, { low: true }), op('…'), { t: 'back' }, { t: 'back' }]);
  return cue('follow', 'Try the glowing card', [card(c)]);
}

/** The higher cards of the suit, crossed out if they've gone, then yours with a crown. */
function masterPic(view, c) {
  const higher = RANKS.filter((r) => rankValue(r + suitOf(c)) > rankValue(c)).map((r) => r + suitOf(c)).reverse();
  const shown = higher.slice(0, 2).map((x) => card(x, view.hand.includes(x) ? {} : { gone: true }));
  return [...shown, card(c, { crown: true })];
}

/** The action a tap in an end-of-lesson question stands for, as that question's options name it. */
export const answerOf = (a) => (a.type === 'bid' ? a.bid : a.type === 'pass' ? 'pass' : a.card);

