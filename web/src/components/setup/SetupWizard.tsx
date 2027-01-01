import { useState } from 'react';
import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { BRAND_NAME } from '../../brand';
import { useT } from '../../i18n/translate';
import { loadThemeColour } from '../../utils/themeColour';
import QrCode from '../QrCode';
import { ChapterLayout, Complete, Presence, Waiting } from './chapters';
import PickInSpotify from './PickInSpotify';
import SpotifySignIn from './SpotifySignIn';
import { CHAPTERS, reloadPage, useFirstSetup } from './useFirstSetup';
import Welcome from './Welcome';
import WifiChapter from './WifiChapter';

export { FINISH_REPORT_MS, NETWORK_POLL_MS, RESTORE_HOLD_MS, RESTORE_LINK_MS, RESTORE_RETRY_MS } from './useFirstSetup';

/** Stands in for a name in a line (the kiosk's, a network's), which is then set in bold where it stood. */
const DEVICE_MARK = '\u{E000}';

/**
 * A chapter done on the phone, which was sent on to it from the one before (Spotify, the Soloist key, Location): what
 * happens there (for Location, only to go back to the wizard there, as they left it for Spotify), and that the kiosk
 * is waiting. The setup code is not shown again, as if it had to be scanned again; it is behind a small line at the
 * bottom, for whoever lost the page on their phone.
 */
function OnPhone({ lead, address }: Readonly<{ lead: string; address: string | null }>) {
  const t = useT();
  const [isShowingCode, setIsShowingCode] = useState(false);
  return (
    <div className="setup-wizard-center">
      <p className="setup-wizard-lead">{lead}</p>
      {isShowingCode && address !== null ? (
        <QrCode text={address} className="setup-wizard-code" label={t('pairing.code')} />
      ) : (
        <LoaderCircle className="w-10 h-10 animate-spin text-accent" aria-hidden="true" />
      )}
      {!isShowingCode && (
        <button type="button" className="setup-wizard-other" onClick={() => setIsShowingCode(true)}>
          {t('setup.show_code')}
        </button>
      )}
    </div>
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
  const setup = useFirstSetup({ onFinished, onRestored });
  const { current, step, address, person, hold } = setup;
  const onDone = () => void setup.finish();
  let page: ReactNode;
  if (setup.isRestoringPage) {
    page = <Waiting lead={t('setup.restoring')} />;
  } else if (current === 'wifi') {
    page = <WifiChapter {...setup.wifiChapter} />;
  } else if (setup.isWaiting) {
    page = <Waiting />;
  } else if (current === 'location') {
    // They picked the kiosk in Spotify, so the phone is in Spotify's app, not the wizard, which says Soloist is signed in
    // and goes on to Location from there.
    page = <OnPhone lead={t('setup.return_to_phone')} address={address} />;
  } else if (current === 'presence' && person) {
    page = <Presence person={person} isPaired={setup.isPhonePaired} onPaired={setup.markPaired} onDone={onDone} />;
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
          {setup.isPairingUnfinished && <span className="setup-wizard-aside">{t('setup.pairing_unfinished')}</span>}
        </p>
        {address ? (
          <QrCode text={address} className="setup-wizard-code" label={t('pairing.code')} />
        ) : (
          <LoaderCircle className="w-10 h-10 animate-spin text-accent" aria-hidden="true" />
        )}
        {setup.isBackOnAccount && (
          <button
            type="button"
            className="button search-dialog-confirm setup-wizard-button"
            onClick={setup.leaveAccount}
          >
            {t('common.continue')}
          </button>
        )}
      </div>
    );
  } else {
    page = (
      <>
        {current === 'spotify' && <SpotifySignIn signIn={setup.signIn} />}
        <OnPhone lead={t(current === 'soloist' ? 'setup.soloist' : 'setup.spotify_on_phone')} address={address} />
      </>
    );
  }

  if (setup.isWelcoming) return <Welcome brand={hold} onStart={setup.endWelcome} />;
  return (
    <div className="tablet-container" data-colour={loadThemeColour()}>
      <main
        className="app-modal-panel settings-panel setup-wizard text-left select-none"
        aria-label={t('pairing.title')}
      >
        <ChapterLayout label={t('pairing.title')} chapters={CHAPTERS} current={current} done={setup.done} brand={hold}>
          {page}
        </ChapterLayout>
      </main>
    </div>
  );
}
