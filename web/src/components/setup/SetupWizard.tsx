import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AudioLines, LoaderCircle } from 'lucide-react';
import type { SetupStep, SpotifySignIn as ServerSignIn } from 'countdown-api';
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
import { useSetupSignIn } from '../../hooks/usePhoneSignIn';
import { useScreenSleep } from '../../hooks/useScreenSleep';
import { useSetupStatus } from '../../hooks/useSetupStatus';
import { useSignInWindow } from '../../hooks/useSignInWindow';
import { useSoloistKeyWindow } from '../../hooks/useSoloistKeyWindow';
import { useSoloistSignIn } from '../../hooks/useSoloistSignIn';
import { useLanguage } from '../../i18n/language';
import { useT } from '../../i18n/translate';
import { peopleOnKiosk } from '../../spotify/auth';
import { getClaudeSetup } from '../../utils/claudeSetup';
import { finishKioskSetup, isKiosk } from '../../utils/kiosk';
import { hasCamera } from '../../utils/kioskCamera';
import { joinWifi } from '../../utils/kioskWifi';
import { closeWindow } from '../../utils/kioskWindow';
import type { WindowPage } from '../../utils/kioskWindow';
import { loadThemeColour } from '../../utils/themeColour';
import QrCode from '../QrCode';
import { useWifi } from '../settings/wifi';
import type { WifiState } from '../settings/wifi';
import WifiJoinProgress from '../settings/WifiJoinProgress';
import WifiScanView from '../settings/WifiScanView';
import type { ReadNetwork } from '../settings/WifiScanView';
import WifiSettings from '../settings/WifiSettings';
import ClaudeGuide from './ClaudeGuide';
import { ChapterLayout, Complete, Presence, Waiting } from './chapters';
import type { Chapter } from './chapters';
import PickInSpotify from './PickInSpotify';
import ShareWifiCode from './ShareWifiCode';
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

const CHAPTERS = ['wifi', 'account', 'spotify', 'soloist', 'location', 'presence'] as const satisfies Chapter[];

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
interface ScannedNetwork {
  ssid: string;
  isConfirmed: boolean;
}

/** Stands in for a name in a line (the kiosk's, a network's), which is then set in bold where it stood. */
const DEVICE_MARK = '\u{E000}';

const reloadPage = () => location.reload();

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
 * Finishes the sign-in the server made for the phone from the challenge the kiosk reported (useSetupSignIn), once the
 * setup's status names it.
 */
function SpotifySignIn({ signIn }: Readonly<{ signIn: ServerSignIn | undefined }>) {
  // Claude's window is still on its own sign-in, which nobody needs any more.
  useSetupSignIn(signIn, () => void closeWindow().then(reloadPage));
  return null;
}

/**
 * A chapter done on the phone, which was sent on to it from the one before (Spotify, the Soloist key, Location): what
 * happens there (for Location, only to go back to the wizard there, as they left it for Spotify), and that the kiosk
 * is waiting (or `children`, what can be done here instead). The setup code is not shown again, as if it had to be
 * scanned again; it is behind a small line at the bottom, for whoever lost the page on their phone, and `children` stay
 * under it.
 */
function OnPhone({
  lead,
  address,
  children
}: Readonly<{ lead: string; address: string | null; children?: ReactNode }>) {
  const t = useT();
  const [isShowingCode, setIsShowingCode] = useState(false);
  const isCodeShown = isShowingCode && address !== null;
  return (
    <div className="setup-wizard-center">
      <p className="setup-wizard-lead">{lead}</p>
      {isCodeShown && <QrCode text={address} className="setup-wizard-code" label={t('pairing.code')} />}
      {children ?? (!isCodeShown && <LoaderCircle className="w-10 h-10 animate-spin text-accent" aria-hidden="true" />)}
      {!isShowingCode && (
        <button type="button" className="setup-wizard-other" onClick={() => setIsShowingCode(true)}>
          {t('setup.show_code')}
        </button>
      )}
    </div>
  );
}

/**
 * The Spotify chapter with Claude beside it: Spotify's own sign-in opens in a window over the setup (useSignInWindow), and
 * whoever closed it, or was refused by Spotify, can open it again. The phone still offers its own, and whichever is done
 * first ends the chapter. `onPage` hears what the window shows, for Claude to talk about, and `onCodeWanted` whether it
 * waits for the code Spotify sent.
 */
function SpotifyHere({
  address,
  onPage,
  onCodeWanted
}: Readonly<{
  address: string | null;
  onPage: (page: WindowPage) => void;
  onCodeWanted: (isWanted: boolean) => void;
}>) {
  const t = useT();
  const { page, error, isCodeWanted, open } = useSignInWindow(reloadPage);
  useEffect(() => {
    onCodeWanted(isCodeWanted);
  }, [isCodeWanted, onCodeWanted]);
  useEffect(() => {
    onPage(page);
  }, [page, onPage]);
  return (
    <>
      {error && page === 'closed' && (
        <p role="alert" className="settings-error status-danger">
          {error}
        </p>
      )}
      <OnPhone lead={t('setup.spotify_here')} address={address}>
        {page === 'closed' ? (
          <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={open}>
            {t('setup.spotify_open')}
          </button>
        ) : undefined}
      </OnPhone>
    </>
  );
}

/**
 * The Soloist chapter's key with Claude beside it: Spotify's page for it, in the window they signed in to Spotify in
 * (useSoloistKeyWindow). The kiosk saves the key as soon as it is there. The phone still takes one too.
 */
function SoloistKeyHere({ address, onPage }: Readonly<{ address: string | null; onPage: (page: WindowPage) => void }>) {
  const t = useT();
  const { page, hasFailed, open } = useSoloistKeyWindow();
  const problem = hasFailed ? t('setup.soloist_failed') : '';
  useEffect(() => {
    // The window hides the problem, so Claude is shown it as a page of its own.
    onPage(problem ? `${page} ${problem}` : page);
  }, [page, problem, onPage]);
  return (
    <>
      {problem && (
        <p role="alert" className="settings-error status-danger">
          {problem}
        </p>
      )}
      <OnPhone lead={t('setup.soloist_here')} address={address}>
        {page === 'closed' ? (
          <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={open}>
            {t('setup.soloist_open')}
          </button>
        ) : undefined}
      </OnPhone>
    </>
  );
}

/**
 * The Soloist chapter once the key is saved: Soloist signs in to the person's Spotify account the first time they pick
 * the kiosk in Spotify on their phone, by the kiosk's name (`device`), which the drawing shows.
 */
function SpotifyPick({ device }: Readonly<{ device: string }>) {
  const t = useT();
  const [before = '', after = ''] = t('setup.pick_in_spotify', { device: DEVICE_MARK }).split(DEVICE_MARK);
  return (
    <div className="setup-wizard-center setup-wizard-pick">
      <p className="setup-wizard-lead">
        {before}
        <b>{device}</b>
        {after}
      </p>
      <PickInSpotify device={device} />
    </div>
  );
}

/**
 * The Wi-Fi chapter on a kiosk with a camera: how a phone shows its network as a QR code (an iPhone's way in the
 * drawing and the lead, Android's in the line under it), then (once OK'd) what the camera sees until it has read a
 * code. The page then changes at once, so nobody keeps holding their phone up: a spinner while the kiosk joins that
 * network (`scanned`), which turns into a tick with the network's name, and setup goes on at Continue. A network it
 * could not join gets the kiosk's reason and Try again, back at the camera. Every other way to join one (Settings ›
 * Wi-Fi's page) is behind the line at the bottom, and from there on the chapter stays on that page.
 */
function WifiByCamera({
  wifi,
  scanned,
  onJoined,
  onRead,
  onFailed,
  onContinue,
  onScanSetup
}: Readonly<{
  wifi: WifiState;
  scanned: ScannedNetwork | null;
  onJoined: () => void;
  onRead: (ssid: string) => void;
  onFailed: () => void;
  onContinue: () => void;
  /** Whether the other page's Scan Wi-Fi code dialog is open, which says how its own join went before the chapter ends. */
  onScanSetup: (isActive: boolean) => void;
}>) {
  const t = useT();
  const language = useLanguage();
  const [step, setStep] = useState<'show' | 'scan' | 'other'>('show');
  const [joining, setJoining] = useState<{ isJoined: boolean; error?: string }>({ isJoined: false });
  // Continue is tapped; the Pi may still be getting its address.
  if (scanned?.isConfirmed) return <Waiting />;
  if (scanned) {
    return (
      <div className="setup-wizard-center">
        <WifiJoinProgress
          ssid={scanned.ssid}
          isJoined={joining.isJoined}
          error={joining.error}
          onContinue={onContinue}
          onRetry={onFailed}
        />
      </div>
    );
  }
  if (step === 'other') return <WifiSettings wifi={wifi} onJoined={onJoined} onScanSetup={onScanSetup} />;
  const join = async (network: ReadNetwork) => {
    onRead(network.ssid);
    setJoining({ isJoined: false });
    const result = await joinWifi(network, language);
    if (result.ok) {
      setJoining({ isJoined: true });
      onJoined();
    } else {
      setJoining({ isJoined: false, error: result.error ?? t('wifi.unreachable') });
    }
  };
  return (
    <div className="setup-wizard-center setup-wizard-wifi">
      <p className="setup-wizard-lead">
        {t(step === 'show' ? 'setup.wifi_show' : 'setup.wifi_hold')}
        {step === 'show' && <span className="setup-wizard-aside">{t('setup.wifi_show_android')}</span>}
      </p>
      {step === 'show' ? (
        <>
          <ShareWifiCode />
          <button
            type="button"
            className="button search-dialog-confirm setup-wizard-button"
            onClick={() => setStep('scan')}
          >
            {t('common.ok')}
          </button>
        </>
      ) : (
        <div className="setup-wizard-camera">
          <WifiScanView onRead={network => void join(network)} />
        </div>
      )}
      <button type="button" className="setup-wizard-other" onClick={() => setStep('other')}>
        {t('setup.wifi_other')}
      </button>
    </div>
  );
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
 * A new kiosk's first-time setup, over the whole app, laid out like Settings: the chapters down the left, each ticked
 * once it is done, and the current one on the right. It can't be left half done.
 *
 * - Wi-Fi: on a kiosk with a camera, showing it the QR code a phone shares its network with; otherwise, or from the
 *   line under that, every way to join a network (Settings › Wi-Fi's page). It moves on once the Pi is on one.
 *   Setup comes back to it if the kiosk loses its network before Presence.
 * - Account, Spotify, Soloist and Location share one QR code, of countdown-server's pairing page. The owner scans it
 *   once, on Account; the others only say what happens on the phone, with the code behind a line for whoever lost the
 *   page (OnPhone). Their phone then goes through all of them: signing in to Countdown makes the kiosk theirs, then
 *   Spotify signs them in, then they save the kiosk's one Soloist key (skipped when it has one), then they say where
 *   the kiosk is. Account is done once the kiosk has its OAuth client from the server (useRegistration); while that
 *   can't be had, a line under the lead says pairing couldn't be finished, and the kiosk keeps trying.
 * - Soloist has a second page: the key only starts it, and it signs in to their Spotify account the first time they
 *   pick the kiosk in Spotify's device list on their phone.
 * - Location is done on the phone alone, which knows where it is: the postcode, which sets the notice board and the
 *   weather, and the stops near it for the Countdown, or Skip, which leaves all of it for Settings.
 * - Presence: the phone is paired over Bluetooth, the scan starting only once they have Bluetooth open and tap OK.
 *
 * The kiosk and the phone show the same step, because both ask countdown-server where the setup stands
 * (useSetupStatus): once someone owns the kiosk, the chapter is the server's step, and the kiosk tells the server what
 * only it knows (that it has the first person's Spotify sign-in, what its Soloist is called and that it has signed in,
 * that the phone is paired, that Done was tapped). On Spotify the server makes the sign-in itself, from the challenge
 * the kiosk reported when it registered, and the kiosk finishes it with the verifier it kept (useSetupSignIn), then
 * tells the server, which is what moves the step on. Wi-Fi stays the kiosk's own business, as the phone has no part in
 * it.
 *
 * Pairing and signing in reload the page, so every chapter's state is read from what the kiosk keeps and what the
 * server says. Done marks the setup finished and opens the app.
 *
 * A Pi moved from stable to beta, set up on production already, has less to do on the dev server: no welcome, its
 * people's Spotify sign-in and phone are there from production (setupStart says so), and once it is paired here its
 * production config is copied to it (seedConfigFromProduction) while the Soloist key is saved on the phone. Location
 * then has nothing left to ask, so the setup finishes there, Presence and all, and the app opens with that config.
 *
 * Holding the logo for two seconds, on the welcome or any chapter, puts back a setup kept for testing (useRestore), and
 * does nothing without one.
 */
export default function SetupWizard({
  onFinished = reloadPage,
  onRestored = reloadPage
}: Readonly<{ onFinished?: () => void; onRestored?: () => void }>) {
  const t = useT();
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
  // Claude beside the chapters after Wi-Fi, when the debug console says so (ClaudeGuide).
  const [isClaudeSetup] = useState(() => isKiosk() && getClaudeSetup());
  const [windowPage, setWindowPage] = useState<WindowPage>('closed');
  const [isCodeWanted, setIsCodeWanted] = useState(false);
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
  const { status, report } = useSetupStatus(wifiDone);
  const step = registered ? status?.step : undefined;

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
  if (firstStep === undefined && step !== undefined) setFirstStep(step);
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
    if (!registered || (!soloistSignedIn && !phonePaired)) return;
    void report({
      soloist_device: BRAND_NAME,
      ...(soloistSignedIn && { soloist_signed_in: true }),
      ...(phonePaired && { phone_paired: true })
    });
  }, [registered, soloistSignedIn, phonePaired, report]);

  // Whether the first person signs in to Spotify here: their phone, which goes to Spotify itself otherwise, then asks for
  // their email and code for it (useSignInWindow). Said before they pair, as the phone reads it right after.
  const isModeUnsaid = status !== undefined && (status.spotify_on_screen ?? false) !== isClaudeSetup;
  useEffect(() => {
    if (isModeUnsaid) void report({ spotify_on_screen: isClaudeSetup });
  }, [isModeUnsaid, isClaudeSetup, report]);

  // The window the sign-in and the key are made in has no more to do, whichever way the setup got past them.
  const isPastWindow = isClaudeSetup && step !== undefined && step !== 'spotify' && step !== 'soloist_key';
  useEffect(() => {
    if (isPastWindow) void closeWindow();
  }, [isPastWindow]);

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
  const onDone = () => void finish();
  // Moved from production, Location and Presence were done there, and production's config is copied: the setup is
  // finished once the phone gets to Location and the copy is made.
  const isFinishingFromProduction = fromProduction && !isRestoring && current === 'location';
  const hasAutoFinishedRef = useRef(false);
  useEffect(() => {
    if (!isFinishingFromProduction || isSeeding || hasAutoFinishedRef.current) return;
    hasAutoFinishedRef.current = true;
    void finish();
  }, [isFinishingFromProduction, isSeeding, finish]);

  // A kept setup is put back, and this kiosk is linked with someone signed in: the kept config is saved to its device,
  // over all but a place this run has set, and the setup ends there, whatever was left of it.
  const isEndingRestore = isRestoring && !wasDone && firstStep !== undefined && person !== undefined;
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

  const isWaiting = isAsking || wasDone || isRestarting || isFinishingFromProduction;
  // Someone signed in here already only waits for the server to move the setup on.
  const isSigningInHere = isClaudeSetup && current === 'spotify' && person === undefined;
  // The key is made in the window the sign-in was in (useSoloistKeyWindow).
  const isMakingKeyHere = isClaudeSetup && step === 'soloist_key';
  const hasWindow = isSigningInHere || isMakingKeyHere;
  let page: ReactNode;
  if (isRestoringPage) {
    page = <Waiting lead={t('setup.restoring')} />;
  } else if (current === 'wifi' && hasKioskCamera === undefined) {
    page = <Waiting />;
  } else if (current === 'wifi') {
    page = hasKioskCamera ? (
      <WifiByCamera
        wifi={wifi}
        scanned={scanned}
        onJoined={recheckWifi}
        onRead={ssid => setScanned({ ssid, isConfirmed: false })}
        onFailed={() => setScanned(null)}
        onContinue={() => setScanned(joined => joined && { ...joined, isConfirmed: true })}
        onScanSetup={setIsScanDialogOpen}
      />
    ) : (
      <WifiSettings wifi={wifi} onJoined={recheckWifi} />
    );
  } else if (isWaiting) {
    page = <Waiting />;
  } else if (current === 'location') {
    // They picked the kiosk in Spotify, so the phone is in Spotify's app, not the wizard, which says Soloist is signed in
    // and goes on to Location from there.
    page = <OnPhone lead={t('setup.return_to_phone')} address={address} />;
  } else if (current === 'presence' && person) {
    page = <Presence person={person} isPaired={phonePaired || step === 'done'} onPaired={markPaired} onDone={onDone} />;
  } else if (current === 'presence') {
    // Nobody is signed in on this kiosk to pair a phone for (its storage was cleared since): there is only Done left.
    page = <Complete person={undefined} onDone={onDone} />;
  } else if (current === 'soloist' && step === 'soloist_sign_in') {
    page = <SpotifyPick device={BRAND_NAME} />;
  } else if (current === 'account') {
    page = (
      <div className="setup-wizard-center">
        <p className="setup-wizard-lead">
          {t('setup.scan')}
          {isPairingUnfinished && <span className="setup-wizard-aside">{t('setup.pairing_unfinished')}</span>}
        </p>
        {address ? (
          <QrCode text={address} className="setup-wizard-code" label={t('pairing.code')} />
        ) : (
          <LoaderCircle className="w-10 h-10 animate-spin text-accent" aria-hidden="true" />
        )}
        {isBackOnAccount && (
          <button
            type="button"
            className="button search-dialog-confirm setup-wizard-button"
            onClick={() => setIsScanningAgain(false)}
          >
            {t('common.continue')}
          </button>
        )}
      </div>
    );
  } else {
    page = (
      <>
        {current === 'spotify' && <SpotifySignIn signIn={status?.spotify_sign_in} />}
        {isSigningInHere && <SpotifyHere address={address} onPage={setWindowPage} onCodeWanted={setIsCodeWanted} />}
        {isMakingKeyHere && <SoloistKeyHere address={address} onPage={setWindowPage} />}
        {!hasWindow && (
          <OnPhone lead={t(current === 'soloist' ? 'setup.soloist' : 'setup.spotify_on_phone')} address={address} />
        )}
      </>
    );
  }

  if (isWelcoming && !isBeginning) {
    return (
      <div className="tablet-container" data-colour={loadThemeColour()}>
        <main className="app-modal-panel setup-welcome select-none" aria-label={t('setup.welcome')}>
          <div className="setup-welcome-logo" aria-hidden="true" {...hold}>
            <span className="setup-wizard-mark setup-welcome-mark">
              <AudioLines className="lucide" />
            </span>
            <span className="setup-wizard-name setup-welcome-name">{BRAND_NAME}.</span>
          </div>
          <h1 className="setup-welcome-title">{t('setup.welcome')}</h1>
          <p className="setup-welcome-text">{t('setup.welcome_text')}</p>
          <button
            type="button"
            className="button search-dialog-confirm setup-wizard-button"
            onClick={() => setIsWelcoming(false)}
          >
            {t('setup.start')}
          </button>
        </main>
      </div>
    );
  }

  // Claude needs the network, and has nothing to add to joining one.
  const isGuided = isClaudeSetup && !isBeginning && !isRestoring && current !== 'wifi';
  // What Claude is shown again each time it changes: the setup's page, and the one in the window over it. He has nothing to
  // say while there is only a wait, or while the window opens.
  const isOpening = hasWindow && windowPage === 'opening';
  const shownInWindow = hasWindow && windowPage !== 'closed' ? ` ${windowPage}` : '';
  const scene = isWaiting || isOpening ? null : `${current} ${step ?? ''}${shownInWindow}`;

  return (
    <div className="tablet-container" data-colour={loadThemeColour()}>
      <main
        className={`app-modal-panel settings-panel setup-wizard text-left select-none${isGuided ? ' has-guide' : ''}`}
        aria-label={t('pairing.title')}
      >
        <ChapterLayout label={t('pairing.title')} chapters={CHAPTERS} current={current} done={done} brand={hold}>
          {page}
        </ChapterLayout>
        {isGuided && (
          <ClaudeGuide
            scene={scene}
            isNew={!registered}
            isBesideWindow={hasWindow && windowPage !== 'closed'}
            isCodeWanted={isSigningInHere && isCodeWanted}
          />
        )}
      </main>
    </div>
  );
}
