// What someone types to Claude during the setup. She has no use for an email, a code, a key, a password or where they
// live, which go in on their phone or on Spotify's page. People write those in more ways than can be cut out of a
// sentence, so words that may have one in them are not passed on at all: she hears that they were, and asks again.

const DIGITS = new Set(['zero', 'oh', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']);
const STREETS = new Set(
  'street road rd avenue ave lane drive court square gardens terrace crescent mews grove'.split(' ')
);
/** What comes between a bus and a street, rather than a house and its own. */
const BETWEEN = new Set(['at', 'from', 'to', 'on', 'in', 'and']);

/** Looked for in the words as they are: an email, a key, a link, a plus code, and a password after its colon. */
const AS_TYPED = [
  /@|[([]at[)\]]/i,
  /spak/i,
  /https?:|\w\.\w{2,}\//i,
  /\b[\da-z]{4,8}\+[\da-z]{2}/i,
  /\b(?:pin|password)\s?[:=]/i
];

/** Looked for in the words in lower case, with one space for whatever stood between them and none between digits. */
const AS_WORDS = [
  /\bat\b.*\bdot\b/,
  // A code, a position or a phone number: six digits with no word between them.
  /\d{6}/,
  // A UK postcode, in pieces too.
  /\b[a-z]{1,2} ?\d[a-z\d]? ?\d ?[a-z]{2}\b/,
  /(?:^| )gir 0 ?aa/,
  /\b(?:pin|password|passcode) (?:is|was)\b/
];

/** Most of a code in words. */
const hasDigitWords = (words: readonly string[]) =>
  words.some((_, index) => index >= 3 && words.slice(index - 3, index + 1).every(word => DIGITS.has(word)));

/** A house number up to three words before "street" and the like. */
const hasAddress = (words: readonly string[]) =>
  words.some(
    (street, end) =>
      STREETS.has(street) &&
      words
        .slice(Math.max(end - 4, 0), end - 1)
        .some((word, index, before) => /^\d{1,4}[a-z]?$/.test(word) && !BETWEEN.has(before[index + 1] ?? ''))
  );

/** A long run of letters and digits, as keys are. */
const isKey = (word: string) => word.length >= 12 && /\d/.test(word) && /[a-z]/i.test(word);

function isPrivate(typed: string): boolean {
  const plain = typed.toLowerCase().replaceAll(/[^\p{L}\d]+/gu, ' ');
  const words = plain.trim().split(' ');
  return (
    AS_TYPED.some(pattern => pattern.test(typed)) ||
    AS_WORDS.some(pattern => pattern.test(plain.replaceAll(/(?<=\d) (?=\d)/g, ''))) ||
    typed.split(/\s+/).some(word => isKey(word)) ||
    hasDigitWords(words) ||
    hasAddress(words)
  );
}

const HIDDEN =
  '[They typed something that may be private, so it is hidden from you: it looked like a code, an email, a key, a password or an address.]';

/**
 * What they said, a line for each time, as she gets it: whole, or hidden whole. Of the answers she `offered` they only
 * tapped one, so what is in those is her own.
 */
export function hideTyped(said: string, offered: ReadonlySet<string> = new Set()): string {
  const typed = said.split('\n').filter(line => !offered.has(line));
  return isPrivate(typed.join('\n')) ? HIDDEN : said;
}
