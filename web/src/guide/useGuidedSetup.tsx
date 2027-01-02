import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DepartureStop, SetupPart, SetupPhoneRequest, SetupStatus } from 'countdown-api';
import { BRAND_NAME } from '../brand';
import { loadDeviceConfig } from '../countdown/config';
import { tellSoloistPerson } from '../countdown/soloist';
import type { SetupFollowing } from '../hooks/useSetupStatus';
import { peopleOnKiosk } from '../spotify/auth';
import type { PersonOnKiosk } from '../spotify/auth';
import { closeWindow } from '../utils/kioskWindow';
import { setPersonPhone } from '../utils/phoneLinks';
import { recall, remember } from './memory';
import { describeMissing, describeState, firstName, missingParts, partsDone, PARTS } from './parts';
import { KeyRunner, listPhones, PhoneRunner, SignInRunner, SoloistRunner, THEIRS } from './Runners';
import type { KeySearch, PhoneSearch } from './Runners';
import type { Talk } from './talk';
import { runTool, SERVER_MS } from './tools';
import type { Open } from './tools';
import { useGuideTalk } from './useGuideTalk';
import type { GuideTalk } from './useGuideTalk';

/** How long the server has to say where the setup stands before Claude is asked all the same, and so found missing. */
const STATUS_WAIT_MS = 15_000;
/** How often the kiosk's player is started while it waits to be picked: the service may have started again without it. */
const PLAYER_AGAIN_MS = 20_000;

const activePerson = () => peopleOnKiosk().find(person => person.active);

/** The guided setup, for GuidedWizard to draw. */
export interface GuidedSetupState {
  talk: Talk;
  say: (words: string) => void;
  retry: () => void;
  /** What is open on the kiosk, and whether Spotify's window is over all of it. */
  open: Open;
  isWindowOpen: boolean;
  isCodeWanted: boolean;
  phoneSearch: PhoneSearch | null;
  /** What is missing. */
  missing: SetupPart[];
  /** What has to run meanwhile. It draws nothing. */
  running: ReactNode;
}

/**
 * Tells her what has been done since she last heard, across the page's reloads too, and that their phone has answered,
 * which `onAnswered` hears as well.
 */
function useProgress({
  isKnown,
  status,
  done,
  person,
  asked,
  tell,
  onAnswered
}: {
  /** Whether `done` is the server's word on this setup. */
  isKnown: boolean;
  status: SetupStatus | undefined;
  done: readonly SetupPart[];
  person: PersonOnKiosk | undefined;
  asked: SetupPhoneRequest | null;
  tell: GuideTalk['tell'];
  onAnswered: () => void;
}): void {
  const doneKey = done.join(' ');
  const name = firstName(person) ?? 'no name known';
  useEffect(() => {
    if (!isKnown) return;
    const now = PARTS.filter(part => doneKey.split(' ').includes(part));
    const before = recall()?.done ?? now;
    const since = new Set(now.filter(part => !before.includes(part)));
    // Their phone goes on to the setup page from the code they scan to make the tablet theirs.
    remember({ done: now, asked, ...(since.has('account') && { isPhoneHere: true }) });
    if (since.has('spotify')) tell(`signed_in(${name})`, THEIRS);
    if (since.has('soloist_key')) tell('key_saved');
    if (since.has('soloist_sign_in')) tell('speaker_picked', THEIRS);
    if (since.has('presence')) tell('phone_paired', THEIRS);
  }, [isKnown, doneKey, name, asked, tell]);

  const isAnswered = asked !== null && status?.phone_answered === asked.id;
  const kind = asked?.kind ?? '';
  useEffect(() => {
    if (!isAnswered) return;
    tell(`phone_answered(${kind})`, THEIRS);
    remember({ isPhoneHere: true });
    onAnswered();
  }, [isAnswered, kind, tell, onAnswered]);
}

/** What she is told is open on the kiosk. */
function describeOpen(open: Open, isCodeWanted: boolean, isKeyShown: boolean): string {
  if (isKeyShown) return 'Spotify’s window, on its page for the key of the tablet’s player';
  switch (open) {
    case 'setup_code': {
      return 'the setup code, for them to scan';
    }
    case 'sign_in':
    case 'number_pad': {
      const wants = isCodeWanted ? ', which is asking for the code' : '';
      return `Spotify’s sign-in window${wants}${isCodeWanted && open === 'number_pad' ? ', and the number keys' : ''}`;
    }
    case 'pick': {
      return 'the drawing of how to pick the tablet in Spotify';
    }
    case 'phones': {
      return 'nothing to see, but the tablet is listening for phones';
    }
    case 'complete': {
      return 'the button that opens the tablet, as the setup is finished';
    }
    case 'nothing': {
      return 'nothing';
    }
  }
}

/** What she is told is going on beside that. */
function describeUnderway(
  keySearch: KeySearch | null,
  phoneSearch: PhoneSearch | null,
  isPairingUnfinished: boolean
): string[] {
  const lines = [];
  if (isPairingUnfinished) {
    lines.push(
      'Under way: they have signed in on their phone, and the tablet keeps trying to be added to their account'
    );
  }
  if (keySearch === 'hidden') {
    lines.push('Under way: the tablet is getting the key for its player, with nothing shown');
  } else if (keySearch === 'failing') {
    lines.push('Under way: the server did not save the player’s key, so the tablet tries again');
  }
  if (phoneSearch?.pairing.state === 'pairing') {
    lines.push(`Under way: ${phoneSearch.pairing.name} is asking them to confirm the number the tablet shows`);
  } else if (phoneSearch) {
    lines.push(`Phones heard: ${listPhones(phoneSearch.phones)}`);
  }
  return lines;
}

/**
 * Tells the server what only the kiosk knows whenever the server has it otherwise, in both directions: that someone is
 * signed in to Spotify here, and that their phone is paired. Answers whether there is such a thing to tell still.
 */
function useKioskFacts(
  { status, report }: SetupFollowing,
  isOwned: boolean,
  isSignedIn: boolean,
  hasPhone: boolean
): boolean {
  const known = isOwned ? status?.done : undefined;
  const isSignInNews = known !== undefined && known.includes('spotify') !== isSignedIn;
  const isPhoneNews = known !== undefined && known.includes('presence') !== hasPhone;
  useEffect(() => {
    if (!isSignInNews && !isPhoneNews) return;
    void report({
      soloist_device: BRAND_NAME,
      ...(isSignInNews && { spotify_signed_in: isSignedIn }),
      ...(isPhoneNews && { phone_paired: hasPhone })
    });
  }, [isSignInNews, isPhoneNews, isSignedIn, hasPhone, report]);
  return isSignInNews || isPhoneNews;
}

/**
 * The setup that Claude runs, from the kiosk's first QR code to its end. She decides what comes next with her tools
 * (tools.ts), and hears here what comes of it. countdown-server holds what is done, and what their phone is asked for.
 *
 * Pairing the kiosk and signing in to Spotify load the page again (`reload`). The conversation is on the Pi, and what she
 * knew is kept (memory.ts), so she goes on from there.
 */
export function useGuidedSetup({
  isOwned,
  isPairingUnfinished,
  setup,
  reload
}: {
  isOwned: boolean;
  /** The kiosk has an owner, but couldn't be added to their account yet; it keeps trying (useRegistration). */
  isPairingUnfinished: boolean;
  setup: SetupFollowing;
  reload: () => void;
}): GuidedSetupState {
  const { status, report } = setup;
  const [active, setActive] = useState(activePerson);
  // Spotify can refuse an account that it still gives a token for.
  const [isRefused, setIsRefused] = useState(false);
  const person = active && { ...active, signedIn: active.signedIn && !isRefused };
  const done = partsDone(status, isOwned, person);
  const isSignedIn = done.includes('spotify');
  const hasKey = done.includes('soloist_key');
  const isPicked = done.includes('soloist_sign_in');
  const hasLocation = done.includes('location');

  // What she opened. In a ref too, as one tool may open what the next one in the same answer needs.
  const [shown, setShown] = useState<Open>('nothing');
  const shownRef = useRef<Open>('nothing');
  const show = useCallback((next: Open) => {
    shownRef.current = next;
    setShown(next);
  }, []);
  const open = shown === 'pick' && isPicked ? 'nothing' : shown;
  const close = useCallback(() => show('nothing'), [show]);
  const isSigningIn = open === 'sign_in' || open === 'number_pad';

  const [isCodeWanted, setIsCodeWanted] = useState(false);
  const [keySearch, setKeySearch] = useState<KeySearch>('hidden');
  const [phoneSearch, setPhoneSearch] = useState<PhoneSearch | null>(null);
  const [stops] = useState(() => new Map<string, DepartureStop>());
  // The key is got as soon as they are signed in: their sign-in lasts only as long as its window, which would be in
  // front of them until then. Once its window was closed without one, it waits for her.
  const [isKeyStopped, setIsKeyStopped] = useState(false);
  const isGettingKey = isOwned && isSignedIn && !hasKey && !isKeyStopped;
  const isKeyShown = isGettingKey && keySearch === 'shown';

  // What the phone is asked for now is the server's to say. What was asked last is kept to know its answer by.
  const [isNew] = useState(() => !isOwned || recall() === null);
  const [asked, setAsked] = useState(() => (isNew ? null : (recall()?.asked ?? null)));
  const waiting = status?.phone_request;
  // An email or a code is no use once they are in, nor with no sign-in to go into: the next one has a code of its own.
  const isObsolete = (isSignedIn || !isSigningIn) && (waiting?.kind.startsWith('spotify') ?? false);

  const isUntold = useKioskFacts(setup, isOwned, person?.signedIn ?? false, Boolean(person?.phoneAddress));
  // The server says what is done once it knows that she runs the setup (useFirstSetup), and has what the kiosk knows.
  const isKnown = status?.guided === true && !isUntold;
  const [hasWaited, setHasWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setHasWaited(true), STATUS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  const isPhoneAsked = waiting !== undefined && !isObsolete;
  // Spotify's sign-in goes on by what their phone is asked for. With nothing asked it waits for her, as it does when it
  // would not have the email or the code, which it may say long after she heard that it was given.
  const isShownForThem = open !== 'nothing' && open !== 'sign_in';
  const isUnderway = isShownForThem || isGettingKey || isPhoneAsked;
  const isWindowOpen = isSigningIn || isKeyShown;
  const { talk, say, tell, retry } = useGuideTalk({
    isReady: isKnown || hasWaited,
    isNew,
    describe: () =>
      describeState({
        done,
        asked: isObsolete ? undefined : waiting?.kind,
        isPhoneHere: recall()?.isPhoneHere ?? false,
        isFinished: open === 'complete',
        open: describeOpen(open, isCodeWanted, isKeyShown),
        underway: describeUnderway(isGettingKey ? keySearch : null, phoneSearch, isPairingUnfinished),
        person
      }),
    run: call =>
      runTool(
        {
          isOwned,
          person,
          done,
          open: () => shownRef.current,
          asked: isObsolete ? undefined : waiting?.kind,
          isCodeWanted,
          isReadingKey: isGettingKey,
          isKeyShown,
          phoneSearch,
          stops,
          show,
          readKey: () => setIsKeyStopped(false),
          stopKey: () => {
            setIsKeyStopped(true);
            void closeWindow();
          },
          ask: async request => {
            // Told once: one told again and again could come after a newer one.
            const isAsked = await report({ phone_request: request }, AbortSignal.timeout(SERVER_MS));
            if (isAsked) setAsked(request);
            return isAsked;
          },
          drop: async parts => {
            if (parts.includes('spotify')) setIsRefused(true);
            if (person && parts.includes('presence')) setPersonPhone(person.spotifyId, '');
            setActive(activePerson());
            if (parts.includes('soloist_sign_in')) {
              await report({ soloist_signed_in: false }, AbortSignal.timeout(SERVER_MS));
            }
          }
        },
        call
      ),
    missing: isUnderway ? null : describeMissing(missingParts(done)) || 'Nothing. Finish the setup (finish_setup).',
    isWindowOpen
  });

  const onAnswered = useCallback(() => {
    setAsked(null);
    // The setup code has done its work once their phone answers again.
    if (shownRef.current === 'setup_code') close();
  }, [close]);
  useProgress({ isKnown, status, done, person, asked, tell, onAnswered });

  useEffect(() => {
    if (!isPairingUnfinished) return;
    tell('account_failed(the tablet could not be added to their account yet; it keeps trying)');
  }, [isPairingUnfinished, tell]);

  useEffect(() => {
    if (isObsolete) void report({ phone_request: null });
  }, [isObsolete, report]);

  // A sign-in that the page's reload broke off leaves its window over the screen, where nothing follows it any more.
  // The kiosk's own word, as the server's isn't there yet: signed in, the window is needed for the key.
  const [isSignInLeft] = useState(!person?.signedIn);
  useEffect(() => {
    if (isSignInLeft) void closeWindow();
  }, [isSignInLeft]);

  // The sign-in left its window open for the key to be read in, which nothing closes when there is a key already.
  const isPastWindow = isSignedIn && hasKey;
  useEffect(() => {
    if (isPastWindow) void closeWindow();
  }, [isPastWindow]);

  // With its key the kiosk's player starts, and signs in once they have picked the kiosk in Spotify.
  const isWaitingForPick = isOwned && isSignedIn && hasKey && !isPicked;
  useEffect(() => {
    if (!isWaitingForPick) return;
    void tellSoloistPerson();
    const timer = setInterval(() => void tellSoloistPerson(), PLAYER_AGAIN_MS);
    return () => clearInterval(timer);
  }, [isWaitingForPick]);

  // The place they gave, for the tablet to open with.
  useEffect(() => {
    if (hasLocation) void loadDeviceConfig();
  }, [hasLocation]);

  const running = (
    <>
      {isSigningIn && <SignInRunner tell={tell} onCodeWanted={setIsCodeWanted} onSignedIn={reload} onEnded={close} />}
      {isGettingKey && <KeyRunner tell={tell} onChange={setKeySearch} onEnded={() => setIsKeyStopped(true)} />}
      {open === 'phones' && person && (
        <PhoneRunner
          spotifyId={person.spotifyId}
          isHerTurnOver={talk.phase === 'idle'}
          isAsking={talk.chips.length > 0}
          tell={tell}
          onChange={setPhoneSearch}
          onEnded={() => {
            setActive(activePerson());
            close();
          }}
        />
      )}
      {isWaitingForPick && (
        <SoloistRunner onSignedIn={() => void report({ soloist_device: BRAND_NAME, soloist_signed_in: true })} />
      )}
    </>
  );
  return {
    talk,
    say,
    retry,
    open,
    isWindowOpen,
    isCodeWanted,
    phoneSearch,
    missing: PARTS.filter(part => !done.includes(part)),
    running
  };
}
