// "Learn floating bridge in 3 hands": three short lessons against the bots, each dealt from a fixed
// deal so its skill comes up (bidding, calling a partner, trick play). The table does the teaching: each
// move has a picture and a label of a few words (web/cue.js), and the coach's one sentence of why
// (web/coach.js) is behind "?" and read out. This file is the plan and the wording only.
// It's pure (no DOM) and unit-tested (test/lessons.test.js replays each deal with the coach's moves).
// Progress is kept on this device only.

import { GUIDED } from './coach.js';
import { DEFAULT_CONFIG } from '../engine/rules.js';
import { sortHand } from '../engine/cards.js';

export const LESSONS_KEY = 'fb-lessons'; // lessons finished on this device: '0' to '3'

export const LESSONS = Object.freeze([
  Object.freeze({
    id: 'bidding',
    title: 'Bidding',
    // The guided hand's deal: you win the auction, so the next steps come up too.
    seed: GUIDED.seed,
    dealer: GUIDED.dealer,
    intro: [
      'A trick is one card from each player, and the best card wins it. The highest bidder picks trumps, the suit that beats the others.',
      'A bid of 1♥ means your side will take at least 7 of the 13 tricks (6 + 1), with hearts as trumps. Bid your longest, strongest suit.',
      'Points: ace 4, king 3, queen 2, jack 1. A suit longer than four adds 1 for each extra card. About 10 is enough to open.',
    ],
    done: 'You won the auction, so you picked trumps and played to make your bid.',
    doneLabel: 'You bid, then made it',
    // Then the player decides, on the table, with no hint first: `label` shows, `q` is read out and is
    // behind "?", and a tap on `options[right]` (a bid, 'pass', or a card) is right. Every answer is the
    // hint's own (test/lessons.test.js).
    ask: [
      {
        q: 'Your turn: nobody has bid, so would you open this hand, and with what?',
        label: 'Your turn: bid or pass?',
        hand: ['KS', 'QS', 'TS', '8S', '4S', 'AH', '6H', 'QD', '7D', '3D', 'JC', '5C', '2C'],
        options: ['1S', 'pass'],
        right: 0,
        why: '13 points: enough to open',
        say: 'Bid 1 spade: it has 13 points, 12 in high cards and 1 for the fifth spade, and about 10 is enough.',
      },
      {
        q: 'West has bid 2 hearts over you: what is the highest you would bid?',
        label: 'Outbid: your highest bid?',
        over: '2H',
        options: ['2S', '3S', '4S'],
        right: 0,
        why: 'Worth 8 tricks, not more',
        say: 'Go to 2 spades and no higher, as five spades and 13 points are worth 8 tricks with a partner.',
      },
    ],
  }),
  Object.freeze({
    id: 'partner',
    title: 'Calling a partner',
    seed: 'lesson-0',
    dealer: 0,
    intro: [
      'Whoever wins the bidding calls a card, such as the ace of hearts.',
      'The player holding that card is your secret partner. Only they know, until that card is played.',
      'Call a high card in your trump suit that you don’t hold yourself.',
    ],
    done: 'Your partner showed themselves when they played the card you called. From then on, everyone knew the sides.',
    doneLabel: 'Partner found',
    ask: [
      {
        q: 'You won with 2 hearts: which card would you call?',
        label: 'Call your partner’s card',
        hand: ['KS', '8S', 'AH', 'QH', 'JH', '9H', '5H', '3H', 'QD', '6D', '4D', '7C', '2C'],
        options: ['2D', 'KH', 'AC'],
        right: 1,
        why: 'Highest ♥ you’re missing',
        say: 'Call the king of hearts: it’s the highest trump you’re missing, so your partner makes your trumps stronger.',
      },
    ],
  }),
  Object.freeze({
    id: 'tricks',
    title: 'Trick play',
    seed: 'lesson-7',
    dealer: 1,
    intro: [
      'This time someone else wins the bidding, and you try to stop their side making their bid.',
      'On each trick, play the suit that was led if you can. If you can’t, you can win the trick with a trump or throw away a low card.',
      'You can’t lead a trump until one has been played on another suit (then trumps are “broken”), unless they’re all you have left.',
    ],
    done: 'That’s the whole game: bid, call a partner, then win tricks. You’re ready to play.',
    doneLabel: 'That’s the whole game',
    ask: [
      {
        q: 'North is defending with you, and you play last: which card would you play?',
        label: 'You play last: which card?',
        trick: [['West', '5C'], ['North', 'KC'], ['East', '8C']],
        hand: ['KH', '7H', 'AC', '9C', '4C', 'JD', '5D'],
        options: ['AC', '9C', '4C'],
        right: 2,
        why: 'North is winning: keep ace',
        say: 'Play the 4 of clubs: North’s king is already winning for your side, so keep your ace for later.',
      },
    ],
  }),
]);

const SEATS = { West: 1, North: 2, East: 3 };

/** A question as a position on the table, shaped like the view the table already draws. */
export function quizView(lesson, k) {
  const L = LESSONS[lesson];
  const q = L.ask[k];
  const hand = sortHand(q.hand ?? L.ask[0].hand);
  const view = {
    you: 0, turn: 0, dealer: 3, hand, handCounts: [hand.length, hand.length, hand.length, hand.length], tricksWon: [0, 0, 0, 0],
    tricks: [], trick: [], auction: [], events: [], highBid: null, declarer: null, contract: null, trump: null, trumpBroken: false,
    partnerCard: null, partner: null, result: null, config: { ...DEFAULT_CONFIG },
  };
  if (L.id === 'bidding') return { ...view, phase: 'bidding', ...(q.over ? { highBid: q.over, declarer: 1, auction: [{ player: 1, bid: q.over }] } : {}) };
  if (L.id === 'partner') return { ...view, phase: 'partner', declarer: 0, highBid: '2H', contract: { bid: '2H', strain: 'H', level: 2 }, trump: 'H' };
  const trick = q.trick.map(([who, card]) => ({ player: SEATS[who], card }));
  return {
    ...view, phase: 'play', declarer: 1, highBid: '2S', contract: { bid: '2S', strain: 'S', level: 2 }, trump: 'S', trumpBroken: true,
    partnerCard: 'AS', partner: 3, trick, handCounts: [hand.length, hand.length - 1, hand.length - 1, hand.length - 1],
  };
}

/** Progress from what's stored: { done, next } (next is the lesson index to play, or null when all are done). */
export function lessonState(raw) {
  const done = Math.max(0, Math.min(LESSONS.length, Number.parseInt(raw ?? '', 10) || 0));
  return { done, next: done < LESSONS.length ? done : null };
}

/** "Lesson 2 of 3: Calling a partner". */
export const lessonLabel = (i) => `Lesson ${i + 1} of ${LESSONS.length}: ${LESSONS[i].title}`;

/** The course's one name, wherever it's offered, first time or again. */
export const COURSE = 'Learn in 3 hands';
