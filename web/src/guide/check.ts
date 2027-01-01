// The kiosk's own half of the check that a guided setup is done: what it says of itself is looked at again, not
// remembered, as each of these can stop being so.
import type { SetupPart } from 'countdown-api';
import { samePhone } from '../hooks/useSavedPhones';
import { checkPerson, discardAccessToken } from '../spotify/auth';
import type { PersonOnKiosk, PersonStatus } from '../spotify/auth';
import { watchSoloistAuth } from '../spotify/soloistSignIn';
import { readBluetoothReport } from '../utils/bluetoothMonitor';

/** How long Soloist has to say that it is signed in. It says that it isn't for a moment as it starts, so that can wait. */
export const SOLOIST_ANSWER_MS = 4000;

/** Why a part is not so, and whether that is certain, rather than that nobody could be asked just now. */
export interface Problem {
  why: string;
  isGone: boolean;
}

const gone = (why: string): Problem => ({ why, isGone: true });
const unsure = (why: string): Problem => ({ why: `${why} just now; try again in a moment`, isGone: false });

const SPOTIFY_PROBLEMS: Record<Exclude<PersonStatus, 'connected'>, Problem> = {
  expired: gone('Spotify no longer accepts their sign-in, so they have to sign in again'),
  refused: gone('Spotify refuses this account here, so they have to sign in with another one'),
  unknown: unsure('Spotify could not be asked whether their sign-in works')
};

async function spotifyProblem(person: PersonOnKiosk): Promise<Problem | null> {
  // A token from before would say nothing of whether the sign-in still works.
  discardAccessToken();
  const status = await checkPerson(person.spotifyId);
  return status === 'connected' ? null : SPOTIFY_PROBLEMS[status];
}

function soloistProblem(): Promise<Problem | null> {
  return new Promise(resolve => {
    let hasAnswered = false;
    const end = (problem: Problem | null) => {
      clearTimeout(timer);
      stop();
      resolve(problem);
    };
    const timer = setTimeout(
      () =>
        end(
          hasAnswered
            ? gone('the tablet’s Spotify player is signed out, so the tablet has to be picked in Spotify again')
            : unsure('the tablet’s Spotify player did not answer')
        ),
      SOLOIST_ANSWER_MS
    );
    const stop = watchSoloistAuth(isSignedIn => {
      hasAnswered = true;
      if (isSignedIn) end(null);
    });
  });
}

async function phoneProblem({ phoneAddress }: PersonOnKiosk): Promise<Problem | null> {
  try {
    const { phones } = await readBluetoothReport();
    return phones.some(({ address }) => samePhone(address, phoneAddress))
      ? null
      : gone('their phone is no longer paired with the tablet, so it has to be paired again');
  } catch {
    return unsure('the tablet’s Bluetooth could not be asked about their phone');
  }
}

/** Looks again at each of the parts in `done` that the kiosk can see for itself, and answers those that are not so. */
export async function lookAgain(
  done: readonly SetupPart[],
  person: PersonOnKiosk
): Promise<Partial<Record<SetupPart, Problem>>> {
  const looks = [
    ['spotify', spotifyProblem],
    ['soloist_sign_in', soloistProblem],
    ['presence', phoneProblem]
  ] as const;
  const found = await Promise.all(
    looks
      .filter(([part]) => done.includes(part))
      .map(async ([part, look]): Promise<[SetupPart, Problem | null]> => [part, await look(person)])
  );
  return Object.fromEntries(found.filter(([, problem]) => problem !== null));
}
