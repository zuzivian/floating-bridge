// The coach: one plain sentence of *why* for the move the hint suggests, for a first-time player.
// Pure (no DOM), so it's unit-tested (test/coach.test.js). It explains the bot's own choice
// (engine/bots.js), so the coach and the Hint button never disagree. When it has nothing it can
// explain truthfully, it returns the plain hint ("Hint: play the 4 of clubs."): never a wrong reason.

import { botAction, playChoice, chooseBid } from '../engine/bots.js';
import { legalPlays, trickWinnerIndex, ALL_BIDS } from '../engine/rules.js';
import { handPoints, suitOf, rankOf, rankValue, cardName, bidName, strainName, RANKS } from '../engine/cards.js';

// The guided first hand: a seed (and dealer) whose deal, played with the coach's own suggestions, puts
// each teaching moment in front of the player once. test/coach.test.js replays it and checks.
export const GUIDED = Object.freeze({ seed: 'guided-2', dealer: 3 });
export const MOMENTS = Object.freeze(['bid', 'callPartner', 'follow', 'trump', 'reveal']);

const SUIT_WORD = { C: 'club', D: 'diamond', H: 'heart', S: 'spade' };
const count = (hand, s) => hand.filter((c) => suitOf(c) === s).length;

// Seats at the local table, as the page names them (the player is seat 0).
const SEAT_NAMES = Object.freeze(['South', 'West', 'North', 'East']);

/** Points a hand needs before a bid is usually worth making (the bots open 4 in 5 such hands: test/coach.test.js). */
export const OPENING_POINTS = 10;

/**
 * What each card adds to the hand's points, for the numbers shown on them while bidding: { 'KS': 3, … }.
 * Ace 4, king 3, queen 2, jack 1, and 1 for each card over four in a suit, shown on that suit's lowest
 * cards (never an honour: there are only four). They add up to the engine's own handPoints.
 */
export function pointsByCard(hand) {
  const high = { A: 4, K: 3, Q: 2, J: 1 };
  const out = {};
  for (const s of 'CDHS') {
    const suit = hand.filter((c) => suitOf(c) === s).sort((a, b) => rankValue(b) - rankValue(a));
    suit.forEach((c, i) => (out[c] = i >= 4 ? 1 : high[rankOf(c)] || 0));
  }
  return out;
}

/** The highest bid this hand is worth by the hint's own reckoning, or null if it isn't worth one. */
export function bidLimit(view) {
  for (let i = ALL_BIDS.length - 1; i >= 0; i--) if (chooseBid({ ...view, highBid: i ? ALL_BIDS[i - 1] : null }) === ALL_BIDS[i]) return ALL_BIDS[i];
  return null;
}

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
export function coach(view, seat, names = SEAT_NAMES) {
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
    const r = explainMove(view, seat, a, names);
    moment = r?.moment ?? null;
    return r?.text;
  };
  const out = withFallback(a, explain);
  return { ...out, moment: out.text.startsWith('Hint:') ? null : moment };
}

const listOf = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);
const rankWord = (c) => cardName(c).split(' of ')[0];

/**
 * How you can tell nobody else has a higher card of this suit than `card`: it's the top one, or every
 * higher one is in your own hand or has been played. Only for a card where that's true.
 */
function whyHighest(view, card) {
  const s = suitOf(card);
  const suit = SUIT_WORD[s];
  const higher = RANKS.map((r) => r + s).filter((c) => rankValue(c) > rankValue(card)).reverse();
  const yours = higher.filter((c) => view.hand.includes(c));
  const gone = higher.filter((c) => !view.hand.includes(c));
  const me = `your ${cardName(card)}`;
  if (!higher.length) return `The ${cardName(card)} is the highest ${suit}`;
  if (!gone.length) return `You hold the ${listOf(yours.map(rankWord))} too, so ${me} is just as good`;
  if (!yours.length && gone.length <= 2) return `The ${listOf(gone.map(rankWord))} ${gone.length > 1 ? 'have' : 'has'} been played, so ${me} is the highest left`;
  return `Every higher ${suit} has gone${yours.length ? ' or is yours' : ''}, so ${me} is the highest left`;
}

/**
 * The why behind a move, as { text, moment }; may throw on a view it can't read (see withFallback). It
 * reads only the player's own view, and says what to look at: which card is winning, whose it is, what
 * has gone, and who is still to play.
 */
function explainMove(view, seat, a, names) {
  const hand = view.hand || [];
  const pts = handPoints(hand);
  const line = (text, moment = null) => ({ text, moment });
  if (a.type === 'wash') return line(`With only ${pts} points you may call a wash, and the cards are shuffled and dealt again.`, 'wash');
  if (a.type === 'bid' || a.type === 'pass') {
    const limit = bidLimit(view);
    if (a.type === 'bid') {
      const strain = a.bid.slice(1);
      const has = strain === 'NT' ? `${pts} points spread across the suits` : `${pts} points and ${count(hand, strain)} ${strainName(strain)}`;
      if (limit === a.bid) return line(`You have ${has}, so bid ${bidName(a.bid)}, and go no higher.`, 'bid');
      return line(`You have ${has}, so bid ${bidName(a.bid)}, and go no higher than ${limit[0]}.`, 'bid');
    }
    if (limit) return line(`Your hand is worth ${bidName(limit)} at most, and the bidding is at ${bidName(view.highBid)}, so stop here and pass.`, 'pass');
    if (pts < OPENING_POINTS) return line(`You have ${pts} points, and a bid usually needs about ${OPENING_POINTS}, so pass.`, 'pass');
    return line(`Your ${pts} points are spread too thinly to take 7 tricks, even with a partner, so pass.`, 'pass');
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
      const unbroken = "Trumps can't be led until broken (none played yet)";
      if (why === 'only') return line(`${unbroken}, and the ${name} is your only other card.`, 'lead');
      if (why === 'master') return line(`${whyHighest(view, card)}: a strong card to lead.`, 'lead');
      if (why === 'toward') return line(`Your partner has the ${cardName(view.partnerCard)}, so lead a low ${suit}, the ${name}, for them to win.`, 'lead');
      if (why === 'drawTrumps') {
        const seen = new Set([...view.tricks.flatMap((t) => t.cards.map((c) => c.card)), ...hand]);
        const out = RANKS.filter((r) => !seen.has(r + view.trump)).length;
        return line(`${view.config.trumpMustBeBroken ? "Trumps are broken, so you can lead them" : 'You can lead trumps'}: play the ${name} to draw out the ${out} other${out === 1 ? '' : 's'}.`, 'lead');
      }
      if (why === 'singleton') return line(`The ${name} is your only ${suit}, so lead it now and you can trump ${suit}s later.`, 'lead');
      if (why === 'sequence') {
        const below = rankWord(RANKS[RANKS.indexOf(rankOf(card)) - 1] + suitOf(card));
        return line(`Lead the ${name}: if someone beats it, you still have the ${below}.`, 'lead');
      }
      if (legal.length < hand.length) return line(`${unbroken}, so lead a card you can spare: the ${name}.`, 'lead');
      return line(`No card of yours is sure to win, so lead one you can spare: the ${name}.`, 'lead');
    }
    const down = view.trick.map((t) => t.card);
    const best = view.trick[trickWinnerIndex(down, view.trump)];
    const who = names[best.player];
    const bestName = cardName(best.card);
    const declSide = seat === view.declarer || hand.includes(view.partnerCard) || view.partner === seat;
    const ally = `${who}, ${declSide ? 'your partner' : 'defending too'}, is winning with the ${bestName}`;
    const last = view.trick.length === 3;
    const led = suitOf(view.trick[0].card);
    const ledWord = SUIT_WORD[led];
    if (why === 'calledCard') return line(`You hold the called card, the ${name}, so play it to win this trick for ${who}, your partner.`, suitOf(card) === led ? 'follow' : 'trump');
    if (suitOf(card) === led) {
      if (why === 'only') return line(`You must follow suit, and the ${name} is your only ${ledWord}.`, 'follow');
      if (why === 'sideWinning') return line(`${ally}, so play your lowest: the ${name}.`, 'follow');
      if (why === 'cannotWin') return line(`You must follow suit and can't beat ${who}'s ${bestName}, so play your lowest: the ${name}.`, 'follow');
      if (why === 'winLast') return line(`You play last, and the ${name} is just enough to beat ${who}'s ${bestName}.`, 'follow');
      if (why === 'master') return line(`${whyHighest(view, card)}: play it to win.`, 'follow');
      if (why === 'thirdHigh') return line(`Only ${names[(seat + 1) % 4]} is left to play, so beat ${who}'s ${bestName} as cheaply as you can: the ${name}.`, 'follow');
      if (why === 'duck') return line(`You must follow suit, but two players to come may beat your high cards, so play low: the ${name}.`, 'follow');
      return null;
    }
    const trumping = suitOf(card) === view.trump;
    if (why === 'winLast') return line(`You have no ${ledWord}s left and play last, so you can trump this trick with the ${name} and win it.`, 'trump');
    if (why === 'ruff') return line(`You have no ${ledWord}s left, so you can trump this trick with the ${name}: only a higher one beats it.`, 'trump');
    if (why === 'sideWinning') {
      if (trumping) return line(`You have only trumps left and ${who}, ${declSide ? 'your partner' : 'defending too'}, is winning, so spend the lowest: the ${name}.`, 'discard');
      return line(`${ally}, so throw away a spare card: the ${name}.`, 'discard');
    }
    if (why === 'cannotWin') {
      if (trumping) return line(`You have only trumps left and can't beat ${who}'s ${bestName}, so spend your lowest: the ${name}.`, 'discard');
      return line(`You have no ${ledWord}s and can't beat ${who}'s ${bestName}, so throw away a spare card: the ${name}.`, 'discard');
    }
    return null;
  }
  return null;
}
