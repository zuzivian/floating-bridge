// The coach: one plain sentence of *why* for the move the hint suggests, for a first-time player.
// Pure (no DOM), so it's unit-tested (test/coach.test.js). It explains the bot's own choice
// (engine/bots.js), so the coach and the Hint button never disagree. When it has nothing it can
// explain truthfully, it returns the plain hint ("Hint: play the 4 of clubs."): never a wrong reason.

import { botAction, playChoice } from '../engine/bots.js';
import { legalPlays } from '../engine/rules.js';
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
  view = { ...view, you: seat };
  let a;
  try {
    a = botAction(view);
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
    if (!view.highBid) return line(`Even with a partner, this hand (${pts} points) isn't likely to take 7 tricks, so pass and see what the others say.`, 'pass');
    return line(`The bidding is already at ${bidName(view.highBid)}, so pass rather than promise more tricks than your hand can take.`, 'pass');
  }
  if (a.type === 'callPartner') return line(`Call a card you don't hold, the ${cardName(a.card)}: whoever has it becomes your secret partner.`, 'callPartner');
  if (a.type === 'play') {
    const legal = legalPlays(view, seat);
    const { card, why } = playChoice(view, legal);
    if (card !== a.card) return null; // the reason must belong to the hinted card
    const name = cardName(card);
    const suit = SUIT_WORD[suitOf(card)];
    if (why === 'last') return line(`The ${name} is your last card.`);
    if (!view.trick.length) {
      if (why === 'only') return line(`Trumps can't be led until someone has played one, so the ${name} is the only card you can lead.`, 'lead');
      if (why === 'master') return line(`Nobody else has a higher ${suit} than the ${name}, so it's a strong card to lead.`, 'lead');
      if (why === 'toward') return line(`Your partner's card is the ${cardName(view.partnerCard)}, so lead a low ${suit}, the ${name}, for them to win.`, 'lead');
      if (why === 'drawTrumps') return line(`Others still hold trumps, so lead your highest, the ${name}, to draw them out.`, 'lead');
      if (why === 'singleton') return line(`The ${name} is your only ${suit}, so lead it now and you can trump ${suit}s later.`, 'lead');
      if (why === 'sequence') return line(`You hold the ${suit} just below it too, so the ${name} is a safe high card to lead.`, 'lead');
      if (legal.length < hand.length) return line(`Trumps can't be led until someone has played one, so lead a card you can spare: the ${name}.`, 'lead');
      return line(`No card of yours is sure to win, so lead one you can spare: the ${name}.`, 'lead');
    }
    const led = suitOf(view.trick[0].card);
    const ledWord = SUIT_WORD[led];
    if (suitOf(card) === led) {
      if (why === 'only') return line(`You must follow suit, and the ${name} is your only ${ledWord}.`, 'follow');
      if (why === 'sideWinning') return line(`Your side is winning this trick, so follow suit with your lowest ${ledWord}: the ${name}.`, 'follow');
      if (why === 'calledCard') return line(`You hold the card that was called, the ${name}, so play it to help your side win this trick.`, 'follow');
      if (why === 'cannotWin') return line(`You must follow suit but can't win this trick, so play your lowest ${ledWord}: the ${name}.`, 'follow');
      if (why === 'winLast') return line(`You must follow suit, and the ${name} is the lowest card of yours that wins this trick.`, 'follow');
      if (why === 'master') return line(`You must follow suit, and nobody else has a higher ${ledWord} than the ${name}.`, 'follow');
      if (why === 'thirdHigh') return line(`You must follow suit, and the ${name} is the lowest card of yours that takes the lead.`, 'follow');
      if (why === 'duck') return line(`You must follow suit, but a later player may beat your high cards, so play low: the ${name}.`, 'follow');
      return null;
    }
    if (why === 'ruff' || why === 'winLast') return line(`You have no ${ledWord}s left, so you can trump this trick with the ${name}.`, 'trump');
    if (why === 'calledCard') return line(`You hold the card that was called, the ${name}, so play it to help your side win this trick.`, 'trump');
    if (why === 'sideWinning') return line(`Your side is winning this trick, so throw away a card you can spare: the ${name}.`, 'discard');
    if (why === 'cannotWin') return line(`You have no ${ledWord}s and can't win this trick, so throw away a card you can spare: the ${name}.`, 'discard');
    return null;
  }
  return null;
}
