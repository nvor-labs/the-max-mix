import { useEffect, useState } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { MAX_CHIPS } from '../../../../shared/src/guide';
import { BRAND_NAME } from '../../brand';
import { useClaudeGuide } from '../../hooks/useClaudeGuide';
import { usePhonePairing } from '../../hooks/usePhonePairing';
import { useSignInWindow } from '../../hooks/useSignInWindow';
import { useSoloistKeyWindow } from '../../hooks/useSoloistKeyWindow';
import { useT } from '../../i18n/translate';
import type { Translate } from '../../i18n/translate';
import { closeWindow } from '../../utils/kioskWindow';
import type { WindowPage } from '../../utils/kioskWindow';
import { loadThemeColour } from '../../utils/themeColour';
import { Brand, Waiting } from './chapters';
import type { Chapter } from './chapters';
import GuidedScreen from './GuidedScreen';
import type { Stage } from './GuidedScreen';
import SpotifySignIn from './SpotifySignIn';
import { reloadPage, useFirstSetup } from './useFirstSetup';
import Welcome from './Welcome';
import WifiChapter from './WifiChapter';

type FirstSetup = ReturnType<typeof useFirstSetup>;

/** The window over the screen, which they sign in to Spotify and make the Soloist key in. */
interface SpotifyWindow {
  page: WindowPage;
  /** Whether it is in front of them: the key is first read with nothing shown. */
  isShown: boolean;
  /** What went wrong in it, for the guide to say. */
  problem: string | null;
  isCodeWanted: boolean;
  open: () => void;
  openLabel: string;
}

/** An answer to tap that the kiosk acts on itself. */
interface OwnAnswer {
  label: string;
  act: () => void;
}

/** What the setup shows at this moment, beside the guide. */
interface Moment {
  stage: Stage;
  answers: OwnAnswer[];
  /** What went wrong, which the screen only says to a screen reader, and so to the guide, who tells them. */
  problem: string | null;
}

const NOTHING: Moment = { stage: { kind: 'none' }, answers: [], problem: null };

type OnWindow = Readonly<{ onChange: (spotifyWindow: SpotifyWindow | null) => void }>;

/** Spotify's sign-in in the window, for as long as it is on the page (useSignInWindow). */
function SignInWindow({ onChange }: OnWindow) {
  const t = useT();
  const { page, error, isCodeWanted, open } = useSignInWindow(reloadPage);
  useEffect(() => {
    const isShown = page !== 'closed';
    onChange({
      page,
      isShown,
      problem: isShown ? null : error,
      isCodeWanted,
      open,
      openLabel: t('setup.spotify_open')
    });
    return () => onChange(null);
  }, [page, error, isCodeWanted, open, onChange, t]);
  return null;
}

/** The Soloist key in the same window, for as long as it is on the page (useSoloistKeyWindow). */
function SoloistKeyWindow({ onChange }: OnWindow) {
  const t = useT();
  const { page, hasFailed, isBackground, open } = useSoloistKeyWindow();
  useEffect(() => {
    onChange({
      page,
      isShown: page !== 'closed' && !isBackground,
      problem: hasFailed ? t('setup.soloist_failed') : null,
      isCodeWanted: false,
      open,
      openLabel: t('setup.soloist_open')
    });
    return () => onChange(null);
  }, [page, hasFailed, isBackground, open, onChange, t]);
  return null;
}

/** The setup's QR code, shown again on a chapter they do on their phone, or the answer that shows it. */
function useCodeAgain(chapter: Chapter, address: string | null, t: Translate): Moment {
  const [shownOn, setShownOn] = useState<Chapter | null>(null);
  return shownOn === chapter
    ? { ...NOTHING, stage: { kind: 'setup_code', address } }
    : { ...NOTHING, answers: [{ label: t('guided.show_code'), act: () => setShownOn(chapter) }] };
}

/** Pairing their phone, which starts once they have Bluetooth open on it. */
function usePairing({ current, person, isPhonePaired, markPaired }: FirstSetup, t: Translate): Moment {
  const [isLooking, setIsLooking] = useState(false);
  const isPairing = current === 'presence' && person !== undefined && !isPhonePaired;
  const { pairing, error, pick, retry } = usePhonePairing(person?.spotifyId ?? '', isLooking && isPairing);
  const isPaired = pairing.state === 'paired';
  useEffect(() => {
    if (isPaired) markPaired();
  }, [isPaired, markPaired]);
  // With nobody signed in on the kiosk to pair a phone for (its storage was cleared since), there is only Done left.
  if (!isPairing) return { ...NOTHING, stage: { kind: 'complete' } };
  if (error) return { ...NOTHING, answers: [{ label: t('common.try_again'), act: retry }], problem: error };
  if (!isLooking) {
    return { ...NOTHING, answers: [{ label: t('guided.bluetooth_open'), act: () => setIsLooking(true) }] };
  }
  const stage: Stage =
    pairing.state === 'pairing'
      ? { kind: 'pairing', name: pairing.name, code: pairing.code }
      : { kind: 'phones', pairing, onPick: pick };
  return { ...NOTHING, stage };
}

/** Spotify's window in front of them, with number keys for its code when they ask for them; null while it is not. */
function useWindowMoment(spotifyWindow: SpotifyWindow | null, t: Translate): Moment | null {
  const [isPadOpen, setIsPadOpen] = useState(false);
  if (!spotifyWindow?.isShown) return null;
  const { isCodeWanted, problem } = spotifyWindow;
  if (!isCodeWanted) return { stage: { kind: 'window' }, answers: [], problem };
  return isPadOpen
    ? { stage: { kind: 'number_pad' }, answers: [], problem }
    : {
        stage: { kind: 'window' },
        answers: [{ label: t('setup.code_open'), act: () => setIsPadOpen(true) }],
        problem
      };
}

/** What the setup shows on the chapter it is on. */
function useMoment(setup: FirstSetup, spotifyWindow: SpotifyWindow | null): Moment {
  const t = useT();
  const { current, step, address } = setup;
  const codeAgain = useCodeAgain(current, address, t);
  const pairing = usePairing(setup, t);
  const inWindow = useWindowMoment(spotifyWindow, t);
  if (setup.isWaiting) return NOTHING;
  if (current === 'account') {
    return {
      stage: { kind: 'setup_code', address },
      answers: setup.isBackOnAccount ? [{ label: t('common.continue'), act: setup.leaveAccount }] : [],
      problem: setup.isPairingUnfinished ? t('setup.pairing_unfinished') : null
    };
  }
  if (current === 'presence') return pairing;
  if (step === 'soloist_sign_in') return { ...NOTHING, stage: { kind: 'pick_in_spotify', device: BRAND_NAME } };
  if (inWindow) return inWindow;
  if (spotifyWindow?.page !== 'closed') return codeAgain;
  const { open, openLabel, problem } = spotifyWindow;
  return { ...codeAgain, answers: [{ label: openLabel, act: open }, ...codeAgain.answers], problem };
}

/**
 * The setup once the kiosk is on a network: the guide (useClaudeGuide) says what to do on each page, and is shown the
 * screen again each time what it shows changes.
 */
function Guide({ setup }: Readonly<{ setup: FirstSetup }>) {
  const t = useT();
  const { current, step, isWaiting } = setup;
  const [spotifyWindow, setSpotifyWindow] = useState<SpotifyWindow | null>(null);
  // Someone signed in here already only waits for the server to move the setup on.
  const isSigningIn = !isWaiting && current === 'spotify' && setup.person === undefined;
  const isMakingKey = !isWaiting && step === 'soloist_key';
  // The window has no more to do, whichever way the setup got past it.
  const isPastWindow = step !== undefined && step !== 'spotify' && step !== 'soloist_key';
  useEffect(() => {
    if (isPastWindow) void closeWindow();
  }, [isPastWindow]);

  const { stage, answers, problem } = useMoment(setup, spotifyWindow);
  // There is nothing to say while there is only a wait, or while the window opens or the key is read.
  const isOpening = (isSigningIn || isMakingKey) && (spotifyWindow?.page ?? 'opening') === 'opening';
  // The number keys are over the same page of the window, which the guide has talked about.
  const shown = stage.kind === 'number_pad' ? 'window' : stage.kind;
  const scene = [current, step, shown, spotifyWindow?.page, problem].filter(Boolean).join(' ');
  const { reply, state, answer, wake } = useClaudeGuide(isWaiting || isOpening ? null : scene, !setup.isOwned);
  const talking = !isWaiting && state === 'talking' ? reply : null;
  const chips = [...new Set([...answers.map(own => own.label), ...(talking?.chips ?? [])])].slice(0, MAX_CHIPS);
  const chapterName = t(`setup.chapter_${current}`);
  const title = `${t('pairing.title')}: ${chapterName}`;

  return (
    <main className="select-none" aria-label={stage.kind === 'complete' ? t('setup.complete') : title}>
      {!isWaiting && current === 'spotify' && <SpotifySignIn signIn={setup.signIn} />}
      {isSigningIn && <SignInWindow onChange={setSpotifyWindow} />}
      {isMakingKey && <SoloistKeyWindow onChange={setSpotifyWindow} />}
      {problem && (
        <p role="alert" className="sr-only">
          {problem}
        </p>
      )}
      <GuidedScreen
        say={talking?.say ?? null}
        chips={chips}
        mood={isWaiting ? 'thinking' : state}
        stage={stage}
        isUnreachable={!isWaiting && state === 'asleep'}
        onAnswer={said => {
          const own = answers.find(({ label }) => label === said);
          if (own) own.act();
          else answer(said);
        }}
        onRetry={wake}
        onDone={() => void setup.finish()}
      />
    </main>
  );
}

/** A page with no guide on it, which has no network to talk over yet: the kiosk's name over what the page shows. */
function Alone({ brand, children }: Readonly<{ brand: HTMLAttributes<HTMLDivElement>; children: ReactNode }>) {
  const t = useT();
  return (
    <main
      className="app-modal-panel settings-panel setup-wizard guided-alone text-left select-none"
      aria-label={t('pairing.title')}
    >
      <Brand {...brand} />
      <div className="settings-content-body setup-wizard-body">{children}</div>
    </main>
  );
}

/**
 * The first-time setup that Claude runs, on a kiosk whose debug console has **Set up with Claude** on: the same setup as
 * SetupWizard's (useFirstSetup), with no chapters down the side and no instructions on the page. From the moment the
 * kiosk is on a network there is only the guide, and the one thing that is open (GuidedScreen).
 */
export default function GuidedWizard({
  onFinished = reloadPage,
  onRestored = reloadPage
}: Readonly<{ onFinished?: () => void; onRestored?: () => void }>) {
  const t = useT();
  const setup = useFirstSetup({ onFinished, onRestored, isSpotifyOnScreen: true });
  if (setup.isWelcoming) return <Welcome brand={setup.hold} onStart={setup.endWelcome} />;
  let page = <Guide setup={setup} />;
  if (setup.isRestoringPage) {
    page = (
      <Alone brand={setup.hold}>
        <Waiting lead={t('setup.restoring')} />
      </Alone>
    );
  } else if (setup.current === 'wifi') {
    page = (
      <Alone brand={setup.hold}>
        <WifiChapter {...setup.wifiChapter} />
      </Alone>
    );
  }
  return (
    <div className="tablet-container" data-colour={loadThemeColour()}>
      {page}
    </div>
  );
}
