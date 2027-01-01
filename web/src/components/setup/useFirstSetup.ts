import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { SetupStep } from 'countdown-api';
import { BRAND_NAME } from '../../brand';
import { cachedDeviceConfig, loadDeviceConfig } from '../../countdown/config';
import {
  deviceCredentials,
  deviceSecret,
  finishSetup,
  hasProductionIdentity,
  isSeedFromProdPending,
  isSetupAgain,
  pairingPageUrl,
  pairingToken
} from '../../countdown/registration';
import { seedConfigFromProduction } from '../../countdown/seedConfig';
import { countdownServer } from '../../countdown/server';
import { tellSoloistPerson } from '../../countdown/soloist';
import {
  isJoiningKeptWifi,
  isRestoringSetup,
  isSetupKept,
  restoreConfig,
  restoreSetup,
  wasJoiningKeptWifi
} from '../../countdown/testSetup';
import { useHold } from '../../hooks/useHold';
import { useScreenSleep } from '../../hooks/useScreenSleep';
import { useSetupStatus } from '../../hooks/useSetupStatus';
import { useSoloistSignIn } from '../../hooks/useSoloistSignIn';
import { peopleOnKiosk } from '../../spotify/auth';
import { finishKioskSetup, isKiosk } from '../../utils/kiosk';
import { hasCamera } from '../../utils/kioskCamera';
import { useWifi } from '../settings/wifi';
import type { WifiState } from '../settings/wifi';
import type { Chapter } from './chapters';
import { useRegistration } from './useRegistration';

/** How often the Wi-Fi chapter asks the Pi which network it is on, so it moves on once the Pi has joined one. */
export const NETWORK_POLL_MS = 3000;
/** The kiosk counts as off its network once it has said so this many times running: one answer may be a blip. */
const LOST_AFTER = 2;
/** How long Done waits for the server to hear that the setup is finished before it opens the app anyway. */
export const FINISH_REPORT_MS = 2000;
/** How long the logo is held to put back the setup kept for testing (countdown/testSetup.ts). */
export const RESTORE_HOLD_MS = 2000;
/** How often a restore tries again while the server can't be reached. */
export const RESTORE_RETRY_MS = 5000;
/**
 * How long a restored device has to turn out to be its owner's still, before its QR code shows: countdown-server has
 * forgotten it, or another has taken its place, so it is to be scanned again.
 */
export const RESTORE_LINK_MS = 8000;

export const CHAPTERS = ['wifi', 'account', 'spotify', 'soloist', 'location', 'presence'] as const satisfies Chapter[];

/** The chapter each of the server's steps is on: Soloist's key and its sign-in share one, and `done` ends the last. */
const STEP_CHAPTERS: Record<SetupStep, Chapter> = {
  account: 'account',
  spotify: 'spotify',
  soloist_key: 'soloist',
  soloist_sign_in: 'soloist',
  location: 'location',
  presence: 'presence',
  done: 'presence'
};

/** A network the camera's chapter read from its code, and whether Continue has been tapped once the kiosk is on it. */
export interface ScannedNetwork {
  ssid: string;
  isConfirmed: boolean;
}

/** What the Wi-Fi chapter (WifiChapter) goes by. */
export interface SetupWifi {
  wifi: WifiState;
  recheck: () => void;
  /** Whether the screen has a camera: undefined until the Pi's service has said so. */
  hasCamera: boolean | undefined;
  scanned: ScannedNetwork | null;
  setScanned: Dispatch<SetStateAction<ScannedNetwork | null>>;
  /** Whether the other page's Scan Wi-Fi code dialog is open, which says how its own join went before the chapter ends. */
  setIsScanDialogOpen: (isOpen: boolean) => void;
}

export const reloadPage = () => location.reload();

/** The settings site's pairing page with this kiosk's token: the one QR code for Account, Spotify and Soloist. */
function useSetupAddress(): string | null {
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    const server = countdownServer();
    if (!server) return;
    let isCurrent = true;
    void pairingToken(deviceSecret()).then(token => {
      if (isCurrent) setAddress(pairingPageUrl(server, token));
    });
    return () => {
      isCurrent = false;
    };
  }, []);
  return address;
}

/**
 * Putting back a setup kept for testing (countdown/testSetup.ts). `hold` goes on the logo: held, it has the Pi and the
 * app put back what this run has none of, and the page is loaded again (`onRestored`), which then `isRestoring`. The
 * wizard goes by itself from there: past the Wi-Fi once the Pi has joined the kept one (`isJoining` until it has, or
 * could not), past the account when the device put back is its owner's still (`isLinking` for as long as that is
 * likely), and to the end once someone is signed in. Whatever could not be put back is done by hand as ever, and the
 * restore goes on after it.
 */
function useRestore(isOnWifi: boolean, onRestored: () => void) {
  const [isRestoring] = useState(isRestoringSetup);
  const [isBeginning, setIsBeginning] = useState(false);
  const begin = async () => {
    if (isBeginning || !isSetupKept()) return;
    setIsBeginning(true);
    if (await restoreSetup()) onRestored();
    else setIsBeginning(false);
  };
  const hold = useHold(() => void begin(), RESTORE_HOLD_MS);

  const [isJoining, setIsJoining] = useState(() => isRestoring && wasJoiningKeptWifi());
  useEffect(() => {
    if (!isJoining) return;
    const timer = setInterval(() => {
      void isJoiningKeptWifi().then(setIsJoining);
    }, NETWORK_POLL_MS);
    return () => clearInterval(timer);
  }, [isJoining]);

  const [isLinking, setIsLinking] = useState(isRestoring);
  useEffect(() => {
    if (!isOnWifi || !isLinking) return;
    const timer = setTimeout(() => setIsLinking(false), RESTORE_LINK_MS);
    return () => clearTimeout(timer);
  }, [isOnWifi, isLinking]);
  return { hold, isBeginning, isRestoring, isJoining, isLinking };
}

/**
 * A new kiosk's first-time setup, without a word of how it looks: where it stands, and what moves it on. SetupWizard and
 * GuidedWizard each draw it their own way, and `isGuided` is whether Claude runs it, in which the first person signs in
 * to Spotify on the kiosk.
 */
export function useFirstSetup({
  onFinished,
  onRestored,
  isGuided = false
}: {
  onFinished: () => void;
  onRestored: () => void;
  isGuided?: boolean;
}) {
  // The screen stays on throughout: the Pi turns it off seconds after the last touch otherwise, mid-scan.
  useScreenSleep({
    enabled: isKiosk(),
    keepAwake: true,
    wakeFromSleep: true,
    onDashboard: false,
    sleepMs: null,
    quiet: false
  });
  const [registered] = useState(() => deviceCredentials() !== null);
  // A Pi moved here from production (stable to beta), which has been through all of this there; not one that goes
  // through it again to test it.
  const [fromProduction] = useState(() => hasProductionIdentity() && !isSetupAgain());
  const [wifiDone, setWifiDone] = useState(registered);
  const { hold, isBeginning, isRestoring, isJoining, isLinking } = useRestore(wifiDone, onRestored);
  // A kiosk nobody owns yet opens on the welcome, which says what is coming; once owned (the page reloads on the way),
  // it goes straight to the chapter it is on. One moved from production, or being put back, knows what is coming.
  const [isWelcoming, setIsWelcoming] = useState(!registered && !fromProduction && !isRestoring);
  // Production's config is copied to this server once the kiosk is paired here, while the setup goes on.
  const [isSeeding, setIsSeeding] = useState(() => registered && !isRestoring && isSeedFromProdPending());
  useEffect(() => {
    if (!isSeeding) return;
    let isCurrent = true;
    void seedConfigFromProduction().finally(() => {
      if (isCurrent) setIsSeeding(false);
    });
    return () => {
      isCurrent = false;
    };
  }, [isSeeding]);
  // Asked all through setup, not just in its chapter: the chapters after it need the network too.
  const [wifi, recheckWifi] = useWifi(true);
  // How many answers in a row said the kiosk is on no network.
  const [answer, setAnswer] = useState(wifi);
  const [missed, setMissed] = useState(0);
  if (answer !== wifi) {
    setAnswer(wifi);
    setMissed(wifi.state === 'disconnected' ? missed + 1 : 0);
  }
  // A network read from its code by the camera is joined and named on a page of its own; the chapter ends at Continue.
  const [scanned, setScanned] = useState<ScannedNetwork | null>(null);
  const [isScanDialogOpen, setIsScanDialogOpen] = useState(false);
  const isWaitingForContinue = (scanned !== null && !scanned.isConfirmed) || isScanDialogOpen;
  // Off the Pi's service (it can't say), there is no Wi-Fi to set up here.
  if (
    !wifiDone &&
    !isWaitingForContinue &&
    ((wifi.state === 'connected' && wifi.address !== null) || wifi.state === 'unknown')
  ) {
    setWifiDone(true);
  }
  // The Pi may join a saved network by itself (as at boot) while the chapter is open, or lose its network later on.
  useEffect(() => {
    const timer = setInterval(recheckWifi, NETWORK_POLL_MS);
    return () => clearInterval(timer);
  }, [recheckWifi]);

  // Undefined until the Pi's service has said whether the screen has a camera, which decides how the chapter opens.
  const [hasKioskCamera, setHasKioskCamera] = useState<boolean | undefined>();
  useEffect(() => {
    if (wifiDone) return;
    const controller = new AbortController();
    void hasCamera(controller.signal).then(found => {
      if (!controller.signal.aborted) setHasKioskCamera(found);
    });
    return () => controller.abort();
  }, [wifiDone]);

  const [people] = useState(peopleOnKiosk);
  const person = people.find(someone => someone.active);
  const [phonePaired, setPhonePaired] = useState(person !== undefined && person.phoneAddress !== '');
  const markPaired = useCallback(() => setPhonePaired(true), []);
  const address = useSetupAddress();

  // Where the setup stands on the server, which the owner's phone shows too. Before anyone owns the kiosk both are on
  // Account, whatever the server says, so the kiosk's own word is enough until then.
  const following = useSetupStatus(wifiDone);
  const { status, report } = following;
  const serverStep = registered ? status?.step : undefined;
  // In a setup that Claude runs, the steps decide nothing but that it is over: the rest is in useGuidedSetup.
  const step = isGuided && serverStep !== 'done' ? undefined : serverStep;

  // The server moves on to Soloist's sign-in once the kiosk has its key (saved on the phone, or there from before). The
  // kiosk's service then starts Soloist with it, which signs in once they have picked the kiosk in Spotify on their
  // phone.
  const isSoloistStarting = step === 'soloist_sign_in';
  useEffect(() => {
    if (isSoloistStarting) void tellSoloistPerson();
  }, [isSoloistStarting]);
  const [soloistSignedIn, setSoloistSignedIn] = useState(false);
  const isSoloistSignedIn = useSoloistSignIn(isSoloistStarting && !soloistSignedIn);
  if (!soloistSignedIn && isSoloistSignedIn) setSoloistSignedIn(true);
  // Owned, and the server hasn't yet said where the setup stands: nothing to show but that the kiosk is waiting.
  const isAsking = registered && status === undefined;
  // The server's first word on the setup. When that is `done`, Done was tapped before, but the kiosk lost the setupDone
  // it kept, and the kiosk service's record of it too (restoreSetupDone, which covers Done's own restart): there is
  // nothing left to do here, so the wizard keeps the setup finished and opens the app at once, rather than coming back
  // on Complete. A step that moves on to `done` while the wizard is up still ends on Complete and Done.
  const [firstStep, setFirstStep] = useState<SetupStep | undefined>();
  if (firstStep === undefined && serverStep !== undefined) setFirstStep(serverStep);
  const wasDone = firstStep === 'done';
  useEffect(() => {
    if (!wasDone) return;
    finishSetup();
    onFinished();
  }, [wasDone, onFinished]);

  // Gone through again from Spotify (countdown/setUpAgain.ts), the setup starts with Account's code: the phone needs the
  // wizard open for Spotify, and scanning tells the server which release's. The kiosk isn't told of the scan, as it has
  // its owner already, so they tap Continue, unless their phone is at Spotify's sign-in first.
  const [isScanningAgain, setIsScanningAgain] = useState(() => isSetupAgain() && !isRestoring);
  const isBackOnAccount =
    isScanningAgain && step === 'spotify' && person === undefined && status?.spotify_sign_in === undefined;

  let current: Chapter;
  let done: Record<Chapter, boolean>;
  let needsNetwork: boolean;
  if (step) {
    const stepChapter = isBackOnAccount ? 'account' : STEP_CHAPTERS[step];
    const at = step === 'done' ? CHAPTERS.length : CHAPTERS.indexOf(stepChapter);
    const isDone = (chapter: Chapter) => (chapter === 'wifi' ? wifiDone : CHAPTERS.indexOf(chapter) < at);
    done = {
      wifi: isDone('wifi'),
      account: isDone('account'),
      spotify: isDone('spotify'),
      soloist: isDone('soloist'),
      location: isDone('location'),
      presence: isDone('presence')
    };
    current = wifiDone ? stepChapter : 'wifi';
    needsNetwork = step !== 'presence' && step !== 'done';
  } else {
    // Nobody owns the kiosk yet, or the server hasn't said where the setup stands: the kiosk goes by its own word,
    // Wi-Fi then Account, and waits on the chapter after them once it is owned.
    done = { wifi: wifiDone, account: registered, spotify: false, soloist: false, location: false, presence: false };
    current = CHAPTERS.find(chapter => !done[chapter]) ?? 'wifi';
    needsNetwork = true;
  }
  // Everything before Presence happens over the network. Off it, the chapters would wait for ever, so setup goes back
  // to the Wi-Fi chapter, and picks up where it was once the kiosk is on a network again. Presence needs none.
  if (wifiDone && needsNetwork && missed >= LOST_AFTER) {
    setWifiDone(false);
    setScanned(null);
  }
  // True while the kiosk has an owner on the server, yet couldn't be given its OAuth client: the Account page says so.
  const isPairingUnfinished = useRegistration(wifiDone && !registered && !isBeginning, reloadPage);

  // What only the kiosk knows of its setup, told to the server as each thing comes to be so.
  // Soloist goes by the kiosk's name in Spotify (server/src/kiosk-name.ts), which the server has had since the first
  // report (setupStart); every later report says it again.
  // On Spotify, someone signed in here is the first person's sign-in taken and exchanged (the page reloaded on the way),
  // which ends the step.
  const hasSpotifySignIn = step === 'spotify' && person !== undefined;
  useEffect(() => {
    if (hasSpotifySignIn) void report({ soloist_device: BRAND_NAME, spotify_signed_in: true });
  }, [hasSpotifySignIn, report]);
  useEffect(() => {
    if (isGuided || !registered || (!soloistSignedIn && !phonePaired)) return;
    void report({
      soloist_device: BRAND_NAME,
      ...(soloistSignedIn && { soloist_signed_in: true }),
      ...(phonePaired && { phone_paired: true })
    });
  }, [isGuided, registered, soloistSignedIn, phonePaired, report]);

  // Whether the first person signs in to Spotify here: their phone, which goes to Spotify itself otherwise, then asks for
  // their email and code for it (useSignInWindow). Said before they pair, as the phone reads it right after.
  const isSignInUnsaid = status !== undefined && (status.spotify_on_screen ?? false) !== isGuided;
  // Whether Claude runs the setup, which the server remembers and the phone goes by. Turned off half-way, whatever the
  // phone was asked for is withdrawn.
  const isGuideUnsaid = status !== undefined && (status.guided ?? false) !== isGuided;
  useEffect(() => {
    if (!isSignInUnsaid && !isGuideUnsaid) return;
    void report({
      ...(isSignInUnsaid && { spotify_on_screen: isGuided }),
      ...(isGuideUnsaid && { guided: isGuided, ...(!isGuided && { phone_request: null }) })
    });
  }, [isSignInUnsaid, isGuideUnsaid, isGuided, report]);

  // Location was saved, or skipped, on the phone: the kiosk gets its config again, so the app opens with the postcode,
  // the weather's place and the stops that were chosen.
  const isPastLocation = step === 'presence' || step === 'done';
  useEffect(() => {
    if (isPastLocation) void loadDeviceConfig();
  }, [isPastLocation]);

  // Done was tapped and the kiosk restarts the session, which opens the app.
  const [isRestarting, setIsRestarting] = useState(false);
  const finish = useCallback(async () => {
    finishSetup();
    // The server is told, so the phone says so too; Done opens the app whether or not it hears.
    await Promise.race([report({ finished: true }), new Promise(resolve => setTimeout(resolve, FINISH_REPORT_MS))]);
    // The kiosk takes the time zone of the place saved on Location and restarts the session, so the dashboard opens
    // with its zone set and doesn't restart for it as it first opens. The browser that comes back opens the wizard on a
    // setup the server has as done, which opens the app. Off the Pi, or if the kiosk doesn't answer, it opens now.
    const deviceId = deviceCredentials()?.deviceId ?? null;
    if (await finishKioskSetup(cachedDeviceConfig()?.timezone ?? null, deviceId)) setIsRestarting(true);
    else onFinished();
  }, [report, onFinished]);
  // Moved from production, Location and Presence were done there, and production's config is copied: the setup is
  // finished once the phone gets to Location and the copy is made.
  const isFinishingFromProduction = fromProduction && !isRestoring && current === 'location';
  const hasAutoFinishedRef = useRef(false);
  useEffect(() => {
    // The server finishes a setup it takes for Claude's only with every part done, so it hears first that this isn't one.
    if (!isFinishingFromProduction || isSeeding || isGuideUnsaid || hasAutoFinishedRef.current) return;
    hasAutoFinishedRef.current = true;
    void finish();
  }, [isFinishingFromProduction, isSeeding, isGuideUnsaid, finish]);

  // A kept setup is put back, and this kiosk is linked with someone signed in: the kept config is saved to its device,
  // over all but a place this run has set, and the setup ends there, whatever was left of it.
  const isEndingRestore = isRestoring && !wasDone && !isGuideUnsaid && firstStep !== undefined && person !== undefined;
  useEffect(() => {
    if (!isEndingRestore || hasAutoFinishedRef.current) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = async () => {
      const isSaved = await restoreConfig(firstStep === 'presence');
      if (!isCurrent || hasAutoFinishedRef.current) return;
      if (isSaved) {
        hasAutoFinishedRef.current = true;
        await finish();
      } else {
        timer = setTimeout(() => void end(), RESTORE_RETRY_MS);
      }
    };
    void end();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [isEndingRestore, firstStep, finish]);
  const isRestoringPage =
    isBeginning ||
    (isRestoring &&
      ((current === 'wifi' && isJoining) ||
        (current === 'account' && !registered && isLinking) ||
        (current !== 'wifi' && registered && person !== undefined)));

  // There is nothing left to do in the wizard: the app opens, or is about to.
  const isLeaving = wasDone || isRestarting || isFinishingFromProduction;
  return {
    /** The hidden hold that puts back a setup kept for testing (useRestore): on the logo, wherever it shows. */
    hold,
    isWelcoming: isWelcoming && !isBeginning,
    endWelcome: useCallback(() => setIsWelcoming(false), []),
    /** The chapter it is on, the ones that are done, and the server's step, once the kiosk has an owner. */
    current,
    done,
    step,
    isOwned: registered,
    wifiChapter: { wifi, recheck: recheckWifi, hasCamera: hasKioskCamera, scanned, setScanned, setIsScanDialogOpen },
    /** The address in the QR code for their phone, and the sign-in that phone was sent to Spotify with. */
    address,
    signIn: status?.spotify_sign_in,
    isPairingUnfinished,
    /** Account's code shows again on a setup gone through again from Spotify, until `leaveAccount`. */
    isBackOnAccount,
    leaveAccount: useCallback(() => setIsScanningAgain(false), []),
    person,
    isPhonePaired: phonePaired || step === 'done',
    markPaired,
    /** Done was tapped: tells the server, and opens the app. */
    finish,
    /** A kept setup is being put back, with nothing for anyone to do. */
    isRestoringPage,
    /** There is nothing to do but wait for the server or the kiosk. */
    isWaiting: isAsking || isLeaving,
    isLeaving,
    /** The setup as countdown-server follows it. */
    following
  };
}
