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
      'A bid is a number and a suit: 1♥ means your side will take at least 7 of the 13 tricks (6 + 1), with hearts as trumps.',
      'Strength is counted in points: ace 4, king 3, queen 2, jack 1, and 1 for each card over four in a suit. About 10 is enough to bid.',
    ],
    done: 'You won the auction, so you picked trumps and played to make your bid.',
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
  }),
  Object.freeze({
    id: 'tricks',
    title: 'Trick play',
    seed: 'lesson-7',
    dealer: 1,
    intro: [
      'This time someone else wins the bidding, and you try to stop their side making their bid.',
      'On each trick, play the suit that was led if you can. If you can’t, you can win the trick with a trump or throw away a low card.',
      'You can’t lead a trump until one has been played on another suit, unless trumps are all you have left.',
    ],
    done: 'That’s the whole game: bid, call a partner, then win tricks. You’re ready to play.',
  }),
]);

/** Progress from what's stored: { done, next } (next is the lesson index to play, or null when all are done). */
export function lessonState(raw) {
  const done = Math.max(0, Math.min(LESSONS.length, Number.parseInt(raw ?? '', 10) || 0));
  return { done, next: done < LESSONS.length ? done : null };
}

/** What's happening now, for the line above the table: "Lesson 1 of 3 · Card play" once the bidding is over. */
export const lessonNow = (i, phase) =>
  `Lesson ${i + 1} of ${LESSONS.length} · ${{ bidding: 'Bidding', partner: 'Calling a partner' }[phase] ?? 'Card play'}`;

/** "Lesson 2 of 3: Calling a partner". */
export const lessonLabel = (i) => `Lesson ${i + 1} of ${LESSONS.length}: ${LESSONS[i].title}`;

/** The menu item that starts or resumes the course, by how many lessons are done. */
export function menuLabel(done) {
  if (done <= 0) return 'Learn in 3 hands';
  if (done >= LESSONS.length) return 'Replay the lessons';
  return `Continue lessons (${done} of ${LESSONS.length} done)`;
}
