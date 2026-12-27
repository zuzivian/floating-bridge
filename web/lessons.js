// "Learn floating bridge in 3 hands": three short lessons against the bots, each dealt from a fixed
// deal so its skill comes up (bidding, calling a partner, trick play). The coach strip
// (web/coach.js) gives one sentence of why at every move. This file is the plan and the wording only.
// It's pure (no DOM) and unit-tested (test/lessons.test.js replays each deal with the coach's moves).
// Progress is kept on this device only.

import { GUIDED } from './coach.js';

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
    // Then the player decides, with no hint first. Every answer is the hint's own (test/lessons.test.js).
    ask: [
      {
        q: 'Your turn. Nobody has bid: would you open this hand?',
        hand: ['KS', 'QS', 'TS', '8S', '4S', 'AH', '6H', 'QD', '7D', '3D', 'JC', '5C', '2C'],
        options: ['Yes, bid 1 spade', 'No, pass'],
        right: 0,
        why: 'It has 13 points, 12 in high cards and 1 for the fifth spade, and about 10 is enough.',
      },
      {
        q: 'Others bid over you. How high would you go?',
        options: ['1 spade', '2 spades', '4 spades'],
        right: 1,
        why: 'Five spades and 13 points are worth 8 tricks with a partner, not 10.',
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
    ask: [
      {
        q: 'Your turn. You won with 2 hearts: which card would you call?',
        hand: ['KS', '8S', 'AH', 'QH', 'JH', '9H', '5H', '3H', 'QD', '6D', '4D', '7C', '2C'],
        options: ['2D', 'KH', 'AC'],
        right: 1,
        why: 'It’s the highest trump you’re missing, so your partner makes your trumps stronger.',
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
    ask: [
      {
        q: 'Your turn. North is defending with you, and you play last. Which card would you play?',
        trick: [['West', '5C'], ['North', 'KC'], ['East', '8C']],
        hand: ['KH', '7H', 'AC', '9C', '4C', 'JD', '5D'],
        options: ['AC', '9C', '4C'],
        right: 2,
        why: 'North’s king is already winning for your side, so keep your ace for later.',
      },
    ],
  }),
]);

/** Progress from what's stored: { done, next } (next is the lesson index to play, or null when all are done). */
export function lessonState(raw) {
  const done = Math.max(0, Math.min(LESSONS.length, Number.parseInt(raw ?? '', 10) || 0));
  return { done, next: done < LESSONS.length ? done : null };
}

/** What's happening now, for the line above the table: "Lesson 1 of 3 · Card play" once the bidding is over. */
export const lessonNow = (i, phase, yours = true) =>
  `Lesson ${i + 1} of ${LESSONS.length} · ${phase === 'bidding' ? 'Bidding' : phase === 'partner' && yours ? 'Calling a partner' : 'Card play'}`;

/** "Lesson 2 of 3: Calling a partner". */
export const lessonLabel = (i) => `Lesson ${i + 1} of ${LESSONS.length}: ${LESSONS[i].title}`;

/** The course's one name, wherever it's offered, first time or again. */
export const COURSE = 'Learn in 3 hands';
