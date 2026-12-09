// The coach: one plain sentence of *why* for the move the hint suggests, for a first-time player.
// Pure (no DOM), so it's unit-tested (test/coach.test.js). It explains the bot's own choice
// (engine/bots.js), so the coach and the Hint button never disagree. When it has nothing it can
// explain truthfully, it returns the plain hint ("Hint: play the 4 of clubs."): never a wrong reason.

import { botAction } from '../engine/bots.js';
import { legalPlays, isTrump } from '../engine/rules.js';
import { handPoints, suitOf, cardName, bidName, strainName } from '../engine/cards.js';

// The guided first hand: a seed (and dealer) whose deal, played with the coach's own suggestions, puts
// each teaching moment in front of the player once. test/coach.test.js replays it and checks.
export const GUIDED = Object.freeze({ seed: 'guided-2', dealer: 3 });
export const MOMENTS = Object.freeze(['bid', 'callPartner', 'follow', 'trump', 'reveal']);

const SUIT_WORD = { C: 'club', D: 'diamond', H: 'heart', S: 'spade' };
const count = (hand, s) => hand.filter((c) => suitOf(c) === s).length;

/** The plain hint, as the Hint button words it. */
export function plainHint(a) {
  if (!a) return '';
  if (a.type === 'play') return `Hint: play the ${cardName(a.card)}.`;
  if (a.type === 'bid') return `Hint: bid ${bidName(a.bid)}.`;
  if (a.type === 'pass') return 'Hint: pass.';
  if (a.type === 'wash') return 'Hint: your hand is weak enough to call a wash.';
  if (a.type === 'callPartner') return `Hint: call the ${cardName(a.card)}.`;
  return '';
}

/**
 * Keep a coach line only if it's one sentence; otherwise (or if explaining threw) give the plain hint.
 * This is the fallback that keeps the coach honest when it can't explain a move.
 */
export function withFallback(action, explain) {
  let text = '';
  try {
    text = explain() || '';
  } catch {
    text = '';
  }
  const ok = /^[^.!?]+[.!?]$/.test(text);
  return { action, text: ok ? text : plainHint(action), moment: ok ? explain.moment ?? null : null };
}

/**
 * The coach's line for this seat's next move: { action, text, moment }. `moment` names the idea it
 * teaches ('bid', 'callPartner', 'follow', 'trump', …) or null; `text` is one sentence. Returns null
 * when it isn't this seat's move (or no move can be worked out).
 */
export function coach(view, seat) {
  if (!view || seat == null) return null;
  let a;
  try {
    a = botAction({ ...view, you: seat });
  } catch {
    return null;
  }
  if (!a || (a.type !== 'wash' && view.turn !== seat)) return null;
  let moment = null;
  const explain = () => {
    const r = explainMove(view, seat, a);
    moment = r?.moment ?? null;
    return r?.text;
  };
  const out = withFallback(a, explain);
  return { ...out, moment: out.text.startsWith('Hint:') ? null : moment };
}

/** The why behind a move, as { text, moment }; may throw on a view it can't read (see withFallback). */
function explainMove(view, seat, a) {
  const hand = view.hand || [];
  const pts = handPoints(hand);
  const line = (text, moment = null) => ({ text, moment });
  if (a.type === 'wash') return line(`With only ${pts} points you may call a wash, and the cards are shuffled and dealt again.`, 'wash');
  if (a.type === 'bid') {
    const strain = a.bid.slice(1);
    if (strain === 'NT') return line(`You have ${pts} points spread across the suits, so bid ${bidName(a.bid)}: no suit will be trumps.`, 'bid');
    return line(`You have ${pts} points and ${count(hand, strain)} ${strainName(strain)}, so bid ${bidName(a.bid)} to make ${strainName(strain)} trumps if you win.`, 'bid');
  }
  if (a.type === 'pass') {
    if (!view.highBid) return line(`${pts} points isn't quite enough to open the bidding, so pass and see what the others say.`, 'pass');
    return line(`The bidding is already at ${bidName(view.highBid)}, so pass rather than promise more tricks than your hand can take.`, 'pass');
  }
  if (a.type === 'callPartner') return line(`Call a card you don't hold, the ${cardName(a.card)}: whoever has it becomes your secret partner.`, 'callPartner');
  if (a.type === 'play') {
    const legal = legalPlays(view, seat);
    if (!view.trick.length) {
      if (legal.length < hand.length) return line(`Trumps can't be led until someone has played one, so lead the ${cardName(a.card)} from another suit.`, 'lead');
      return line(`You lead this trick: the ${cardName(a.card)} is a good start.`, 'lead');
    }
    const led = suitOf(view.trick[0].card);
    if (suitOf(a.card) === led) return line(`You must follow suit when you can, so play a ${SUIT_WORD[led]}: the ${cardName(a.card)}.`, 'follow');
    if (isTrump(view, a.card)) return line(`You have no ${SUIT_WORD[led]}s left, so you can trump this trick with the ${cardName(a.card)}.`, 'trump');
    return line(`You have no ${SUIT_WORD[led]}s left, so throw away a card you won't need: the ${cardName(a.card)}.`, 'discard');
  }
  return null;
}
