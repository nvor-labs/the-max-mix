import type { HTMLAttributes, ReactNode } from 'react';
import { MAX_CHIPS_BESIDE_WINDOW } from '../../../../shared/src/guide';
import { BRAND_NAME } from '../../brand';
import { forgetGuide } from '../../guide/memory';
import { useGuidedSetup } from '../../guide/useGuidedSetup';
import type { GuidedSetupState } from '../../guide/useGuidedSetup';
import { useT } from '../../i18n/translate';
import { loadThemeColour } from '../../utils/themeColour';
import { Brand, Waiting } from './chapters';
import GuidedScreen from './GuidedScreen';
import type { GuidedScreenProps, Stage } from './GuidedScreen';
import { reloadPage, useFirstSetup } from './useFirstSetup';
import Welcome from './Welcome';
import WifiChapter from './WifiChapter';

type FirstSetup = ReturnType<typeof useFirstSetup>;

/** What the screen shows of what is open. Listening for phones has nothing to see until one of them is being paired. */
function stageOf({ open, isWindowOpen, isCodeWanted, phoneSearch }: GuidedSetupState, address: string | null): Stage {
  if (isWindowOpen) return { kind: open === 'number_pad' && isCodeWanted ? 'number_pad' : 'window' };
  switch (open) {
    case 'setup_code': {
      return { kind: 'setup_code', address };
    }
    case 'pick': {
      return { kind: 'pick_in_spotify', device: BRAND_NAME };
    }
    case 'complete': {
      return { kind: 'complete' };
    }
    default: {
      const pairing = phoneSearch?.pairing;
      return pairing?.state === 'pairing'
        ? { kind: 'pairing', name: pairing.name, code: pairing.code }
        : { kind: 'none' };
    }
  }
}

/** What the guide says, or in its place, once it has left the setup at that too often, what is missing. */
function useWords({ talk, missing, say }: GuidedSetupState): Pick<GuidedScreenProps, 'say' | 'chips' | 'onAnswer'> {
  const t = useT();
  if (!talk.isStuck) return { say: talk.isAnswering ? null : talk.say, chips: talk.chips, onAnswer: say };
  const parts = missing.map(part => t(`guided.part_${part}`)).join(', ');
  return {
    say: parts ? t('guided.left', { parts }) : t('guided.left_nothing'),
    chips: [t('guided.carry_on')],
    onAnswer: say
  };
}

const MOODS = { idle: 'talking', working: 'talking', thinking: 'thinking', lost: 'asleep' } as const;

/** The setup once the kiosk is on a network: the guide talks them through it, with the one thing that is open. */
function Guide({ setup }: Readonly<{ setup: FirstSetup }>) {
  const t = useT();
  const guided = useGuidedSetup({
    isOwned: setup.isOwned,
    isPairingUnfinished: setup.isPairingUnfinished,
    setup: setup.following,
    reload: reloadPage
  });
  const words = useWords(guided);
  const { talk, open, isWindowOpen, retry, running } = guided;
  return (
    <main className="select-none" aria-label={t(open === 'complete' ? 'setup.complete' : 'pairing.title')}>
      {running}
      <GuidedScreen
        {...words}
        chips={isWindowOpen ? words.chips.slice(0, MAX_CHIPS_BESIDE_WINDOW) : words.chips}
        mood={words.say === null ? 'thinking' : MOODS[talk.phase]}
        stage={stageOf(guided, setup.address)}
        isUnreachable={talk.phase === 'lost'}
        onRetry={retry}
        onDone={() => {
          forgetGuide();
          void setup.finish();
        }}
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
 * SetupWizard's to begin and to end with (useFirstSetup), with no chapters in between: from the moment the kiosk is on a
 * network the guide decides what comes next (useGuidedSetup), and there is only the guide on the screen, and the one thing
 * that is open (GuidedScreen).
 */
export default function GuidedWizard({
  onFinished = reloadPage,
  onRestored = reloadPage
}: Readonly<{ onFinished?: () => void; onRestored?: () => void }>) {
  const t = useT();
  const setup = useFirstSetup({ onFinished, onRestored, isGuided: true });
  if (setup.isWelcoming) return <Welcome brand={setup.hold} onStart={setup.endWelcome} />;
  let page = <Guide setup={setup} />;
  if (setup.isLeaving) {
    page = (
      <Alone brand={setup.hold}>
        <Waiting />
      </Alone>
    );
  } else if (setup.isRestoringPage) {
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
