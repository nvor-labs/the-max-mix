import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus } from 'countdown-api';
import userEvent from '../../test/user';
import { cachedDeviceConfig, loadDeviceConfig } from '../../countdown/config';
import { deviceCredentials, finishSetup, isSetupAgain } from '../../countdown/registration';
import { isRestoringSetup } from '../../countdown/testSetup';
import { useClaudeGuide } from '../../hooks/useClaudeGuide';
import { usePhonePairing } from '../../hooks/usePhonePairing';
import { useSetupSignIn } from '../../hooks/usePhoneSignIn';
import { useSetupStatus } from '../../hooks/useSetupStatus';
import { useSignInWindow } from '../../hooks/useSignInWindow';
import { useSoloistKeyWindow } from '../../hooks/useSoloistKeyWindow';
import { peopleOnKiosk } from '../../spotify/auth';
import type { PersonOnKiosk } from '../../spotify/auth';
import { finishKioskSetup } from '../../utils/kiosk';
import { hasCamera } from '../../utils/kioskCamera';
import { closeWindow } from '../../utils/kioskWindow';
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
vi.mock('../../countdown/soloist', () => ({ tellSoloistPerson: vi.fn() }));
vi.mock('../../countdown/testSetup', async importOriginal => ({
  ...(await importOriginal<typeof import('../../countdown/testSetup')>()),
  isRestoringSetup: vi.fn()
}));
vi.mock('../../hooks/useClaudeGuide', () => ({ useClaudeGuide: vi.fn() }));
vi.mock('../../hooks/usePhonePairing', () => ({ usePhonePairing: vi.fn() }));
vi.mock('../../hooks/usePhoneSignIn', () => ({ useSetupSignIn: vi.fn() }));
vi.mock('../../hooks/useScreenSleep', () => ({ useScreenSleep: vi.fn() }));
vi.mock('../../hooks/useSetupStatus', () => ({ useSetupStatus: vi.fn() }));
vi.mock('../../hooks/useSignInWindow', () => ({ useSignInWindow: vi.fn() }));
vi.mock('../../hooks/useSoloistKeyWindow', () => ({ useSoloistKeyWindow: vi.fn() }));
vi.mock('../../hooks/useSoloistSignIn', () => ({ useSoloistSignIn: () => false }));
vi.mock('../../spotify/auth', () => ({ peopleOnKiosk: vi.fn() }));
vi.mock('../../utils/kiosk', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/kiosk')>()),
  finishKioskSetup: vi.fn()
}));
vi.mock('../../utils/kioskCamera', () => ({ hasCamera: vi.fn() }));
vi.mock('../../utils/kioskWindow', () => ({ closeWindow: vi.fn(() => Promise.resolve()) }));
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
const PHONE = { address: '1C:3C:78:F2:61:1D', name: 'Max’s iPhone' };
const CODE = 'QR code to set up this screen on your phone';
const LOGIN = 'https://accounts.spotify.com/login Log in';

const recheck = vi.fn();
const onWifi = (wifi: WifiState) => vi.mocked(useWifi).mockReturnValue([wifi, recheck]);
const report = vi.fn<(facts: object) => Promise<boolean>>();
/** What the server says of the setup: a status, or undefined until it has said. */
const onServer = (status: SetupStatus | undefined) => vi.mocked(useSetupStatus).mockReturnValue({ status, report });
const nobodyOwnsIt = () => {
  vi.mocked(deviceCredentials).mockReturnValue(null);
  vi.mocked(peopleOnKiosk).mockReturnValue([]);
};

const answer = vi.fn();
const wake = vi.fn();
type Guide = ReturnType<typeof useClaudeGuide>;
const guide = (says: Partial<Guide> = {}) =>
  vi.mocked(useClaudeGuide).mockReturnValue({
    reply: { say: 'Do as I say.', chips: ['It worked', 'It didn’t', 'Help'] },
    state: 'talking',
    answer,
    wake,
    ...says
  });
/** What the guide is shown next, or null while there is nothing to say. */
const scene = () => vi.mocked(useClaudeGuide).mock.lastCall?.[0];
const answers = () => screen.getAllByRole('button').map(button => button.textContent || button.ariaLabel);
const tap = (name: string) => userEvent.click(screen.getByRole('button', { name }));

const open = vi.fn();
const inSignIn = (spotifyWindow: Partial<ReturnType<typeof useSignInWindow>>) =>
  vi.mocked(useSignInWindow).mockReturnValue({ page: LOGIN, error: null, isCodeWanted: false, open, ...spotifyWindow });
const inKey = (spotifyWindow: Partial<ReturnType<typeof useSoloistKeyWindow>>) =>
  vi
    .mocked(useSoloistKeyWindow)
    .mockReturnValue({ page: 'opening', hasFailed: false, isBackground: false, open, ...spotifyWindow });
const pick = vi.fn();
const retry = vi.fn();
const onPairing = (pairing: Partial<ReturnType<typeof usePhonePairing>> = {}) =>
  vi.mocked(usePhonePairing).mockReturnValue({ pairing: { state: 'idle' }, error: null, pick, retry, ...pairing });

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
  onPairing();
  inSignIn({});
  inKey({});
  guide();
});
afterEach(() => {
  vi.clearAllMocks();
  history.replaceState(null, '', '/');
  localStorage.clear();
});

describe('GuidedWizard', () => {
  it('welcomes and joins the Wi-Fi with no guide, then has nothing but the guide and the code to scan', async () => {
    nobodyOwnsIt();
    onWifi({ state: 'disconnected' } as WifiState);
    onServer({ step: 'account' });
    const { rerender } = render(<GuidedWizard />);
    await tap('Start');
    expect(await screen.findByText('wifi-settings')).toBeInTheDocument();
    expect(useClaudeGuide).not.toHaveBeenCalled();
    onWifi({ state: 'connected', ssid: 'Home', address: 'an address' });
    rerender(<GuidedWizard />);
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    expect(screen.getByRole('main', { name: 'Set up this screen: Account' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Do as I say.');
    expect(screen.queryByText('Scan to proceed.')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(useClaudeGuide).toHaveBeenLastCalledWith('account setup_code', true);
  });

  it('only thinks while there is nothing to do but wait', () => {
    onServer(undefined);
    render(<GuidedWizard />);
    expect(scene()).toBeNull();
    expect(screen.getByRole('img', { name: 'Motherboard is thinking' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Help' })).not.toBeInTheDocument();
  });

  it('passes on an answer that isn’t the kiosk’s own, and asks again at Try again', async () => {
    onServer({ step: 'location' });
    const { rerender } = render(<GuidedWizard />);
    await tap('It worked');
    expect(answer).toHaveBeenCalledExactlyOnceWith('It worked');
    guide({ state: 'asleep' });
    rerender(<GuidedWizard />);
    expect(answers()).toEqual(['Try again']);
    await tap('Try again');
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('has the guide say that pairing could not be finished, with the code still up', async () => {
    nobodyOwnsIt();
    onServer({ step: 'account' });
    vi.mocked(useRegistration).mockReturnValue(true);
    render(<GuidedWizard />);
    await tap('Start');
    const problem = 'Couldn’t finish adding this screen to your account. Trying again.';
    expect(screen.getByRole('alert')).toHaveTextContent(problem);
    expect(scene()).toBe(`account setup_code ${problem}`);
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
  });

  it('signs in to Spotify in a window over the screen, and can open it again', async () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'spotify' });
    inSignIn({ page: 'opening' });
    const { rerender } = render(<GuidedWizard />);
    expect(scene()).toBeNull();
    inSignIn({});
    rerender(<GuidedWizard />);
    expect(scene()).toBe(`spotify spotify window ${LOGIN}`);
    expect(answers()).toEqual(['It worked', 'It didn’t', 'Help']);
    inSignIn({ page: 'closed', error: 'Spotify sign-in was declined.' });
    rerender(<GuidedWizard />);
    expect(screen.getByRole('alert')).toHaveTextContent('Spotify sign-in was declined.');
    expect(scene()).toBe('spotify spotify none closed Spotify sign-in was declined.');
    expect(answers()).toEqual(['Sign in here', 'Show the QR code', 'It worked', 'Send']);
    // The code for a phone that lost the page leaves the way back to the window in place.
    await tap('Show the QR code');
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    await tap('Sign in here');
    expect(open).toHaveBeenCalledTimes(1);
    expect(answer).not.toHaveBeenCalled();
    // The phone's own sign-in still works meanwhile.
    expect(useSetupSignIn).toHaveBeenCalled();
  });

  it('opens the number keys when asked while Spotify waits for its code, for as long as it does', async () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'spotify' });
    inSignIn({ isCodeWanted: true });
    const { rerender } = render(<GuidedWizard />);
    const before = scene();
    await tap('Type the code here');
    expect(screen.getByRole('group', { name: 'Number keys' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Do as I say.');
    // The same page of the window: nothing new to say.
    expect(scene()).toBe(before);
    inSignIn({});
    rerender(<GuidedWizard />);
    expect(screen.queryByRole('group', { name: 'Number keys' })).not.toBeInTheDocument();
  });

  it('opens no window while the setup gone through again still shows its code', async () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    vi.mocked(isSetupAgain).mockReturnValue(true);
    onServer({ step: 'spotify' });
    render(<GuidedWizard />);
    expect(scene()).toBe('account spotify setup_code');
    expect(useSignInWindow).not.toHaveBeenCalled();
    await tap('Continue');
    expect(useSignInWindow).toHaveBeenCalled();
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
    expect(report).toHaveBeenCalledWith({ spotify_on_screen: true, guided: true });
  });

  it('has the Soloist key made in the same window, which closes once the setup is past it', async () => {
    onServer({ step: 'soloist_key' });
    const dashboard = 'https://developer.spotify.com/dashboard/soloist Soloist';
    inKey({ page: dashboard });
    const { rerender } = render(<GuidedWizard />);
    expect(scene()).toBe(`soloist soloist_key window ${dashboard}`);
    // The window is over the problem, so the guide hears of it.
    inKey({ page: dashboard, hasFailed: true });
    rerender(<GuidedWizard />);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save the key. Trying again.');
    expect(scene()).toContain('Couldn’t save the key');
    inKey({ page: 'closed' });
    rerender(<GuidedWizard />);
    await tap('Make the key here');
    expect(open).toHaveBeenCalledTimes(1);
    expect(closeWindow).not.toHaveBeenCalled();
    onServer({ step: 'soloist_sign_in' });
    rerender(<GuidedWizard />);
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('img', { name: 'How to pick The Max Mix in Spotify on your phone' })).toBeInTheDocument();
  });

  it('says nothing while the key is read in the background, with no window to keep clear of', () => {
    onServer({ step: 'soloist_key' });
    inKey({ isBackground: true });
    render(<GuidedWizard />);
    expect(scene()).toBeNull();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('shows the code again on Location, and not on the chapter after it', async () => {
    onServer({ step: 'location' });
    const { rerender } = render(<GuidedWizard />);
    expect(scene()).toBe('location location none');
    await tap('Show the QR code');
    expect(await screen.findByRole('img', { name: CODE })).toBeInTheDocument();
    expect(scene()).toBe('location location setup_code');
    onServer({ step: 'presence' });
    rerender(<GuidedWizard />);
    expect(screen.queryByRole('img', { name: CODE })).not.toBeInTheDocument();
  });

  it('looks for phones once Bluetooth is open, pairs the one tapped with the code up, and ends on Done', async () => {
    onServer({ step: 'presence' });
    const onFinished = vi.fn();
    const { rerender } = render(<GuidedWizard onFinished={onFinished} />);
    expect(usePhonePairing).toHaveBeenLastCalledWith('max', false);
    onPairing({ pairing: { state: 'scanning', secondsLeft: 100, nearby: [PHONE] } });
    await tap('Bluetooth is open');
    expect(usePhonePairing).toHaveBeenLastCalledWith('max', true);
    expect(scene()).toBe('presence presence phones');
    await tap('Max’s iPhone');
    expect(pick).toHaveBeenCalledWith(PHONE.address, PHONE.name);
    onPairing({ pairing: { state: 'pairing', name: PHONE.name, code: 42_917, isConfirmed: false } });
    rerender(<GuidedWizard onFinished={onFinished} />);
    expect(screen.getByRole('group', { name: '042917' })).toBeInTheDocument();
    onPairing({ error: 'The phone did not pair.' });
    rerender(<GuidedWizard onFinished={onFinished} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The phone did not pair.');
    await tap('Try again');
    expect(retry).toHaveBeenCalledTimes(1);
    onPairing({ pairing: { state: 'paired', ...PHONE } });
    rerender(<GuidedWizard onFinished={onFinished} />);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ phone_paired: true }));
    expect(screen.getByRole('main', { name: 'Setup complete' })).toBeInTheDocument();
    expect(answers()).toEqual(['Done']);
    await tap('Done');
    expect(finishSetup).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(onFinished).toHaveBeenCalledTimes(1);
    });
  });

  it('has only Done left when nobody is signed in on the kiosk to pair a phone for', () => {
    vi.mocked(peopleOnKiosk).mockReturnValue([]);
    onServer({ step: 'presence' });
    render(<GuidedWizard />);
    expect(answers()).toEqual(['Done']);
  });

  it('puts a kept setup back with no guide', () => {
    vi.mocked(isRestoringSetup).mockReturnValue(true);
    onServer({ step: 'location' });
    render(<GuidedWizard onFinished={vi.fn()} />);
    expect(screen.getByText('Restoring your saved setup…')).toBeInTheDocument();
    expect(useClaudeGuide).not.toHaveBeenCalled();
  });
});
