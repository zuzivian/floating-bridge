// Display names: cleaning and a small profanity / slur filter. Pure, shared by the server (which
// enforces it) and the page (which warns before you join).
//
// The filter is deliberately small and conservative. It exists so a public room or an App Store
// review doesn't meet the obvious words; it is not a full moderation system. A name that trips it is
// replaced with "Player" rather than rejected, so joining never fails because of a name.
//
// Matching works on a folded copy of the name: Unicode compatibility forms folded (NFKC), accents
// dropped, lower case, common look-alike digits and symbols mapped to letters, runs of one letter
// collapsed ("fuuuck" → "fuck"). Then:
//   • ANYWHERE terms match inside the name with separators removed ("f.u.c.k", "xfuckx").
//   • WORD terms are short and occur inside innocent words (Dickens, peacock, class), so they only
//     match as a whole word, or as the whole name with separators removed ("c b").
//   • ALLOWED words are removed before the ANYWHERE check (Scunthorpe, shiitake…).

export const NAME_MAX = 20;
export const FALLBACK_NAME = 'Player';

// Spelled normally. A term with a doubled letter ("asshole") is matched with longer runs cut to two;
// one without is matched with every run cut to one, so "fuuuck" still matches "fuck" while
// "nigger" never shrinks into "niger".
const ANYWHERE = [
  'fuck', 'fck', 'cunt', 'motherf', 'bitch', 'whore', 'bullshit', 'shithead', 'asshole', 'bastard', 'pussy', 'dildo', 'wanker', 'porno',
  'nigger', 'nigga', 'faggot', 'retard', 'rapist', 'hitler', 'tranny', 'paedo', 'paedophile', 'pedophile',
  // Singlish, Hokkien, Cantonese and Malay
  'chibai', 'cheebye', 'lanjiao', 'lanjiu', 'kanineh', 'pukimak', 'diulei',
];

// Words that also sit inside innocent words and names (Dickens, peacock, Fukuda, Nazir, therapist,
// Yoshitaka, Pornchai), so they count only as a whole word or as the whole name.
const WORD = ['ass', 'cb', 'knn', 'kns', 'nnsb', 'fag', 'fuk', 'cock', 'tits', 'cum', 'jizz', 'sex', 'kkk', 'stfu',
  'rape', 'nazi', 'pedo', 'spic', 'kike', 'chink', 'niga', 'puki', 'babi', 'penis', 'vagina',
  // Also inside real names: Yoshitaka, Pornchai, Swankie, Sohail, Slutsky, Nabeil.
  'shit', 'shits', 'shitty', 'porn', 'wank', 'sohai', 'slut', 'sluts', 'kanina', 'nabei'];

// Whole words that contain an ANYWHERE term but are fine.
const ALLOWED = ['scunthorpe', 'shitake', 'shiitake', 'kshitij', 'cockburn', 'therapist', 'therapists'];

const LOOKALIKE = { 0: 'o', 1: 'i', 2: 'z', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't', '€': 'e', '£': 'l' };

// Invisible and direction-changing characters: zero-width spaces and joiners, bidi embeddings,
// overrides and isolates, the BOM, soft hyphen, and tag characters. They let one name look like
// another (or flip the text around it), so they are dropped along with control characters.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|\udb40[\udc00-\udc7f]/g;

const collapse = (s) => s.replace(/(.)\1+/g, '$1');
const collapseTo2 = (s) => s.replace(/(.)\1{2,}/g, '$1$1');
const hasDouble = (s) => /(.)\1/.test(s);

/** The folded form used for matching (exported for tests). Letters and single spaces only. */
export function foldName(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[0-9@$!|+€£]/g, (c) => LOOKALIKE[c] ?? c)
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

/** True if the name contains a blocked word. */
export function isBlockedName(name) {
  const folded = foldName(name);
  if (!folded) return false;
  const isWord = (w) => WORD.includes(w) || WORD.includes(collapseTo2(w)) || WORD.includes(collapse(w));
  const words = folded.split(' ');
  if (words.some(isWord) || isWord(words.join(''))) return true;
  const rest = folded.split(' ').filter((w) => !ALLOWED.includes(w)).join('');
  const one = collapse(rest);
  const two = collapseTo2(rest);
  return ANYWHERE.some((t) => (hasDouble(t) ? two : one).includes(t));
}

/** Strip invisible characters and surrounding space, collapse runs of space, cap the length. */
export function tidyName(name) {
  return [...String(name ?? '').normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim()].slice(0, NAME_MAX).join('').trim();
}

/** The name as it will be shown to others: tidied, and "Player" if empty or blocked. */
export function cleanName(name) {
  const n = tidyName(name);
  return !n || isBlockedName(n) ? FALLBACK_NAME : n;
}
