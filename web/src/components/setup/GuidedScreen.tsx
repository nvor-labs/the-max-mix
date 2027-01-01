import { useId, useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent } from 'react';
import { LoaderCircle, SendHorizontal } from 'lucide-react';
import { GUIDE_NAME } from '../../../../shared/src/guide';
import { useOnScreenKeyboard } from '../../hooks/useOnScreenKeyboard';
import { useT } from '../../i18n/translate';
import type { PairingStatus } from '../../utils/bluetoothMonitor';
import PhonePairingView, { PairingCode } from '../PhonePairingView';
import QrCode from '../QrCode';
import CodePad from './CodePad';
import GuidedCharacter from './GuidedCharacter';
import type { Mood } from './GuidedCharacter';
import PickInSpotify from './PickInSpotify';

/** The one thing that is open beside the guide, or none. */
export type Stage =
  | { kind: 'none' }
  | { kind: 'setup_code'; address: string | null }
  /** Spotify's own window is over the screen. */
  | { kind: 'window' }
  | { kind: 'number_pad' }
  | { kind: 'pick_in_spotify'; device: string }
  /** The phones the Pi hears, to tap, for as long as the guide can't ask about one by its name. */
  | { kind: 'phones'; pairing: PairingStatus; onPick: (address: string, name: string) => void }
  | { kind: 'pairing'; name: string; code: number | null }
  | { kind: 'complete' };

export interface GuidedScreenProps {
  /** What the guide says, or null until there is something. */
  say: string | null;
  chips: readonly string[];
  mood: Mood;
  stage: Stage;
  isUnreachable: boolean;
  /** An answer that was tapped, or what was typed. */
  onAnswer: (said: string) => void;
  onRetry: () => void;
  /** The button on `complete`. */
  onDone: () => void;
}

/** What is open, with no words of its own: the guide says what to do with it. */
function StageView({ stage }: Readonly<{ stage: Stage }>) {
  const t = useT();
  let content: ReactNode;
  switch (stage.kind) {
    case 'setup_code': {
      content = stage.address ? (
        <QrCode text={stage.address} className="setup-wizard-code" label={t('pairing.code')} />
      ) : (
        <LoaderCircle className="w-10 h-10 animate-spin text-accent" aria-hidden="true" />
      );
      break;
    }
    case 'number_pad': {
      content = <CodePad />;
      break;
    }
    case 'pick_in_spotify': {
      content = (
        <div role="img" aria-label={t('guided.pick', { device: stage.device })}>
          <PickInSpotify device={stage.device} />
        </div>
      );
      break;
    }
    case 'phones': {
      content = (
        <div className="setup-wizard-presence">
          <PhonePairingView pairing={stage.pairing} onPick={stage.onPick} />
        </div>
      );
      break;
    }
    case 'pairing': {
      content = (
        <>
          <p className="guided-phone">{stage.name}</p>
          <PairingCode code={stage.code} isConfirmed={false} />
        </>
      );
      break;
    }
    default: {
      return null;
    }
  }
  return <div className="guided-stage">{content}</div>;
}

/** The box to type to the guide in, which the kiosk's own keyboard types in. */
function TalkBox({ onSend }: Readonly<{ onSend: (said: string) => void }>) {
  const t = useT();
  const id = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  useOnScreenKeyboard(fieldRef, { focus: false });
  const said = text.trim();
  const send = (event: SyntheticEvent) => {
    event.preventDefault();
    if (!said) return;
    setText('');
    // Puts the keyboard away, for the answer to come.
    fieldRef.current?.blur();
    onSend(said);
  };
  return (
    <form className="guided-box" onSubmit={send}>
      <label htmlFor={id}>{t('guided.box', { name: GUIDE_NAME })}</label>
      <input
        ref={fieldRef}
        id={id}
        type="text"
        value={text}
        onChange={event => setText(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        className="music-search border"
      />
      <button
        type="submit"
        className="button search-dialog-confirm"
        aria-label={t('guided.send')}
        disabled={!said}
        // The box keeps the focus until it is sent: the screen moves as the keyboard goes, from under the finger.
        onPointerDown={event => event.preventDefault()}
      >
        <SendHorizontal aria-hidden="true" />
      </button>
    </form>
  );
}

/**
 * The guided setup's whole screen: the guide, what it says in a bubble, up to three answers to tap, a box to type to it
 * in, and the one thing that is open (`stage`). It only draws what it is given.
 *
 * - Beside Spotify's window it keeps to the right of the screen, with the guide, the words and the answers in the upper
 *   half, as the window's keyboard covers the lower one. The number keys go over them.
 * - While the box is typed in, only the words and the box are left above the keyboard. What is open comes back as the
 *   keyboard goes.
 * - At the end there is one button, even when the guide can't be reached.
 */
export default function GuidedScreen({
  say,
  chips,
  mood,
  stage,
  isUnreachable,
  onAnswer,
  onRetry,
  onDone
}: Readonly<GuidedScreenProps>) {
  const t = useT();
  const isOver = stage.kind === 'complete';
  const isLost = isUnreachable && !isOver;
  const isBesideWindow = stage.kind === 'window' || stage.kind === 'number_pad';
  // No box beside Spotify's window: the app's keyboard, which types in it, is across the foot of the app's own page, so
  // the window would be over two thirds of its keys. The window's keyboard can only type in the window.
  const hasBox = !isLost && !isOver && !isBesideWindow;
  let words = say;
  if (isUnreachable) words = isOver ? t('setup.complete') : t('guided.unreachable', { name: GUIDE_NAME });
  return (
    <div className={`guided-screen${isBesideWindow ? ' is-beside-window' : ''}`} data-stage={stage.kind}>
      <StageView stage={stage} />
      <aside className="guided-talk" aria-label={GUIDE_NAME}>
        <div className="guided-words">
          <div className="guided-bubble" role="status" aria-busy={words === null}>
            {words === null ? (
              <span className="guided-dots" role="img" aria-label={t('guided.thinking', { name: GUIDE_NAME })}>
                <i />
                <i />
                <i />
              </span>
            ) : (
              <p>{words}</p>
            )}
          </div>
          {isLost && (
            <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={onRetry}>
              {t('common.try_again')}
            </button>
          )}
          {isOver && (
            <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={onDone}>
              {t('common.done')}
            </button>
          )}
          {!isLost && !isOver && chips.length > 0 && (
            <div className="guided-answers">
              {chips.map(chip => (
                <button key={chip} type="button" onClick={() => onAnswer(chip)}>
                  {chip}
                </button>
              ))}
            </div>
          )}
        </div>
        <GuidedCharacter mood={mood} />
        {hasBox && <TalkBox onSend={onAnswer} />}
      </aside>
    </div>
  );
}
