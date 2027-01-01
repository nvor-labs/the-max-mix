import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus } from 'countdown-api';
import userEvent from '../../test/user';
import { cachedDeviceConfig, loadDeviceConfig } from '../../countdown/config';
import { deviceCredentials, finishSetup, isSetupAgain } from '../../countdown/registration';
import { isRestoringSetup } from '../../countdown/testSetup';
import { recall, remember } from '../../guide/memory';
import { START } from '../../guide/talk';
import { useGuidedSetup } from '../../guide/useGuidedSetup';
import type { GuidedSetupState } from '../../guide/useGuidedSetup';
import { useSetupStatus } from '../../hooks/useSetupStatus';
import { peopleOnKiosk } from '../../spotify/auth';
import type { PersonOnKiosk } from '../../spotify/auth';
import { finishKioskSetup } from '../../utils/kiosk';
import { hasCamera } from '../../utils/kioskCamera';
import { useWifi } from '../settings/wifi';
import type { WifiState } from '../settings/wifi';
import GuidedWizard from './GuidedWizard';
import { useRegistration } from './useRegistration';

vi.mock('../../countdown/registration', async importOriginal => ({
  ...(await importOriginal<typeof import('../../countdown/registration')>()),
  deviceCredentials: vi.fn(),
  finishSetup: vi.fn(),
  hasProductionIdentity: () => false,
  isSeedFromProdPending: () => false,
  isSetupAgain: vi.fn(),
  pairingToken: vi.fn(() => Promise.resolve('a-token'))
}));
vi.mock('../../countdown/server', () => ({ countdownServer: () => 'https://countdown.build' }));
vi.mock('../../countdown/config', () => ({ cachedDeviceConfig: vi.fn(), loadDeviceConfig: vi.fn() }));
vi.mock('../../countdown/testSetup', async importOriginal => ({
  ...(await importOriginal<typeof import('../../countdown/testSetup')>()),
  isRestoringSetup: vi.fn()
}));
vi.mock('../../guide/useGuidedSetup', () => ({ useGuidedSetup: vi.fn() }));
vi.mock('../../hooks/useScreenSleep', () => ({ useScreenSleep: vi.fn() }));
vi.mock('../../hooks/useSetupStatus', () => ({ useSetupStatus: vi.fn() }));
vi.mock('../../hooks/useSoloistSignIn', () => ({ useSoloistSignIn: () => false }));
vi.mock('../../spotify/auth', () => ({ peopleOnKiosk: vi.fn() }));
vi.mock('../../utils/kiosk', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/kiosk')>()),
  finishKioskSetup: vi.fn()
}));
vi.mock('../../utils/kioskCamera', () => ({ hasCamera: vi.fn() }));
vi.mock('../settings/wifi', () => ({ useWifi: vi.fn() }));
vi.mock('../settings/WifiSettings', () => ({ default: () => <span>wifi-settings</span> }));
vi.mock('./useRegistration', () => ({ useRegistration: vi.fn() }));

const MAX: PersonOnKiosk = {
  spotifyId: 'max',
  name: 'Max',
  imageUrl: '',
  phoneAddress: '',
  active: true,
  signedIn: true
};
const CODE = 'QR code to set up this screen on your phone';
const THINKING = 'Motherboard is thinking';

const onWifi = (wifi: WifiState) => vi.mocked(useWifi).mockReturnValue([wifi, vi.fn()]);
const report = vi.fn<(facts: object) => Promise<boolean>>();
/** What the server says of the setup: a status, or undefined until it has said. */
const onServer = (status: SetupStatus | undefined) => vi.mocked(useSetupStatus).mockReturnValue({ status, report });
const nobodyOwnsIt = () => {
  vi.mocked(deviceCredentials).mockReturnValue(null);
  vi.mocked(peopleOnKiosk).mockReturnValue([]);
};

const say = vi.fn();
const retry = vi.fn();
/** How the conversation and the tools stand (guide/useGuidedSetup.tsx). */
const guide = ({ talk, ...state }: Partial<Omit<GuidedSetupState, 'talk'>> & { talk?: Partial<typeof START> } = {}) =>
  vi.mocked(useGuidedSetup).mockReturnValue({
    talk: { ...START, say: 'Do as I say.', chips: ['It worked', 'Help'], ...talk },
    say,
    retry,
    open: 'nothing',
    isWindowOpen: false,
    isCodeWanted: false,
    phoneSearch: null,
    missing: [],
    running: <i data-testid="running" />,
    ...state
  });
const answers = () => screen.getAllByRole('button').map(button => button.textContent || button.ariaLabel);
const tap = (name: string) => userEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  history.replaceState(null, '', '/?kiosk=1');
  vi.mocked(deviceCredentials).mockReturnValue({ deviceId: '0a1b2c3d4e5f', secret: 'a-secret' });
  vi.mocked(peopleOnKiosk).mockReturnValue([MAX]);
  vi.mocked(isSetupAgain).mockReturnValue(false);
  vi.mocked(isRestoringSetup).mockReturnValue(false);
  vi.mocked(hasCamera).mockResolvedValue(false);
  vi.mocked(loadDeviceConfig).mockResolvedValue(null);
  vi.mocked(cachedDeviceConfig).mockReturnValue(null);
  vi.mocked(finishKioskSetup).mockResolvedValue(false);
  vi.mocked(useRegistration).mockReturnValue(false);
  report.mockResolvedValue(true);
  onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
  onServer({ step: 'spotify', spotify_on_screen: true, guided: true, done: ['account'] });
  guide();
});
afterEach(() => {
  vi.clearAllMocks();
  history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

describe('GuidedWizard', () => {
  it('welcomes and joins the Wi-Fi with no guide, then has nothing but the guide and the code to scan', async () => {
    nobodyOwnsIt();
    onWifi({ state: 'disconnected' } as WifiState);
    onServer({ step: 'account', spotify_on_screen: true, guided: true, done: [] });
    guide({ open: 'setup_code' });
    const { rerender } = render(<GuidedWizard />);
    await tap('Start');
    expect(await screen.findByText('wifi-settings')).toBeInTheDocument();
    expect(useGuidedSetup).not.toHaveBeenCalled();
    onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
    rerender(<GuidedWizard />);
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Do as I say.');
    expect(screen.getByTestId('running')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(useGuidedSetup).toHaveBeenLastCalledWith(
      expect.objectContaining({ isOwned: false, isPairingUnfinished: false })
    );
  });

  it('passes on what they answer, and while she thinks about it shows that instead of her last words', async () => {
    const { rerender } = render(<GuidedWizard />);
    await tap('It worked');
    expect(say).toHaveBeenCalledExactlyOnceWith('It worked');
    guide({ talk: { phase: 'thinking', isAnswering: true, chips: [] } });
    rerender(<GuidedWizard />);
    expect(screen.getByRole('img', { name: THINKING })).toBeInTheDocument();
    // What only happened, she thinks about with her last words still up.
    guide({ talk: { phase: 'thinking' } });
    rerender(<GuidedWizard />);
    expect(screen.getByRole('status')).toHaveTextContent('Do as I say.');
  });

  it('shows her words while her tools still run', () => {
    guide({ talk: { phase: 'working' } });
    render(<GuidedWizard />);
    expect(screen.getByRole('status')).toHaveTextContent('Do as I say.');
  });

  it('has one plain message and Try again when she can’t be reached', async () => {
    guide({ talk: { phase: 'lost' } });
    render(<GuidedWizard />);
    expect(screen.getByRole('status')).toHaveTextContent('can’t be reached right now. Nothing you’ve done is lost.');
    expect(answers()).toEqual(['Try again']);
    await tap('Try again');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('says itself what is missing once she has left it at that too often, with Carry on', async () => {
    guide({ talk: { isStuck: true, chips: [] }, missing: ['location', 'presence'] });
    const { rerender } = render(<GuidedWizard />);
    expect(screen.getByRole('status')).toHaveTextContent('Still to do: say where it is, pair your phone.');
    await tap('Carry on');
    expect(say).toHaveBeenCalledExactlyOnceWith('Carry on');
    guide({ talk: { isStuck: true, chips: [] } });
    rerender(<GuidedWizard />);
    expect(screen.getByRole('status')).toHaveTextContent('Everything is done, almost.');
  });

  it('shows two of her answers beside Spotify’s window, which there is room for, and all of them elsewhere', () => {
    guide({ talk: { chips: ['One', 'Two', 'Three'] }, open: 'sign_in', isWindowOpen: true });
    const { rerender } = render(<GuidedWizard />);
    expect(answers()).toEqual(['One', 'Two']);
    guide({ talk: { chips: ['One', 'Two', 'Three'] } });
    rerender(<GuidedWizard />);
    expect(answers()).toEqual(['One', 'Two', 'Three', 'Send']);
  });

  it('has the number keys beside Spotify’s window for as long as its page wants a code', () => {
    guide({ open: 'number_pad', isWindowOpen: true, isCodeWanted: true });
    const { rerender } = render(<GuidedWizard />);
    expect(screen.getByRole('group', { name: 'Number keys' })).toBeInTheDocument();
    guide({ open: 'number_pad', isWindowOpen: true });
    rerender(<GuidedWizard />);
    expect(screen.queryByRole('group', { name: 'Number keys' })).not.toBeInTheDocument();
    // No box to type to her in: the app's keyboard would be behind the window.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows how to pick the tablet, and the number of a phone that is being paired, but not the phones it hears', () => {
    guide({ open: 'pick' });
    const { rerender } = render(<GuidedWizard />);
    expect(screen.getByRole('img', { name: 'How to pick The Max Mix in Spotify on your phone' })).toBeInTheDocument();
    const phones = [{ id: '1', address: '1C:3C:78:F2:61:1D', name: 'Max’s iPhone' }];
    const pair = vi.fn();
    const scanning = { state: 'scanning', secondsLeft: 100, nearby: phones } as const;
    guide({ open: 'phones', phoneSearch: { phones, pairing: scanning, pair } });
    rerender(<GuidedWizard />);
    expect(screen.queryByText('Max’s iPhone')).not.toBeInTheDocument();
    const pairing = { state: 'pairing', name: 'Max’s iPhone', code: 42_917, isConfirmed: false } as const;
    guide({ open: 'phones', phoneSearch: { phones, pairing, pair } });
    rerender(<GuidedWizard />);
    expect(screen.getByRole('group', { name: '042917' })).toBeInTheDocument();
  });

  it('ends on Done, which opens the app and has the next setup be a new conversation', async () => {
    remember({ done: ['account'] });
    guide({ open: 'complete' });
    const onFinished = vi.fn();
    render(<GuidedWizard onFinished={onFinished} />);
    expect(screen.getByRole('main', { name: 'Setup complete' })).toBeInTheDocument();
    expect(answers()).toEqual(['Done']);
    await tap('Done');
    expect(finishSetup).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ finished: true });
    expect(recall()).toBeNull();
    await vi.waitFor(() => {
      expect(onFinished).toHaveBeenCalledTimes(1);
    });
  });

  it('opens the app, and asks her nothing, when the setup was over before the page loaded', () => {
    onServer({ step: 'done', spotify_on_screen: true, guided: true });
    const onFinished = vi.fn();
    render(<GuidedWizard onFinished={onFinished} />);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(useGuidedSetup).not.toHaveBeenCalled();
  });

  it('goes by no step: none of them has anything reported, finished or copied', async () => {
    for (const step of ['spotify', 'soloist_key', 'soloist_sign_in', 'location', 'presence'] as const) {
      onServer({ step, spotify_on_screen: true, guided: true, done: ['account'] });
      const { unmount } = render(<GuidedWizard />);
      // eslint-disable-next-line no-await-in-loop -- one step after another
      await act(() => Promise.resolve());
      expect(screen.getByRole('main', { name: 'Set up this screen' })).toBeInTheDocument();
      unmount();
    }
    expect(report).not.toHaveBeenCalled();
    expect(finishSetup).not.toHaveBeenCalled();
    expect(loadDeviceConfig).not.toHaveBeenCalled();
  });

  it('tells the server that Claude runs the setup and Spotify is here, before anyone pairs it, only when that is news', () => {
    nobodyOwnsIt();
    onServer({ step: 'account' });
    const { rerender } = render(<GuidedWizard />);
    expect(report).toHaveBeenCalledExactlyOnceWith({ spotify_on_screen: true, guided: true });
    onServer({ step: 'account', spotify_on_screen: true, guided: true, done: [] });
    rerender(<GuidedWizard />);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('takes over a setup that was turned on for Claude half-way, leaving what the phone is asked for', () => {
    onServer({ step: 'location' });
    render(<GuidedWizard />);
    expect(report).toHaveBeenCalledExactlyOnceWith({ spotify_on_screen: true, guided: true });
  });

  it('puts a kept setup back with no guide', () => {
    vi.mocked(isRestoringSetup).mockReturnValue(true);
    render(<GuidedWizard onFinished={vi.fn()} />);
    expect(screen.getByText('Restoring your saved setup…')).toBeInTheDocument();
    expect(useGuidedSetup).not.toHaveBeenCalled();
  });
});
