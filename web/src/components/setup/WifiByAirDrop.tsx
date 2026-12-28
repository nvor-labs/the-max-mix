import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useT } from '../../i18n/translate';
import { airdropStatus, readAirdropPicture, startAirdrop, stopAirdrop } from '../../utils/kioskAirdrop';
import type { AirdropPicture, AirdropStatus } from '../../utils/kioskAirdrop';
import type { ReadNetwork } from '../settings/WifiScanView';
import ShareWifiCode from './ShareWifiCode';

/** How often the kiosk is asked where its AirDrop window is. */
export const AIRDROP_POLL_MS = 1000;

/** Stands in for a name in a line, which is then set in bold where it stood. */
const NAME_MARK = '\u{E000}';

const REFUSALS = { 'not-wifi': 'setup.airdrop_not_wifi', unsupported: 'wifi.scan_unsupported' } as const;

function Marked({ line, name }: Readonly<{ line: string; name: string }>) {
  const [before = '', after = ''] = line.split(NAME_MARK);
  return (
    <>
      {before}
      <b>{name}</b>
      {after}
    </>
  );
}

/**
 * The kiosk's receive window while this is on the page: opened as it shows, ended as it goes. A picture with a network
 * the kiosk can join goes to `onNetwork`; any other is refused, and a new window opened for the next one.
 */
function useAirdropWindow(onNetwork: (network: ReadNetwork) => void) {
  const [status, setStatus] = useState<AirdropStatus>();
  const [refusal, setRefusal] = useState<Exclude<AirdropPicture['kind'], 'network'> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const onNetworkRef = useRef(onNetwork);
  useEffect(() => {
    onNetworkRef.current = onNetwork;
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Asked through a function, as the page may be left during any of the waits below.
    const isLeft = () => signal.aborted;
    const couldNotStart: AirdropStatus = { available: true, state: 'failed', reason: 'radio' };

    const open = async () => {
      const started = await startAirdrop();
      if (signal.aborted) return;
      setStatus(started ?? couldNotStart);
      if (started) timer = setTimeout(() => void look(), AIRDROP_POLL_MS);
    };

    /** Takes the picture of a `received` window. True once there is nothing more to ask of this window. */
    const take = async () => {
      const picture = await readAirdropPicture(signal);
      if (signal.aborted) return true;
      if (picture === undefined) return false;
      if (picture.kind === 'network') {
        onNetworkRef.current(picture.network);
        return true;
      }
      setRefusal(picture.kind);
      await stopAirdrop();
      if (!isLeft()) await open();
      return true;
    };

    const look = async () => {
      const answer = await airdropStatus(signal);
      if (signal.aborted) return;
      // No answer: the last one stands.
      if (answer) {
        setStatus(answer);
        if (answer.state === 'received' && (await take())) return;
        if (answer.state === 'failed' || answer.state === 'idle') return;
      }
      if (!isLeft()) timer = setTimeout(() => void look(), AIRDROP_POLL_MS);
    };

    void open();
    return () => {
      controller.abort();
      clearTimeout(timer);
      void stopAirdrop();
    };
  }, [attempt]);

  const retry = () => {
    setStatus(undefined);
    setRefusal(null);
    setAttempt(count => count + 1);
  };
  return { status, refusal, retry };
}

/** Under the drawing: what the kiosk is doing, or why its window ended and Try again. */
function WindowState({
  status,
  name,
  onRetry
}: Readonly<{ status: AirdropStatus | undefined; name: string; onRetry: () => void }>) {
  const t = useT();
  // `idle` is a window that ended without saying why.
  if (status?.state === 'failed' || status?.state === 'idle') {
    return (
      <>
        <p role="alert" className="settings-error status-danger">
          {t(status.reason === 'radio' ? 'setup.airdrop_radio' : 'setup.airdrop_timeout')}
        </p>
        <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={onRetry}>
          {t('common.try_again')}
        </button>
      </>
    );
  }
  return (
    <p className="setup-wizard-airdrop-state" role="status">
      <LoaderCircle className="animate-spin" aria-hidden="true" />
      <span>
        {status?.state === 'waiting' || status?.state === 'received' ? (
          <Marked line={t('setup.airdrop_waiting', { device: NAME_MARK })} name={name} />
        ) : (
          t('setup.airdrop_starting')
        )}
      </span>
    </p>
  );
}

/**
 * The Wi-Fi chapter's AirDrop page: the owner sends the kiosk a screenshot of their iPhone's Wi-Fi QR code. The kiosk
 * has no Wi-Fi while its window is open, so the window is open only while this page is. `name` is the kiosk's name in
 * the phone's AirDrop sheet, and `children` the lines to the other ways.
 */
export function AirDropPage({
  name,
  onNetwork,
  children
}: Readonly<{ name: string; onNetwork: (network: ReadNetwork) => void; children: ReactNode }>) {
  const t = useT();
  const { status, refusal, retry } = useAirdropWindow(onNetwork);
  const device = status?.name ?? name;
  return (
    <div className="setup-wizard-center setup-wizard-wifi">
      <p className="setup-wizard-lead">{t('setup.airdrop_show')}</p>
      {refusal !== null && (
        <p role="alert" className="settings-error status-danger">
          {t(REFUSALS[refusal])}
        </p>
      )}
      <ShareWifiCode sendTo={device} />
      <WindowState status={status} name={device} onRetry={retry} />
      {children}
    </div>
  );
}

/**
 * Before the kiosk joins a network it was sent: an AirDrop can come from the next room, so somebody at the screen says
 * yes first.
 */
export function AirDropConfirm({
  ssid,
  onJoin,
  onBack
}: Readonly<{ ssid: string; onJoin: () => void; onBack: () => void }>) {
  const t = useT();
  return (
    <div className="setup-wizard-center setup-wizard-wifi">
      <p className="setup-wizard-lead setup-wizard-airdrop-question">
        <Marked line={t('setup.airdrop_join', { ssid: NAME_MARK })} name={ssid} />
      </p>
      <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={onJoin}>
        {t('setup.airdrop_join_button')}
      </button>
      <button type="button" className="setup-wizard-other" onClick={onBack}>
        {t('common.back')}
      </button>
    </div>
  );
}
