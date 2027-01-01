import { useState } from 'react';
import { useLanguage } from '../../i18n/language';
import { useT } from '../../i18n/translate';
import { joinWifi } from '../../utils/kioskWifi';
import type { WifiState } from '../settings/wifi';
import WifiJoinProgress from '../settings/WifiJoinProgress';
import WifiScanView from '../settings/WifiScanView';
import type { ReadNetwork } from '../settings/WifiScanView';
import WifiSettings from '../settings/WifiSettings';
import { Waiting } from './chapters';
import ShareWifiCode from './ShareWifiCode';
import type { ScannedNetwork, SetupWifi } from './useFirstSetup';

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
 * The Wi-Fi chapter: by the camera on a kiosk that has one, every way to join a network (Settings › Wi-Fi's page) on one
 * that doesn't, and a wait until the Pi has said which it is.
 */
export default function WifiChapter({
  wifi,
  recheck,
  hasCamera,
  scanned,
  setScanned,
  setIsScanDialogOpen
}: Readonly<SetupWifi>) {
  if (hasCamera === undefined) return <Waiting />;
  return hasCamera ? (
    <WifiByCamera
      wifi={wifi}
      scanned={scanned}
      onJoined={recheck}
      onRead={ssid => setScanned({ ssid, isConfirmed: false })}
      onFailed={() => setScanned(null)}
      onContinue={() => setScanned(joined => joined && { ...joined, isConfirmed: true })}
      onScanSetup={setIsScanDialogOpen}
    />
  ) : (
    <WifiSettings wifi={wifi} onJoined={recheck} />
  );
}
