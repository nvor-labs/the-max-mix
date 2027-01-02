// The six things a guided setup has to have done (countdown-api's SetupPart), in whatever order, and how Claude is told
// where they stand. countdown-server knows them all; what the kiosk can see for itself has to be so here too.
import type { SetupPart, SetupStatus } from 'countdown-api';
import type { PersonOnKiosk } from '../spotify/auth';
import type { Language } from '../i18n/language';

export const PARTS = [
  'account',
  'spotify',
  'soloist_key',
  'soloist_sign_in',
  'location',
  'presence'
] as const satisfies readonly SetupPart[];

/** The parts that are missing, each with why. */
export type Missing = Partial<Record<SetupPart, string>>;

const WHY: Record<SetupPart, string> = {
  account: 'nobody has scanned the setup code and signed in on their phone yet',
  spotify: 'nobody is signed in to Spotify on the tablet',
  soloist_key: 'the tablet has no key for its own Spotify player yet',
  soloist_sign_in: 'nobody has picked the tablet in the Spotify app on their phone yet',
  location: 'the tablet has not been told where it is',
  presence: 'no phone of theirs is paired with the tablet over Bluetooth'
};

/** What the server says is done, without what the kiosk can see is not so: its own ID, who is signed in, their phone. */
export function partsDone(
  status: SetupStatus | undefined,
  isOwned: boolean,
  person: PersonOnKiosk | undefined
): SetupPart[] {
  const isSoHere: Partial<Record<SetupPart, boolean>> = {
    account: isOwned,
    spotify: person?.signedIn ?? false,
    presence: Boolean(person?.phoneAddress)
  };
  const done = new Set(status?.done);
  return PARTS.filter(part => done.has(part) && isSoHere[part] !== false);
}

export const missingParts = (done: readonly SetupPart[]): Missing =>
  Object.fromEntries(PARTS.filter(part => !done.includes(part)).map(part => [part, WHY[part]]));

/** The missing parts for Claude, a line each. */
export const describeMissing = (missing: Missing): string =>
  PARTS.filter(part => missing[part] !== undefined)
    .map(part => `- ${part}: ${missing[part]}`)
    .join('\n');

/** Their first name, or null when Spotify gives the account none but its ID. */
export function firstName(person: PersonOnKiosk | undefined): string | null {
  const [name = ''] = person?.name.trim().split(/\s+/) ?? [];
  return name && person?.name !== person?.spotifyId ? name : null;
}

const LANGUAGES: Record<Language, string> = { en: 'English', nb: 'Norwegian (Bokmål)' };

/** How things stand, as it goes with every turn. */
export function describeState({
  done,
  asked = 'nothing',
  isPhoneHere,
  isFinished,
  open,
  underway,
  person,
  language
}: {
  done: readonly SetupPart[];
  asked: string | undefined;
  isPhoneHere: boolean;
  isFinished: boolean;
  open: string;
  underway: string[];
  person: PersonOnKiosk | undefined;
  language: Language;
}): string {
  const missing = describeMissing(missingParts(done));
  const allDone = isFinished
    ? 'Missing: nothing. The setup is finished.'
    : 'Missing: nothing. The setup still has to be finished (finish_setup).';
  const isPhoneLost = done.includes('account') && !isPhoneHere;
  return [
    `Done: ${done.join(', ') || 'nothing yet'}`,
    missing ? `Missing:\n${missing}` : allDone,
    `Their phone is being asked for: ${asked}`,
    ...(isPhoneLost
      ? ['Their phone has not been heard from in this setup, so it may need the setup code to open the setup page']
      : []),
    `Open on the tablet: ${open}`,
    ...underway,
    `Their first name: ${firstName(person) ?? 'not known'}`,
    `Language: ${LANGUAGES[language]}`
  ].join('\n');
}
