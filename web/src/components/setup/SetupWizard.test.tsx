import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus, TouchscreenConfig } from 'countdown-api';
import { deferred } from '../../test/deferred';
import userEvent from '../../test/user';
import { BRAND_NAME } from '../../brand';
import { cachedDeviceConfig, loadDeviceConfig } from '../../countdown/config';
import {
  deviceCredentials,
  finishSetup,
  hasProductionIdentity,
  isSeedFromProdPending,
  isSetupAgain
} from '../../countdown/registration';
import { seedConfigFromProduction } from '../../countdown/seedConfig';
import { tellSoloistPerson } from '../../countdown/soloist';
import {
  isJoiningKeptWifi,
  isRestoringSetup,
  isSetupKept,
  restoreConfig,
  restoreSetup,
  wasJoiningKeptWifi
} from '../../countdown/testSetup';
import { usePhonePairing } from '../../hooks/usePhonePairing';
import { useSetupSignIn } from '../../hooks/usePhoneSignIn';
import { useScreenSleep } from '../../hooks/useScreenSleep';
import { useSetupStatus } from '../../hooks/useSetupStatus';
import { useSignInWindow } from '../../hooks/useSignInWindow';
import { useSoloistKeyWindow } from '../../hooks/useSoloistKeyWindow';
import { useSoloistSignIn } from '../../hooks/useSoloistSignIn';
import { peopleOnKiosk } from '../../spotify/auth';
import type { PersonOnKiosk } from '../../spotify/auth';
import { setClaudeSetup } from '../../utils/claudeSetup';
import { finishKioskSetup } from '../../utils/kiosk';
import { hasCamera } from '../../utils/kioskCamera';
import { joinWifi } from '../../utils/kioskWifi';
import { closeWindow } from '../../utils/kioskWindow';
import { useWifi } from '../settings/wifi';
import type { WifiState } from '../settings/wifi';
import SetupWizard, {
  FINISH_REPORT_MS,
  NETWORK_POLL_MS,
  RESTORE_HOLD_MS,
  RESTORE_LINK_MS,
  RESTORE_RETRY_MS
} from './SetupWizard';
import { useRegistration } from './useRegistration';

vi.mock('../../countdown/registration', async importOriginal => ({
  ...(await importOriginal<typeof import('../../countdown/registration')>()),
  deviceCredentials: vi.fn(),
  finishSetup: vi.fn(),
  hasProductionIdentity: vi.fn(),
  isSeedFromProdPending: vi.fn(),
  isSetupAgain: vi.fn(),
  pairingToken: vi.fn(() => Promise.resolve('a-token'))
}));
vi.mock('../../countdown/seedConfig', () => ({ seedConfigFromProduction: vi.fn() }));
vi.mock('../../countdown/server', () => ({ countdownServer: () => 'https://countdown.build' }));
vi.mock('../../countdown/config', () => ({ cachedDeviceConfig: vi.fn(), loadDeviceConfig: vi.fn() }));
vi.mock('../../countdown/soloist', () => ({ tellSoloistPerson: vi.fn() }));
vi.mock('../../countdown/testSetup', () => ({
  isJoiningKeptWifi: vi.fn(),
  isRestoringSetup: vi.fn(),
  isSetupKept: vi.fn(),
  restoreConfig: vi.fn(),
  restoreSetup: vi.fn(),
  wasJoiningKeptWifi: vi.fn()
}));
vi.mock('../../hooks/usePhonePairing', () => ({ usePhonePairing: vi.fn() }));
vi.mock('../../hooks/usePhoneSignIn', () => ({ useSetupSignIn: vi.fn() }));
vi.mock('../../hooks/useScreenSleep', () => ({ useScreenSleep: vi.fn() }));
vi.mock('../../hooks/useSetupStatus', () => ({ useSetupStatus: vi.fn() }));
vi.mock('../../hooks/useSignInWindow', () => ({ useSignInWindow: vi.fn() }));
vi.mock('../../hooks/useSoloistKeyWindow', () => ({ useSoloistKeyWindow: vi.fn() }));
vi.mock('../../hooks/useSoloistSignIn', () => ({ useSoloistSignIn: vi.fn() }));
vi.mock('../../spotify/auth', () => ({ peopleOnKiosk: vi.fn() }));
vi.mock('../../utils/kiosk', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/kiosk')>()),
  finishKioskSetup: vi.fn()
}));
vi.mock('../../utils/kioskCamera', () => ({ hasCamera: vi.fn() }));
vi.mock('../../utils/kioskWifi', () => ({ joinWifi: vi.fn() }));
vi.mock('../../utils/kioskWindow', () => ({ closeWindow: vi.fn(() => Promise.resolve()) }));
vi.mock('../settings/wifi', () => ({ useWifi: vi.fn() }));
vi.mock('./ClaudeGuide', () => ({
  default: ({ scene, isNew }: { scene: string | null; isNew: boolean }) => (
    <aside>{`guide: ${scene ?? 'waiting'}${isNew ? ' (new)' : ''}`}</aside>
  )
}));
vi.mock('../settings/WifiScanView', () => ({
  default: ({ onRead }: { onRead: (network: object) => void }) => (
    <button
      type="button"
      onClick={() => onRead({ ssid: 'Attic', password: 'battery staple', hidden: false, security: 'psk' })}
    >
      camera-view
    </button>
  )
}));
vi.mock('../settings/WifiSettings', () => ({
  default: ({ onScanSetup }: { onScanSetup?: (isActive: boolean) => void }) => (
    <div>
      <span>wifi-settings</span>
      <button type="button" onClick={() => onScanSetup?.(true)}>
        open-scan-dialog
      </button>
      <button type="button" onClick={() => onScanSetup?.(false)}>
        close-scan-dialog
      </button>
    </div>
  )
}));
vi.mock('./useRegistration', async importOriginal => ({
  ...(await importOriginal<typeof import('./useRegistration')>()),
  useRegistration: vi.fn()
}));

const MAX: PersonOnKiosk = {
  spotifyId: 'max',
  name: 'Max',
  imageUrl: '',
  phoneAddress: '',
  active: true,
  signedIn: true
};
const PHONE = { address: '1C:3C:78:F2:61:1D', name: 'Max’s iPhone' };
const CREDENTIALS = { deviceId: '0a1b2c3d4e5f', secret: 'a-secret' };
// The kiosk's name, which Soloist goes by in Spotify (the Pi gives it in the page; a test's page is The Max Mix).
const KIOSK = BRAND_NAME;
const CODE = 'QR code to set up this screen on your phone';

const pairing = {
  pairing: { state: 'idle' } as const,
  error: null as string | null,
  pick: vi.fn(),
  retry: vi.fn()
};
const recheck = vi.fn();
const onWifi = (wifi: WifiState) => vi.mocked(useWifi).mockReturnValue([wifi, recheck]);

const report = vi.fn<(facts: object) => Promise<boolean>>();
/** What the server says of the setup: a status, or undefined until it has said. */
const onServer = (status: SetupStatus | undefined) => vi.mocked(useSetupStatus).mockReturnValue({ status, report });

const chapter = (name: string) => screen.getByRole('region', { name });
const current = () =>
  screen.getAllByRole('listitem').find(item => item.getAttribute('aria-current') === 'step')?.textContent;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(deviceCredentials).mockReturnValue(CREDENTIALS);
  vi.mocked(peopleOnKiosk).mockReturnValue([MAX]);
  vi.mocked(useSoloistSignIn).mockReturnValue(true);
  vi.mocked(usePhonePairing).mockReturnValue(pairing);
  vi.mocked(hasCamera).mockResolvedValue(false);
  vi.mocked(joinWifi).mockResolvedValue({ ok: true });
  onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
  vi.mocked(loadDeviceConfig).mockResolvedValue(null);
  vi.mocked(cachedDeviceConfig).mockReturnValue(null);
  // A kiosk set up here for the first time, never on production.
  vi.mocked(hasProductionIdentity).mockReturnValue(false);
  vi.mocked(isSeedFromProdPending).mockReturnValue(false);
  vi.mocked(seedConfigFromProduction).mockResolvedValue(null);
  vi.mocked(isSetupAgain).mockReturnValue(false);
  // No setup is kept for testing.
  vi.mocked(isSetupKept).mockReturnValue(false);
  vi.mocked(isRestoringSetup).mockReturnValue(false);
  vi.mocked(wasJoiningKeptWifi).mockReturnValue(false);
  vi.mocked(isJoiningKeptWifi).mockResolvedValue(false);
  vi.mocked(restoreSetup).mockResolvedValue(true);
  vi.mocked(restoreConfig).mockResolvedValue(true);
  // Off the Pi: no kiosk service to restart the session, so Done opens the app itself.
  vi.mocked(finishKioskSetup).mockResolvedValue(false);
  report.mockResolvedValue(true);
  // The server follows the setup, which is on Account until someone owns the kiosk.
  onServer({ step: 'account' });
  // Pairing has never failed to finish.
  vi.mocked(useRegistration).mockReturnValue(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('SetupWizard, before anyone owns the kiosk', () => {
  it('welcomes first, then lists the chapters, the one on now lit, and starts on Wi-Fi with no Next button', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onWifi({ state: 'disconnected', address: null });
    render(<SetupWizard />);
    // A kiosk nobody owns opens on the welcome.
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Wi-Fi',
      'Account',
      'Spotify',
      'Soloist',
      'Location',
      'Presence'
    ]);
    expect(current()).toBe('Wi-Fi');
    expect(await screen.findByText('wifi-settings')).toBeInTheDocument();
    expect(chapter('Wi-Fi')).toHaveTextContent('wifi-settings');
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    expect(useRegistration).toHaveBeenLastCalledWith(false, expect.any(Function));
    expect(useScreenSleep).toHaveBeenLastCalledWith(expect.objectContaining({ keepAwake: true }));
  });

  it('on a kiosk with a camera, shows how to share the Wi-Fi as a QR code, then reads it at OK', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(hasCamera).mockResolvedValue(true);
    onWifi({ state: 'disconnected', address: null });
    render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByText(/in the Passwords app/)).toBeInTheDocument();
    expect(screen.getByText(/On Android/)).toBeInTheDocument();
    // The camera stays off, and the other ways out of sight, until asked for.
    expect(screen.queryByText('camera-view')).not.toBeInTheDocument();
    expect(screen.queryByText('wifi-settings')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.getByText('Hold the code up to the camera.')).toBeInTheDocument();
    // The code is read: the camera's page goes at once, for a spinner while the kiosk joins the network.
    // This join never ends, so the page stays on the spinner.
    vi.mocked(joinWifi).mockReturnValue(new Promise<never>(() => {}));
    await userEvent.click(screen.getByRole('button', { name: 'camera-view' }));
    expect(screen.queryByRole('button', { name: 'camera-view' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Connecting to Attic…');
    expect(screen.getByRole('button', { name: 'Continue', hidden: true })).toBeDisabled();
    expect(joinWifi).toHaveBeenCalledExactlyOnceWith(
      { ssid: 'Attic', password: 'battery staple', hidden: false, security: 'psk' },
      'en'
    );
  });

  it('stays on the confirmation of a network joined from its code until Continue', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(hasCamera).mockResolvedValue(true);
    onWifi({ state: 'disconnected', address: null });
    const { rerender } = render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await userEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await userEvent.click(screen.getByRole('button', { name: 'camera-view' }));
    // The Pi is on the network with its address, and the chapter still waits to be let go.
    onWifi({ state: 'connected', ssid: 'Attic', address: 'an address' });
    rerender(<SetupWizard />);
    expect(current()).toBe('Wi-Fi');
    expect(await screen.findByRole('status')).toHaveTextContent('Successfully connected to Attic.');
    expect(recheck).toHaveBeenCalled();
    expect(useRegistration).toHaveBeenLastCalledWith(false, expect.any(Function));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(current()).toBe('Account');
    expect(useRegistration).toHaveBeenLastCalledWith(true, expect.any(Function));
  });

  it('says why the kiosk could not join the network it read, and goes back to the camera at Try again', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(hasCamera).mockResolvedValue(true);
    vi.mocked(joinWifi).mockResolvedValue({ ok: false, error: 'Wrong password.' });
    onWifi({ state: 'disconnected', address: null });
    render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await userEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await userEvent.click(screen.getByRole('button', { name: 'camera-view' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong password.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('button', { name: 'camera-view' })).toBeInTheDocument();
  });

  it('keeps every other way to join a network behind the line at the bottom', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(hasCamera).mockResolvedValue(true);
    onWifi({ state: 'disconnected', address: null });
    render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Set up Wi-Fi another way' }));
    expect(chapter('Wi-Fi')).toHaveTextContent('wifi-settings');
    expect(screen.queryByRole('button', { name: 'OK' })).not.toBeInTheDocument();
  });

  it('does not move on under the other page’s Scan Wi-Fi code dialog', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(hasCamera).mockResolvedValue(true);
    onWifi({ state: 'disconnected', address: null });
    const { rerender } = render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Set up Wi-Fi another way' }));
    await userEvent.click(screen.getByRole('button', { name: 'open-scan-dialog' }));
    // The dialog has joined a network and is saying so.
    onWifi({ state: 'connected', ssid: 'Attic', address: 'an address' });
    rerender(<SetupWizard />);
    expect(current()).toBe('Wi-Fi');
    await userEvent.click(screen.getByRole('button', { name: 'close-scan-dialog' }));
    expect(current()).toBe('Account');
  });

  it('asks the Pi again about its network until it is on one, then registers', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onWifi({ state: 'disconnected', address: null });
    const { rerender } = render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await act(() => vi.advanceTimersByTimeAsync(NETWORK_POLL_MS));
    expect(recheck).toHaveBeenCalled();

    onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
    rerender(<SetupWizard />);
    expect(current()).toBe('Account');
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    expect(useRegistration).toHaveBeenLastCalledWith(true, expect.any(Function));
  });

  it('says under the lead that pairing could not be finished, with the code still up, for as long as that is so', async () => {
    const UNFINISHED = 'Couldn’t finish adding this screen to your account. Trying again.';
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    const { rerender } = render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(chapter('Account')).toHaveTextContent('Scan to proceed.');
    expect(screen.queryByText(UNFINISHED)).not.toBeInTheDocument();

    // Someone owns the kiosk on the server, which couldn't make its OAuth client (useRegistration).
    vi.mocked(useRegistration).mockReturnValue(true);
    rerender(<SetupWizard />);
    expect(chapter('Account')).toHaveTextContent(UNFINISHED);
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();

    vi.mocked(useRegistration).mockReturnValue(false);
    rerender(<SetupWizard />);
    expect(screen.queryByText(UNFINISHED)).not.toBeInTheDocument();
  });
});

describe('SetupWizard, following the setup on the server', () => {
  const SIGN_IN = {
    id: 'a-sign-in',
    redirect_uri: 'https://countdown.build/spotify/sign-in/callback',
    expires_in: 600
  };
  const ticked = () =>
    screen
      .getAllByRole('listitem')
      .filter(item => item.classList.contains('is-done'))
      .map(item => item.textContent);

  it('lists Location among the chapters, and asks the server once the kiosk is on a network', async () => {
    onServer(undefined);
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onWifi({ state: 'disconnected', address: null });
    const { rerender } = render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Wi-Fi',
      'Account',
      'Spotify',
      'Soloist',
      'Location',
      'Presence'
    ]);
    expect(useSetupStatus).toHaveBeenLastCalledWith(false);
    onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
    rerender(<SetupWizard />);
    expect(useSetupStatus).toHaveBeenLastCalledWith(true);
    // Nobody owns it yet: Account, whatever the server says, with the code to scan.
    onServer({ step: 'account' });
    rerender(<SetupWizard />);
    expect(current()).toBe('Account');
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    expect(report).not.toHaveBeenCalled();
  });

  it('only waits, starting no sign-in, until the server has said where the setup stands', () => {
    onServer(undefined);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    render(<SetupWizard />);
    expect(current()).toBe('Spotify');
    expect(chapter('Spotify')).toHaveTextContent('');
    expect(useSetupSignIn).not.toHaveBeenCalled();
  });

  it.each([
    ['account', 'Account', ['Wi-Fi']],
    ['spotify', 'Spotify', ['Wi-Fi', 'Account']],
    ['soloist_key', 'Soloist', ['Wi-Fi', 'Account', 'Spotify']],
    ['soloist_sign_in', 'Soloist', ['Wi-Fi', 'Account', 'Spotify']],
    ['location', 'Location', ['Wi-Fi', 'Account', 'Spotify', 'Soloist']],
    ['presence', 'Presence', ['Wi-Fi', 'Account', 'Spotify', 'Soloist', 'Location']],
    ['done', 'Presence', ['Wi-Fi', 'Account', 'Spotify', 'Soloist', 'Location', 'Presence']]
  ] as const)('is on the chapter of the server’s step %s, whatever the kiosk itself knows', (step, name, done) => {
    onServer({ step });
    render(<SetupWizard onFinished={vi.fn()} />);
    expect(current()).toBe(name);
    expect(ticked()).toEqual(done);
  });

  it('shows the code again on Account when the server says nobody owns the kiosk any more', async () => {
    onServer({ step: 'account' });
    render(<SetupWizard />);
    expect(chapter('Account')).toHaveTextContent('Scan to proceed.');
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
  });

  it('finishes the sign-in the server made on Spotify', () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'spotify' });
    const { rerender } = render(<SetupWizard />);
    expect(chapter('Spotify')).toHaveTextContent('Sign in to Spotify on your phone.');
    // The phone isn't at Spotify yet, so there is no sign-in to ask about.
    expect(useSetupSignIn).toHaveBeenLastCalledWith(undefined, expect.any(Function));
    onServer({ step: 'spotify', spotify_sign_in: SIGN_IN });
    rerender(<SetupWizard />);
    expect(useSetupSignIn).toHaveBeenLastCalledWith(SIGN_IN, expect.any(Function));
    // Nobody is signed in here yet, so there is no sign-in to tell the server of.
    expect(report).not.toHaveBeenCalledWith(expect.objectContaining({ spotify_signed_in: true }));
  });

  it('says to sign in on the phone on Spotify, and keeps the code for whoever lost the page', async () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'spotify' });
    render(<SetupWizard />);
    expect(current()).toBe('Spotify');
    expect(chapter('Spotify')).toHaveTextContent('Sign in to Spotify on your phone.');
    // The phone was sent on from Account, so the code is not asked for again.
    expect(screen.queryByRole('img', { name: CODE })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Lost the page on your phone? Show the code again' }));
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
  });

  it('shows the code first when the setup is gone through again from Spotify, until Continue', async () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(isSetupAgain).mockReturnValue(true);
    onServer({ step: 'spotify' });
    render(<SetupWizard />);
    expect(current()).toBe('Account');
    expect(ticked()).toEqual(['Wi-Fi']);
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(current()).toBe('Spotify');
    expect(screen.queryByRole('img', { name: CODE })).not.toBeInTheDocument();
  });

  it('goes on from that code by itself once their phone is at Spotify’s sign-in', () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(isSetupAgain).mockReturnValue(true);
    onServer({ step: 'spotify' });
    const { rerender } = render(<SetupWizard />);
    expect(current()).toBe('Account');
    onServer({ step: 'spotify', spotify_sign_in: SIGN_IN });
    rerender(<SetupWizard />);
    expect(current()).toBe('Spotify');
    expect(useSetupSignIn).toHaveBeenLastCalledWith(SIGN_IN, expect.any(Function));
  });

  it('tells the server as soon as someone is signed in, which is what moves it on', () => {
    onServer({ step: 'spotify', spotify_sign_in: SIGN_IN });
    render(<SetupWizard />);
    expect(current()).toBe('Spotify');
    expect(report).toHaveBeenCalledWith({ soloist_device: KIOSK, spotify_signed_in: true });
  });

  it('does not take someone who is signed in but not active for the sign-in it waits for', () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([{ ...MAX, active: false, phoneAddress: PHONE.address }]);
    vi.mocked(useSoloistSignIn).mockReturnValue(false);
    onServer({ step: 'spotify', spotify_sign_in: SIGN_IN });
    render(<SetupWizard />);
    expect(report).not.toHaveBeenCalled();
  });

  it('says to save the key on the phone while the server waits for it', () => {
    onServer({ step: 'soloist_key' });
    render(<SetupWizard />);
    expect(chapter('Soloist')).toHaveTextContent('Soloist needs an API key from you.');
    expect(useSetupSignIn).not.toHaveBeenCalled();
  });

  it('waits on Soloist until the key is saved, with Spotify done and said no more', async () => {
    onServer({ step: 'soloist_key' });
    render(<SetupWizard />);
    expect(current()).toBe('Soloist');
    expect(report).not.toHaveBeenCalledWith(expect.objectContaining({ spotify_signed_in: true }));
    expect(screen.queryByRole('img', { name: CODE })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Lost the page on your phone? Show the code again' }));
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    // Soloist only starts once the key is there.
    expect(useSoloistSignIn).toHaveBeenLastCalledWith(false);
    expect(tellSoloistPerson).not.toHaveBeenCalled();
  });

  it('has them pick the kiosk in Spotify by its name at once, then tells the server that Soloist has signed in', () => {
    onServer({ step: 'soloist_sign_in' });
    vi.mocked(useSoloistSignIn).mockReturnValue(false);
    const { rerender } = render(<SetupWizard />);
    // The kiosk's service starts Soloist with the key, and the kiosk watches it sign in.
    expect(tellSoloistPerson).toHaveBeenCalledOnce();
    expect(useSoloistSignIn).toHaveBeenLastCalledWith(true);
    // Nothing to wait for: Soloist goes by the kiosk's name.
    expect(chapter('Soloist')).toHaveTextContent(`Open Spotify on your phone and pick ${KIOSK} in the device list.`);
    // The server has had the name since the kiosk's first report (setupStart).
    expect(report).not.toHaveBeenCalled();

    vi.mocked(useSoloistSignIn).mockReturnValue(true);
    rerender(<SetupWizard />);
    expect(report).toHaveBeenLastCalledWith({ soloist_device: KIOSK, soloist_signed_in: true });
    // Signed in is signed in: Soloist is no longer watched, so one that restarts later doesn't take it back.
    expect(useSoloistSignIn).toHaveBeenLastCalledWith(false);
    // The phone goes on by itself, so nothing here waits for a tap: the chapter changes when the server's step does.
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
    onServer({ step: 'location', soloist_device: KIOSK });
    rerender(<SetupWizard />);
    expect(current()).toBe('Location');
  });

  it('sends them back to the wizard on the phone for Location, and gets the config again once it is done there', async () => {
    onServer({ step: 'location' });
    const { rerender } = render(<SetupWizard />);
    expect(current()).toBe('Location');
    expect(chapter('Location')).toHaveTextContent('Please return to the wizard on your phone.');
    expect(chapter('Location')).not.toHaveTextContent('postcode');
    expect(screen.queryByRole('button', { name: 'Skip for now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: CODE })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Lost the page on your phone? Show the code again' }));
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    expect(loadDeviceConfig).not.toHaveBeenCalled();

    onServer({ step: 'presence' });
    rerender(<SetupWizard />);
    expect(current()).toBe('Presence');
    expect(loadDeviceConfig).toHaveBeenCalledTimes(1);
    expect(chapter('Presence')).toHaveTextContent('Open Settings, then Bluetooth, on your phone, and tap OK.');
  });

  it('tells the server once the phone is paired, and ends on Done when the server says the setup is', async () => {
    onServer({ step: 'presence' });
    const { rerender } = render(<SetupWizard />);
    expect(report).toHaveBeenLastCalledWith({ soloist_device: KIOSK, soloist_signed_in: true });
    vi.mocked(usePhonePairing).mockReturnValue({
      ...pairing,
      pairing: { state: 'paired', name: PHONE.name, address: PHONE.address }
    });
    rerender(<SetupWizard />);
    expect(report).toHaveBeenLastCalledWith({
      soloist_device: KIOSK,
      soloist_signed_in: true,
      phone_paired: true
    });
    expect(await screen.findByText('Setup complete')).toBeInTheDocument();
  });

  it('says what to do on the phone on Presence, and only looks for phones once it is OKd', async () => {
    onServer({ step: 'presence' });
    render(<SetupWizard />);
    expect(current()).toBe('Presence');
    expect(chapter('Presence')).toHaveTextContent('Open Settings, then Bluetooth, on your phone, and tap OK.');
    expect(usePhonePairing).toHaveBeenLastCalledWith('max', false);

    vi.mocked(usePhonePairing).mockReturnValue({
      ...pairing,
      pairing: { state: 'scanning', secondsLeft: 100, nearby: [PHONE] }
    });
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(usePhonePairing).toHaveBeenLastCalledWith('max', true);
    expect(chapter('Presence')).toHaveTextContent('Select your phone when it appears.');
    await userEvent.click(screen.getByRole('button', { name: PHONE.name }));
    expect(pairing.pick).toHaveBeenCalledWith(PHONE.address, PHONE.name);
  });

  it('offers to try again when pairing fails', async () => {
    onServer({ step: 'presence' });
    vi.mocked(usePhonePairing).mockReturnValue({ ...pairing, error: 'No luck' });
    render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.getByRole('alert')).toHaveTextContent('No luck');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(pairing.retry).toHaveBeenCalled();
  });

  it('starts on Done when the phone was already paired, and tells the server so', () => {
    onServer({ step: 'presence' });
    vi.mocked(peopleOnKiosk).mockReturnValue([{ ...MAX, phoneAddress: PHONE.address }]);
    render(<SetupWizard />);
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(report).toHaveBeenLastCalledWith({ soloist_device: KIOSK, soloist_signed_in: true, phone_paired: true });
  });

  it('is complete when the server says so, though this page never saw the phone paired', async () => {
    onServer({ step: 'presence' });
    const onFinished = vi.fn();
    const { rerender } = render(<SetupWizard onFinished={onFinished} />);
    onServer({ step: 'done' });
    rerender(<SetupWizard onFinished={onFinished} />);
    expect(screen.getByText('Setup complete')).toBeInTheDocument();
    expect(screen.getByText('The app will restart when you tap Done.')).toBeInTheDocument();
    expect(finishSetup).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(report).toHaveBeenLastCalledWith({ finished: true });
    expect(finishSetup).toHaveBeenCalled();
    await waitFor(() => {
      expect(onFinished).toHaveBeenCalledTimes(1);
    });
    // Location was skipped, so there is no time zone to set.
    expect(finishKioskSetup).toHaveBeenCalledWith(null, CREDENTIALS.deviceId);
  });

  it('has the kiosk take the time zone from Location and restart at Done, waiting for that, not opening the app', async () => {
    onServer({ step: 'presence' });
    vi.mocked(peopleOnKiosk).mockReturnValue([{ ...MAX, phoneAddress: PHONE.address }]);
    vi.mocked(cachedDeviceConfig).mockReturnValue({ timezone: 'America/New_York' } as TouchscreenConfig);
    vi.mocked(finishKioskSetup).mockResolvedValue(true);
    const onFinished = vi.fn();
    render(<SetupWizard onFinished={onFinished} />);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
    });
    expect(finishSetup).toHaveBeenCalled();
    expect(report).toHaveBeenLastCalledWith({ finished: true });
    expect(finishKioskSetup).toHaveBeenCalledWith('America/New_York', CREDENTIALS.deviceId);
    // The restart reopens the browser on a finished setup, which opens the app.
    expect(onFinished).not.toHaveBeenCalled();
  });

  it('opens the app at Done without waiting long for a server that does not answer', async () => {
    onServer({ step: 'presence' });
    vi.mocked(peopleOnKiosk).mockReturnValue([{ ...MAX, phoneAddress: PHONE.address }]);
    report.mockReturnValue(new Promise<never>(() => {}));
    const onFinished = vi.fn();
    render(<SetupWizard onFinished={onFinished} />);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(finishSetup).toHaveBeenCalled();
    expect(onFinished).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(FINISH_REPORT_MS));
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('opens the app at once, keeping the setup finished, when it opens on a setup the server has as done', async () => {
    // Done was tapped, but a restart straight after (the dashboard's first time zone) lost the kiosk's setupDone.
    onServer(undefined);
    const onFinished = vi.fn();
    const { rerender } = render(<SetupWizard onFinished={onFinished} />);
    expect(finishSetup).not.toHaveBeenCalled();
    onServer({ step: 'done' });
    rerender(<SetupWizard onFinished={onFinished} />);
    await waitFor(() => {
      expect(onFinished).toHaveBeenCalledTimes(1);
    });
    expect(finishSetup).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Setup complete')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
    expect(report).not.toHaveBeenCalledWith({ finished: true });
  });

  it('has only Done left when nobody is signed in on the kiosk to pair a phone for', async () => {
    onServer({ step: 'presence' });
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    const onFinished = vi.fn();
    render(<SetupWizard onFinished={onFinished} />);
    expect(chapter('Presence')).toHaveTextContent('Setup complete');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(onFinished).toHaveBeenCalled();
    });
  });

  it('goes back to Wi-Fi when the kiosk loses its network before Presence, and on again once it is back', async () => {
    onServer({ step: 'location' });
    const { rerender } = render(<SetupWizard />);
    // One answer may be a blip.
    onWifi({ state: 'disconnected', address: null });
    rerender(<SetupWizard />);
    expect(current()).toBe('Location');
    onWifi({ state: 'disconnected', address: null });
    rerender(<SetupWizard />);
    expect(current()).toBe('Wi-Fi');
    expect(await screen.findByText('wifi-settings')).toBeInTheDocument();
    expect(ticked()).toEqual(['Account', 'Spotify', 'Soloist']);
    expect(useSetupStatus).toHaveBeenLastCalledWith(false);
    onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
    rerender(<SetupWizard />);
    expect(current()).toBe('Location');
  });

  it('stays on Presence without a network, and goes back to Wi-Fi when the server could never be asked', () => {
    onServer({ step: 'presence' });
    const { rerender, unmount } = render(<SetupWizard />);
    onWifi({ state: 'disconnected', address: null });
    rerender(<SetupWizard />);
    onWifi({ state: 'disconnected', address: null });
    rerender(<SetupWizard />);
    expect(current()).toBe('Presence');
    unmount();

    onServer(undefined);
    onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
    const asking = render(<SetupWizard />);
    onWifi({ state: 'disconnected', address: null });
    asking.rerender(<SetupWizard />);
    onWifi({ state: 'disconnected', address: null });
    asking.rerender(<SetupWizard />);
    expect(current()).toBe('Wi-Fi');
  });
});

describe('SetupWizard, on a Pi moved from stable to beta', () => {
  beforeEach(() => {
    vi.mocked(hasProductionIdentity).mockReturnValue(true);
    vi.mocked(isSeedFromProdPending).mockReturnValue(true);
  });

  it('skips the welcome and shows the code to scan, copying nothing before the kiosk is paired here', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    render(<SetupWizard />);
    expect(screen.queryByRole('heading', { name: 'Welcome' })).not.toBeInTheDocument();
    expect(current()).toBe('Account');
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    expect(seedConfigFromProduction).not.toHaveBeenCalled();
  });

  it("copies production's config once paired, while the Soloist key is saved on the phone", () => {
    onServer({ step: 'soloist_key' });
    vi.mocked(seedConfigFromProduction).mockReturnValue(new Promise<never>(() => {}));
    render(<SetupWizard />);
    expect(seedConfigFromProduction).toHaveBeenCalled();
    expect(current()).toBe('Soloist');
    expect(chapter('Soloist')).toHaveTextContent('Soloist needs an API key from you.');
    expect(finishSetup).not.toHaveBeenCalled();
  });

  it('asks for Location when the setup is gone through again to test it', () => {
    onServer({ step: 'location' });
    vi.mocked(isSeedFromProdPending).mockReturnValue(false);
    vi.mocked(isSetupAgain).mockReturnValueOnce(true);
    render(<SetupWizard />);
    expect(chapter('Location')).toHaveTextContent('Please return to the wizard on your phone.');
    expect(finishSetup).not.toHaveBeenCalled();
  });

  it('waits on Location until the copy is made, then finishes the setup without asking for Location or Presence', async () => {
    onServer({ step: 'location' });
    vi.mocked(cachedDeviceConfig).mockReturnValue({ timezone: 'Europe/Oslo' } as TouchscreenConfig);
    const copy = deferred<TouchscreenConfig | null>();
    vi.mocked(seedConfigFromProduction).mockReturnValue(copy.promise);
    const onFinished = vi.fn();
    render(<SetupWizard onFinished={onFinished} />);
    expect(current()).toBe('Location');
    expect(chapter('Location')).not.toHaveTextContent('Please return to the wizard on your phone.');
    expect(finishSetup).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalledWith({ finished: true });

    await act(async () => {
      copy.resolve(null);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(onFinished).toHaveBeenCalledTimes(1);
    });
    expect(finishSetup).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ finished: true });
    expect(finishKioskSetup).toHaveBeenCalledWith('Europe/Oslo', CREDENTIALS.deviceId);
    expect(screen.queryByText('Please return to the wizard on your phone.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
  });

  it('finishes at Location at once when the copy was made before', async () => {
    onServer({ step: 'location' });
    vi.mocked(isSeedFromProdPending).mockReturnValue(false);
    const onFinished = vi.fn();
    render(<SetupWizard onFinished={onFinished} />);
    await waitFor(() => {
      expect(onFinished).toHaveBeenCalledTimes(1);
    });
    expect(seedConfigFromProduction).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith({ finished: true });
  });
});

describe('Claude beside the setup', () => {
  afterEach(() => {
    setClaudeSetup(false);
    history.replaceState(null, '', '/');
    localStorage.clear();
  });

  it('is there from Account on, on a kiosk set up with Claude', () => {
    setClaudeSetup(true);
    history.replaceState(null, '', '/?kiosk=1');
    onServer({ step: 'spotify' });
    const { rerender } = render(<SetupWizard />);
    expect(screen.getByText('guide: spotify spotify')).toBeInTheDocument();
    onServer(undefined);
    rerender(<SetupWizard />);
    expect(screen.getByText('guide: waiting')).toBeInTheDocument();
  });

  it('signs in to Spotify in a window over the setup, which it hears of, and can open again', async () => {
    setClaudeSetup(true);
    history.replaceState(null, '', '/?kiosk=1');
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'spotify' });
    const open = vi.fn();
    vi.mocked(useSignInWindow).mockReturnValue({ page: 'opening', error: null, isCodeWanted: false, open });
    const { rerender } = render(<SetupWizard />);
    expect(chapter('Spotify')).toHaveTextContent('Sign in to Spotify here, or on your phone.');
    expect(screen.getByText('guide: waiting')).toBeInTheDocument();
    vi.mocked(useSignInWindow).mockReturnValue({
      page: 'https://accounts.spotify.com/login Log in',
      error: null,
      isCodeWanted: false,
      open
    });
    rerender(<SetupWizard />);
    expect(screen.getByText('guide: spotify spotify https://accounts.spotify.com/login Log in')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in here' })).not.toBeInTheDocument();
    vi.mocked(useSignInWindow).mockReturnValue({
      page: 'closed',
      error: 'Spotify sign-in was declined.',
      isCodeWanted: false,
      open
    });
    rerender(<SetupWizard />);
    expect(screen.getByRole('alert')).toHaveTextContent('Spotify sign-in was declined.');
    expect(screen.getByText('guide: spotify spotify')).toBeInTheDocument();
    // The code for a phone that lost the page leaves the way back to the window in place.
    await userEvent.click(screen.getByRole('button', { name: 'Lost the page on your phone? Show the code again' }));
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in here' }));
    expect(open).toHaveBeenCalledTimes(1);
    // The phone's own sign-in still works meanwhile.
    expect(useSetupSignIn).toHaveBeenCalled();
  });

  it('opens no window while the setup gone through again still shows its code', async () => {
    setClaudeSetup(true);
    history.replaceState(null, '', '/?kiosk=1');
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(isSetupAgain).mockReturnValue(true);
    vi.mocked(useSignInWindow).mockClear();
    onServer({ step: 'spotify' });
    render(<SetupWizard />);
    expect(screen.getByText('guide: account spotify')).toBeInTheDocument();
    expect(useSignInWindow).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(useSignInWindow).toHaveBeenCalled();
  });

  it('tells the server whether it signs in to Spotify here, before anyone pairs it, and only when that is news', () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'account' });
    const { unmount } = render(<SetupWizard />);
    expect(report).not.toHaveBeenCalled();
    unmount();

    setClaudeSetup(true);
    history.replaceState(null, '', '/?kiosk=1');
    const { rerender } = render(<SetupWizard />);
    expect(report).toHaveBeenCalledExactlyOnceWith({ spotify_on_screen: true });
    onServer({ step: 'account', spotify_on_screen: true });
    rerender(<SetupWizard />);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('has the Soloist key made in the same window, which closes once the setup is past it', async () => {
    setClaudeSetup(true);
    history.replaceState(null, '', '/?kiosk=1');
    onServer({ step: 'soloist_key' });
    const open = vi.fn();
    const dashboard = 'https://developer.spotify.com/dashboard/soloist Soloist';
    vi.mocked(useSoloistKeyWindow).mockReturnValue({ page: dashboard, hasFailed: false, isBackground: false, open });
    const { rerender } = render(<SetupWizard />);
    expect(chapter('Soloist')).toHaveTextContent(
      'Make one here and we’ll store it securely, or enter it on your phone.'
    );
    expect(screen.getByText(`guide: soloist soloist_key ${dashboard}`)).toBeInTheDocument();
    // The window is over the problem, so Claude hears of it.
    vi.mocked(useSoloistKeyWindow).mockReturnValue({ page: dashboard, hasFailed: true, isBackground: false, open });
    rerender(<SetupWizard />);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the key. Trying again.');
    expect(screen.getByText(/^guide: .* Couldn’t save the key/)).toBeInTheDocument();
    vi.mocked(useSoloistKeyWindow).mockReturnValue({ page: 'closed', hasFailed: false, isBackground: false, open });
    rerender(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Make the key here' }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(closeWindow).not.toHaveBeenCalled();
    onServer({ step: 'soloist_sign_in' });
    rerender(<SetupWizard />);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('says nothing while the key is read in the background, with no window shown', () => {
    setClaudeSetup(true);
    history.replaceState(null, '', '/?kiosk=1');
    onServer({ step: 'soloist_key' });
    vi.mocked(useSoloistKeyWindow).mockReturnValue({
      page: 'opening',
      hasFailed: false,
      isBackground: true,
      open: vi.fn()
    });
    render(<SetupWizard />);
    // No window is surfaced, so Claude is not briefed about Soloist or the key.
    expect(screen.getByText('guide: waiting')).toBeInTheDocument();
    expect(screen.queryByText(/soloist_key/)).not.toBeInTheDocument();
  });

  it('is not there without the setting, nor on the Wi-Fi chapter', () => {
    history.replaceState(null, '', '/?kiosk=1');
    onServer({ step: 'spotify' });
    const { unmount } = render(<SetupWizard />);
    expect(screen.queryByText(/^guide/)).not.toBeInTheDocument();
    unmount();

    setClaudeSetup(true);
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(hasProductionIdentity).mockReturnValue(true);
    onWifi({ state: 'disconnected' } as WifiState);
    render(<SetupWizard />);
    expect(screen.queryByText(/^guide/)).not.toBeInTheDocument();
  });
});

const RESTORING = 'Restoring your saved setup…';
const nobodyOwnsIt = () => {
  vi.mocked(deviceCredentials).mockReturnValue(null);
  vi.mocked(peopleOnKiosk).mockReturnValue([]);
};

/** Holds the logo on show (the welcome's, or the chapters') for `ms`. */
async function holdLogo(ms = RESTORE_HOLD_MS) {
  const logo = screen.getByText(`${BRAND_NAME}.`);
  fireEvent.pointerDown(logo, { button: 0 });
  await act(() => vi.advanceTimersByTimeAsync(ms));
  fireEvent.pointerUp(logo);
}

describe('SetupWizard, holding the logo', () => {
  const onRestored = vi.fn();
  beforeEach(() => {
    vi.mocked(isSetupKept).mockReturnValue(true);
  });

  it('puts the kept setup back from the welcome, once held for long enough', async () => {
    nobodyOwnsIt();
    render(<SetupWizard onRestored={onRestored} />);
    await holdLogo(RESTORE_HOLD_MS / 2);
    await act(() => vi.advanceTimersByTimeAsync(RESTORE_HOLD_MS));
    expect(restoreSetup).not.toHaveBeenCalled();
    await holdLogo();
    expect(restoreSetup).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(screen.getByText(RESTORING)).toBeInTheDocument();
    // The page is about to go, so it links no other device meanwhile.
    expect(useRegistration).toHaveBeenLastCalledWith(false, expect.any(Function));
  });

  it.each<SetupStatus['step']>(['spotify', 'soloist_key', 'soloist_sign_in', 'location', 'presence', 'done'])(
    'puts it back from the chapter of %s',
    async step => {
      vi.mocked(peopleOnKiosk).mockReturnValue([]);
      onServer({ step: 'spotify' });
      const { rerender } = render(<SetupWizard onRestored={onRestored} />);
      onServer({ step });
      rerender(<SetupWizard onRestored={onRestored} />);
      await holdLogo();
      expect(onRestored).toHaveBeenCalledTimes(1);
    }
  );

  it.each<WifiState>([
    { state: 'disconnected', address: null },
    { state: 'connected', ssid: 'Home', address: 'an address' }
  ])('puts it back from the first chapters, with the Wi-Fi $state', async wifi => {
    nobodyOwnsIt();
    onWifi(wifi);
    render(<SetupWizard onRestored={onRestored} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await holdLogo();
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  it('does nothing with nothing kept, and goes on where it was when the Pi does not answer', async () => {
    onServer({ step: 'location' });
    vi.mocked(isSetupKept).mockReturnValue(false);
    render(<SetupWizard onRestored={onRestored} />);
    await holdLogo();
    expect(restoreSetup).not.toHaveBeenCalled();
    vi.mocked(isSetupKept).mockReturnValue(true);
    vi.mocked(restoreSetup).mockResolvedValue(false);
    await holdLogo();
    expect(restoreSetup).toHaveBeenCalledTimes(1);
    expect(onRestored).not.toHaveBeenCalled();
    expect(screen.queryByText(RESTORING)).not.toBeInTheDocument();
    expect(current()).toBe('Location');
  });
});

describe('SetupWizard, putting a kept setup back', () => {
  beforeEach(() => {
    vi.mocked(isRestoringSetup).mockReturnValue(true);
  });

  it.each<SetupStatus['step']>(['account', 'spotify', 'soloist_key', 'soloist_sign_in', 'location', 'presence'])(
    'saves the kept config and ends a setup that is on %s',
    async step => {
      onServer({ step });
      const onFinished = vi.fn();
      render(<SetupWizard onFinished={onFinished} />);
      expect(screen.getByText(RESTORING)).toBeInTheDocument();
      await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
      // Past Location, the place this run has set stays.
      expect(restoreConfig).toHaveBeenCalledExactlyOnceWith(step === 'presence');
      expect(finishSetup).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledWith({ finished: true });
    }
  );

  it('opens the app at once with a device whose setup was finished before', async () => {
    onServer({ step: 'done' });
    const onFinished = vi.fn();
    render(<SetupWizard onFinished={onFinished} />);
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(restoreConfig).not.toHaveBeenCalled();
  });

  it('does not end the setup before the server has the config', async () => {
    onServer({ step: 'soloist_key' });
    vi.mocked(restoreConfig).mockResolvedValueOnce(false);
    const onFinished = vi.fn();
    render(<SetupWizard onFinished={onFinished} />);
    await act(() => vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS / 2));
    expect(finishSetup).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS));
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('waits for the kept network, and lets another be picked when it could not be joined', async () => {
    nobodyOwnsIt();
    onWifi({ state: 'disconnected', address: null });
    vi.mocked(wasJoiningKeptWifi).mockReturnValue(true);
    vi.mocked(isJoiningKeptWifi).mockResolvedValueOnce(true);
    render(<SetupWizard />);
    expect(screen.queryByRole('heading', { name: 'Welcome' })).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(NETWORK_POLL_MS));
    expect(screen.getByText(RESTORING)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(NETWORK_POLL_MS));
    expect(screen.getByText('wifi-settings')).toBeInTheDocument();
  });

  it('links the kept device, and shows its code when it turns out to have no owner any more', async () => {
    nobodyOwnsIt();
    render(<SetupWizard />);
    expect(useRegistration).toHaveBeenLastCalledWith(true, expect.any(Function));
    expect(screen.getByText(RESTORING)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(RESTORE_LINK_MS));
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
  });

  it('asks for Spotify when nobody was kept', () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'spotify' });
    render(<SetupWizard />);
    expect(screen.getByText('Sign in to Spotify on your phone.')).toBeInTheDocument();
    expect(restoreConfig).not.toHaveBeenCalled();
  });
});
