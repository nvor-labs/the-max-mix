import { useEffect, useState } from 'react';
import { Bug, Eraser, RotateCw, X } from 'lucide-react';
import { appVersion } from '../config/runtimeConfig';
import { forgetDeviceConfig } from '../countdown/config';
import { deviceCredentials, forgetRegistration, resetOAuthClient } from '../countdown/registration';
import { forgetActivePerson } from '../spotify/auth';
import { setPollSpotify } from '../spotify/polling';
import { useSpotifyPolling } from '../hooks/useSpotifyPolling';
import { forgetOnPi } from '../utils/forgetOnPi';
import { factoryReset, isKiosk, tailscaleState } from '../utils/kiosk';
import type { TailscaleState } from '../utils/kiosk';
import { useT } from '../i18n/translate';
import BluetoothDebug from './BluetoothDebug';
import ConfirmButton from './ConfirmButton';
import DebugLog from './debug/DebugLog';
import { DebugCheckbox, DebugReadings, DebugSection } from './debug/DebugParts';
import type { DebugReading } from './debug/DebugParts';
import DebugSetup from './debug/DebugSetup';
import { useBluetoothReport } from './debug/useBluetoothReport';
import Modal from './Modal';

/** What the app knows of its own state, by the section that shows it. */
export interface DebugStatus {
  system: readonly DebugReading[];
  playback: readonly DebugReading[];
}

/** Whether the Pi is on the owner's tailnet, asked once as the console opens on the kiosk; null off it. */
function useTailscaleState(): TailscaleState | null {
  const [state, setState] = useState<TailscaleState | null>(() => (isKiosk() ? 'unknown' : null));
  useEffect(() => {
    if (!isKiosk()) return;
    const controller = new AbortController();
    void tailscaleState(controller.signal).then(answer => {
      if (!controller.signal.aborted) setState(answer);
    });
    return () => controller.abort();
  }, []);
  return state;
}

/** The browser and its version, or all it says of itself when that isn't Chrome. */
const browserName = (userAgent: string) => /Chrome\/[\d.]+/.exec(userAgent)?.[0].replace('/', ' ') ?? userAgent;

/** The app, the screen and the Pi. */
function SystemSection({ readings }: Readonly<{ readings: readonly DebugReading[] }>) {
  const t = useT();
  const tailscale = useTailscaleState();
  return (
    <DebugSection id="debug-system-title" title="System">
      <DebugReadings
        readings={[
          ['Version', appVersion()],
          ...readings,
          ...(tailscale ? ([[t('debug.tailscale'), t(`debug.tailscale.${tailscale}`)]] as const) : []),
          ['Device ID', deviceCredentials()?.deviceId ?? 'Not registered'],
          ['Browser', browserName(navigator.userAgent)]
        ]}
      />
    </DebugSection>
  );
}

/**
 * What plays and where, and whether the app reads Spotify on a timer to keep up with changes made elsewhere: unticked,
 * playback is read when the page opens and after each button press only, which is the way to stop the calls when
 * something makes too many of them.
 */
function PlaybackSection({ readings }: Readonly<{ readings: readonly DebugReading[] }>) {
  const { enabled: isPolling, quotaExceeded } = useSpotifyPolling();
  return (
    <DebugSection id="debug-playback-title" title="Playback">
      <DebugReadings readings={readings} />
      <DebugCheckbox label="Poll Spotify for updates" isOn={isPolling} onChange={setPollSpotify} />
      {quotaExceeded && (
        <p className="debug-alert">Stopped: Spotify’s quota is used up. Restart the app to poll again.</p>
      )}
    </DebugSection>
  );
}

function DebugConsolePanel({
  onClose,
  status,
  onReload,
  onNewDevice,
  onFactoryReset
}: Readonly<{
  onClose: () => void;
  status: DebugStatus;
  onReload: () => void;
  onNewDevice: () => void;
  onFactoryReset: () => void;
}>) {
  const onKiosk = isKiosk();
  const bluetooth = useBluetoothReport(onKiosk);
  return (
    <Modal labelledBy="debug-console-title" onClose={onClose} className="debug-console">
      <header className="debug-console-header">
        <Bug size={20} aria-hidden="true" />
        <h2 id="debug-console-title">Debug console</h2>
        <button
          type="button"
          data-modal-autofocus
          onClick={onClose}
          aria-label="Close debug console"
          className="debug-console-close"
        >
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <div className="debug-console-body">
        <div className="debug-state">
          <div className="debug-state-pair">
            <SystemSection readings={status.system} />
            <PlaybackSection readings={status.playback} />
          </div>
          {onKiosk && <BluetoothDebug {...bluetooth} />}
          {onKiosk && <DebugSetup onNewDevice={onNewDevice} onReload={onReload} />}
          <DebugSection
            id="debug-restart-title"
            title={onKiosk ? 'Restart and reset' : 'Restart'}
            actions={
              <>
                <button type="button" className="debug-button" onClick={onReload}>
                  <RotateCw size={16} aria-hidden="true" /> Reload page
                </button>
                {/* An image-based Pi logs out of Tailscale, wipes everything it keeps but its name and settings, and
                    reboots into its first start (kiosk-reset). */}
                {onKiosk && (
                  <ConfirmButton
                    label="Factory reset"
                    confirmLabel="Tap again to reset"
                    icon={<Eraser size={16} aria-hidden="true" />}
                    onConfirm={onFactoryReset}
                    className="debug-button"
                  />
                )}
              </>
            }
          />
        </div>
        <DebugLog bluetooth={bluetooth} onKiosk={onKiosk} />
      </div>
    </Modal>
  );
}

const reloadPage = () => location.reload();

/**
 * Forgets the kiosk's device ID, secret and config, and the active person, whose Spotify sign-in the setup would skip
 * otherwise; the other people stay. Has the Pi forget the OAuth client it keeps for that device, and that person's phone
 * and Soloist session, so the app starts again as a new screen to countdown-server. Resolves once the Pi has answered
 * (or hasn't in a few seconds): the page is loaded again after this, which would cut the requests off.
 */
async function forgetDevice(): Promise<void> {
  forgetRegistration();
  forgetDeviceConfig();
  const person = forgetActivePerson();
  await Promise.all([resetOAuthClient(), person && forgetOnPi(person)]);
}

/**
 * The app's state and its log side by side, full screen, opened by a hidden gesture on the kiosk. The state is on the
 * left in sections, each with what acts on it: the system and playback, and on the kiosk Bluetooth, the setup wizard and
 * the factory reset.
 */
export default function DebugConsole({
  isOpen,
  onClose,
  status,
  onReload = reloadPage,
  onFactoryReset
}: Readonly<{
  isOpen: boolean;
  onClose: () => void;
  status: DebugStatus;
  onReload?: () => void;
  onFactoryReset?: () => void;
}>) {
  return isOpen ? (
    <DebugConsolePanel
      onClose={onClose}
      status={status}
      onReload={onReload}
      onNewDevice={() => void forgetDevice().then(onReload)}
      onFactoryReset={onFactoryReset ?? (() => factoryReset())}
    />
  ) : null;
}
