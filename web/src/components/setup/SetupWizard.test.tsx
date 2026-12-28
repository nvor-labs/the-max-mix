import { act, render, screen, waitFor } from '@testing-library/react';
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
  isSeedFromProdPending
} from '../../countdown/registration';
import { seedConfigFromProduction } from '../../countdown/seedConfig';
import { tellSoloistPerson } from '../../countdown/soloist';
import { usePhonePairing } from '../../hooks/usePhonePairing';
import { useSetupSignIn } from '../../hooks/usePhoneSignIn';
import { useScreenSleep } from '../../hooks/useScreenSleep';
import { useSetupStatus } from '../../hooks/useSetupStatus';
import { useSoloistSignIn } from '../../hooks/useSoloistSignIn';
import { peopleOnKiosk } from '../../spotify/auth';
import type { PersonOnKiosk } from '../../spotify/auth';
import { finishKioskSetup } from '../../utils/kiosk';
import { airdropStatus, readAirdropPicture, startAirdrop, stopAirdrop } from '../../utils/kioskAirdrop';
import type { AirdropStatus } from '../../utils/kioskAirdrop';
import { hasCamera } from '../../utils/kioskCamera';
import { joinWifi, savedWifi } from '../../utils/kioskWifi';
import { useWifi } from '../settings/wifi';
import type { WifiState } from '../settings/wifi';
import SetupWizard, { FINISH_REPORT_MS, NETWORK_POLL_MS } from './SetupWizard';
import { AIRDROP_POLL_MS } from './WifiByAirDrop';
import { useRegistration } from './useRegistration';

vi.mock('../../countdown/registration', async importOriginal => ({
  ...(await importOriginal<typeof import('../../countdown/registration')>()),
  deviceCredentials: vi.fn(),
  finishSetup: vi.fn(),
  hasProductionIdentity: vi.fn(),
  isSeedFromProdPending: vi.fn(),
  pairingToken: vi.fn(() => Promise.resolve('a-token'))
}));
vi.mock('../../countdown/seedConfig', () => ({ seedConfigFromProduction: vi.fn() }));
vi.mock('../../countdown/server', () => ({ countdownServer: () => 'https://countdown.build' }));
vi.mock('../../countdown/config', () => ({ cachedDeviceConfig: vi.fn(), loadDeviceConfig: vi.fn() }));
vi.mock('../../countdown/soloist', () => ({ tellSoloistPerson: vi.fn() }));
vi.mock('../../hooks/usePhonePairing', () => ({ usePhonePairing: vi.fn() }));
vi.mock('../../hooks/usePhoneSignIn', () => ({ useSetupSignIn: vi.fn() }));
vi.mock('../../hooks/useScreenSleep', () => ({ useScreenSleep: vi.fn() }));
vi.mock('../../hooks/useSetupStatus', () => ({ useSetupStatus: vi.fn() }));
vi.mock('../../hooks/useSoloistSignIn', () => ({ useSoloistSignIn: vi.fn() }));
vi.mock('../../spotify/auth', () => ({ peopleOnKiosk: vi.fn() }));
vi.mock('../../utils/kiosk', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/kiosk')>()),
  finishKioskSetup: vi.fn()
}));
vi.mock('../../utils/kioskAirdrop', () => ({
  airdropStatus: vi.fn(),
  readAirdropPicture: vi.fn(),
  startAirdrop: vi.fn(),
  stopAirdrop: vi.fn()
}));
vi.mock('../../utils/kioskCamera', () => ({ hasCamera: vi.fn() }));
vi.mock('../../utils/kioskWifi', () => ({ joinWifi: vi.fn(), savedWifi: vi.fn() }));
vi.mock('../settings/wifi', () => ({ useWifi: vi.fn() }));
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
  // A kiosk whose service knows nothing of AirDrop.
  vi.mocked(airdropStatus).mockResolvedValue(undefined);
  vi.mocked(stopAirdrop).mockResolvedValue(undefined);
  vi.mocked(joinWifi).mockResolvedValue({ ok: true });
  vi.mocked(savedWifi).mockResolvedValue([]);
  onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
  vi.mocked(loadDeviceConfig).mockResolvedValue(null);
  vi.mocked(cachedDeviceConfig).mockReturnValue(null);
  // A kiosk set up here for the first time, never on production.
  vi.mocked(hasProductionIdentity).mockReturnValue(false);
  vi.mocked(isSeedFromProdPending).mockReturnValue(false);
  vi.mocked(seedConfigFromProduction).mockResolvedValue(null);
  // Off the Pi: no kiosk service to restart the session, so Done opens the app itself.
  vi.mocked(finishKioskSetup).mockResolvedValue(false);
  report.mockResolvedValue(true);
  // The server follows the setup, which is on Account until someone owns the kiosk.
  onServer({ step: 'account' });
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

  it('does not move on under the other page’s Scan code dialog', async () => {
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
});

describe('SetupWizard, Wi-Fi by AirDrop', () => {
  const ATTIC = { ssid: 'Attic', password: 'battery staple', hidden: false, security: 'psk' } as const;
  const SEND = 'Send a screenshot with AirDrop';
  const WAITING = `Waiting for the screenshot. Tap ${KIOSK} in the AirDrop list.`;
  const window_ = (state: AirdropStatus['state'], more: Partial<AirdropStatus> = {}): AirdropStatus => ({
    available: true,
    state,
    name: KIOSK,
    ...more
  });
  /** What the kiosk says of its window from now on, to the page's next poll. */
  const onAirdrop = (status: AirdropStatus) => vi.mocked(airdropStatus).mockResolvedValue(status);
  const poll = () => act(() => vi.advanceTimersByTimeAsync(AIRDROP_POLL_MS));
  const waitingLine = () => screen.getByRole('status');

  beforeEach(() => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onWifi({ state: 'disconnected', address: null });
    onAirdrop(window_('idle'));
    vi.mocked(startAirdrop).mockImplementation(() => {
      onAirdrop(window_('starting'));
      return Promise.resolve(window_('starting'));
    });
    vi.mocked(readAirdropPicture).mockResolvedValue({ kind: 'network', network: ATTIC });
  });

  const open = async () => {
    const view = render(<SetupWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    return view;
  };
  /** A kiosk without a camera, on the AirDrop page, its window open. */
  const openPage = async () => {
    const view = await open();
    await screen.findByText('Getting AirDrop ready…');
    await waitFor(() => expect(startAirdrop).toHaveBeenCalled());
    return view;
  };
  const receive = async () => {
    onAirdrop(window_('received'));
    await poll();
  };

  it('leads the chapter on a kiosk without a camera, and ends the window for another way', async () => {
    await openPage();
    expect(startAirdrop).toHaveBeenCalledOnce();
    expect(screen.queryByText('wifi-settings')).not.toBeInTheDocument();
    onAirdrop(window_('waiting'));
    await poll();
    expect(waitingLine()).toHaveTextContent(WAITING);
    // The kiosk may get its radio ready again by itself.
    onAirdrop(window_('starting'));
    await poll();
    expect(waitingLine()).toHaveTextContent('Getting AirDrop ready…');
    expect(stopAirdrop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Set up Wi-Fi another way' }));
    expect(screen.getByText('wifi-settings')).toBeInTheDocument();
    expect(stopAirdrop).toHaveBeenCalledOnce();
  });

  it.each([
    ['keeps a network, which it joins again by itself', ['Attic']],
    ['does not say which networks it keeps', undefined]
  ])('leaves the radio alone on a kiosk without a camera that %s', async (_why, saved) => {
    vi.mocked(savedWifi).mockResolvedValue(saved);
    await open();
    expect(await screen.findByText('wifi-settings')).toBeInTheDocument();
    expect(startAirdrop).not.toHaveBeenCalled();
    expect(screen.queryByText('Getting AirDrop ready…')).not.toBeInTheDocument();
  });

  it('asks again which networks the kiosk keeps when the chapter comes back, before any window', async () => {
    const view = await openPage();
    expect(savedWifi).toHaveBeenCalledOnce();
    // The kiosk joins the network it was sent, and the chapter ends.
    vi.mocked(savedWifi).mockResolvedValue(['Attic']);
    onWifi({ state: 'connected', ssid: 'Attic', address: 'an address' });
    view.rerender(<SetupWizard />);
    await waitFor(() => expect(stopAirdrop).toHaveBeenCalled());
    vi.mocked(startAirdrop).mockClear();
    // Its router goes: the chapter is back, with a network the kiosk can join again by itself.
    for (let missed = 0; missed < 4; missed += 1) {
      onWifi({ state: 'disconnected', address: null });
      view.rerender(<SetupWizard />);
    }
    expect(await screen.findByText('wifi-settings')).toBeInTheDocument();
    expect(savedWifi).toHaveBeenCalledTimes(2);
    expect(startAirdrop).not.toHaveBeenCalled();
  });

  it('waits behind a line under the camera, opening no window until it is tapped', async () => {
    vi.mocked(hasCamera).mockResolvedValue(true);
    await open();
    await screen.findByRole('button', { name: SEND });
    expect(screen.getByRole('button', { name: 'Set up Wi-Fi another way' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(startAirdrop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: SEND }));
    expect(screen.queryByRole('button', { name: 'camera-view' })).not.toBeInTheDocument();
    expect(startAirdrop).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'OK' })).toBeInTheDocument();
    expect(stopAirdrop).toHaveBeenCalledOnce();
  });

  it.each([
    ['the kiosk has no AirDrop', { available: false, state: 'idle' } as const],
    ['the service does not know of it', undefined]
  ])('shows nothing of it when %s', async (_why, status) => {
    vi.mocked(hasCamera).mockResolvedValue(true);
    vi.mocked(airdropStatus).mockResolvedValue(status);
    await open();
    await screen.findByRole('button', { name: 'OK' });
    expect(screen.queryByRole('button', { name: SEND })).not.toBeInTheDocument();
    expect(startAirdrop).not.toHaveBeenCalled();
  });

  it.each([
    ['still asking', { state: 'loading' } as const],
    ['getting its address', { state: 'connected', ssid: 'Home', address: null } as const]
  ])('leaves the Wi-Fi alone while the kiosk is %s', async (_why, wifi) => {
    onWifi(wifi);
    await open();
    await poll();
    expect(startAirdrop).not.toHaveBeenCalled();
  });

  it('asks before joining the network in the picture, and joins it at Join', async () => {
    await openPage();
    await receive();
    expect(await screen.findByText('Attic')).toBeInTheDocument();
    expect(screen.getByText('Attic').parentElement).toHaveTextContent('Join Attic?');
    expect(document.body).not.toHaveTextContent('battery staple');
    expect(stopAirdrop).toHaveBeenCalled();
    expect(joinWifi).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(joinWifi).toHaveBeenCalledExactlyOnceWith(ATTIC, 'en');
    expect(await screen.findByRole('status')).toHaveTextContent('Successfully connected to Attic.');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.queryByRole('button', { name: 'Join' })).not.toBeInTheDocument();
  });

  it('joins nothing at Back, and opens a new window', async () => {
    await openPage();
    await receive();
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
    expect(startAirdrop).toHaveBeenCalledTimes(2);
    expect(joinWifi).not.toHaveBeenCalled();
  });

  it('comes back to the AirDrop page at Try again when the network could not be joined', async () => {
    vi.mocked(joinWifi).mockResolvedValue({ ok: false, error: 'Wrong password.' });
    await openPage();
    await receive();
    await userEvent.click(await screen.findByRole('button', { name: 'Join' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong password.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Getting AirDrop ready…')).toBeInTheDocument();
    expect(startAirdrop).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['not-wifi', 'There was no Wi-Fi code in that picture. Send another one.'],
    ['unsupported', 'This kind of network is not supported.']
  ] as const)('says so for a %s picture, and opens a new window for another', async (kind, line) => {
    vi.mocked(readAirdropPicture).mockResolvedValue({ kind });
    await openPage();
    await receive();
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(stopAirdrop).toHaveBeenCalledOnce();
    expect(startAirdrop).toHaveBeenCalledTimes(2);
    expect(joinWifi).not.toHaveBeenCalled();
  });

  it('asks for the picture again when it could not be fetched', async () => {
    vi.mocked(readAirdropPicture).mockResolvedValueOnce(undefined);
    await openPage();
    await receive();
    await poll();
    expect(await screen.findByText('Attic')).toBeInTheDocument();
  });

  it.each([
    ['timeout', 'No picture arrived.'],
    ['radio', 'AirDrop could not start.']
  ] as const)('says when the window failed (%s), and opens another at Try again', async (reason, line) => {
    await openPage();
    onAirdrop(window_('failed', { reason }));
    await poll();
    expect(screen.getByRole('alert')).toHaveTextContent(line);
    expect(screen.getByRole('button', { name: 'Set up Wi-Fi another way' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(startAirdrop).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says AirDrop could not start when the kiosk refuses the window', async () => {
    vi.mocked(startAirdrop).mockResolvedValue(undefined);
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent('AirDrop could not start.');
  });

  it('stays in the chapter when the kiosk cannot say which network it is on, its radio being busy', async () => {
    const { rerender } = await openPage();
    onWifi({ state: 'unknown' });
    rerender(<SetupWizard />);
    expect(current()).toBe('Wi-Fi');
    expect(screen.getByRole('status')).toBeInTheDocument();
    // Nor while it asks about the network it was sent, the radio not yet back.
    await receive();
    expect(await screen.findByRole('button', { name: 'Join' })).toBeInTheDocument();
    expect(current()).toBe('Wi-Fi');
  });

  it('ends the window when the wizard closes', async () => {
    const { unmount } = await openPage();
    unmount();
    expect(stopAirdrop).toHaveBeenCalledOnce();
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

  it('tells the server as soon as someone is signed in, which is what moves it on', () => {
    onServer({ step: 'spotify', spotify_sign_in: SIGN_IN });
    render(<SetupWizard />);
    expect(current()).toBe('Spotify');
    expect(report).toHaveBeenCalledWith({ soloist_device: KIOSK, spotify_signed_in: true });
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
