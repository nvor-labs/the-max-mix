// What someone types to Claude during the setup. She has no use for an email, a code, a key, a password or where they
// live, which go in on their phone or on Spotify's page. People write those in more ways than can be cut out of a
// sentence, so words that may have one in them are not passed on at all: she hears that they were, and asks again.

const DIGITS = new Set(['zero', 'oh', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']);
const STREETS = new Set(
  'street st road rd avenue ave lane drive court square gardens terrace crescent mews grove close hill way place row house'.split(
    ' '
  )
);
/** What stands between a number and a street that isn't the address of a house on it: a bus, a time, how far it is. */
const NO_ADDRESS = new Set(
  'at from to on in and along the is are goes stop stops min mins minute minutes hour hours am pm'.split(' ')
);

/** Looked for in the words as they are: an email, a key, a link, a plus code, and a password after its colon. */
const AS_TYPED = [
  /@|[([]at[)\]]/i,
  /\w\.(?:com|net|org|co|no|uk|me|io)\b/i,
  /spak/i,
  /https?:|\w\.\w{2,}\//i,
  /\b[\da-z]{4,8}\+[\da-z]{2}/i,
  /\b(?:pin|password)\s?[:=]/i
];

/** Looked for in the words in lower case, with one space for whatever stood between them and none between digits. */
const AS_WORDS = [
  /\bdot (?:com|net|org|co|no|uk|me|io)\b/,
  // A code, a position or a phone number: six digits with no word between them.
  /\d{6}/,
  /(?:^| )gir 0 ?aa/,
  /\b(?:pin|password|passcode) (?:is|was) (?!wrong|not|incorrect)/
];

/** A UK postcode, in pieces too, looked for without the words that are no area's letters, as in "at 10 am". */
const POSTCODE = /\b[a-z]{1,2} ?\d[a-z\d]? ?\d ?[a-z]{2}\b/;
const NO_AREA = new Set('at is my to in on by of or it we go us no i a am pm'.split(' '));

/** A password is hardly named beside a number for any other reason. */
const PASSWORDS = new Set(['password', 'passcode', 'pin', 'pw']);

/** Most of a code in words. */
const hasDigitWords = (words: readonly string[]) =>
  words.some((_, index) => index >= 3 && words.slice(index - 3, index + 1).every(word => DIGITS.has(word)));

/** A house number, with up to three words of its street's name before "street" and the like. */
const hasAddress = (words: readonly string[]) =>
  words.some((street, end) => {
    if (!STREETS.has(street)) return false;
    const start = Math.max(end - 4, 0);
    const before = words.slice(start, end);
    const house = before.findLastIndex(word => /^\d{1,4}[a-z]?$/.test(word));
    return house !== -1 && house < before.length - 1 && before.slice(house + 1).every(word => !NO_ADDRESS.has(word));
  });

/** A long run of letters and digits, as keys are. */
const isKey = (word: string) => word.length >= 12 && /\d/.test(word) && /[a-z]/i.test(word);

function isPrivate(said: string): boolean {
  // Full-width letters and digits are letters and digits too.
  const typed = said.normalize('NFKC');
  const plain = typed.toLowerCase().replaceAll(/[^\p{L}\d]+/gu, ' ');
  const words = plain.trim().split(' ');
  const joined = plain.replaceAll(/(?<=\d) (?=\d)/g, '');
  return (
    AS_TYPED.some(pattern => pattern.test(typed)) ||
    AS_WORDS.some(pattern => pattern.test(joined)) ||
    POSTCODE.test(
      joined
        .split(' ')
        .filter(word => !NO_AREA.has(word))
        .join(' ')
    ) ||
    (words.some(word => PASSWORDS.has(word)) && /\d/.test(plain)) ||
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
