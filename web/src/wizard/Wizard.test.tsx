import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus, SetupStep } from 'countdown-api';
import { deferred } from '../test/deferred';
import {
  findPostcode,
  leaveSpotifyLogin,
  locationInUs,
  postcodesNear,
  readStatus,
  saveSoloistKey,
  skipLocation,
  spotifySignIn
} from './api';
import type { SpotifyTarget } from './api';
import { closePage, goTo } from './browser';
import { POLL_MS, QUIET_FAILURES } from './useSetupPolling';
import Wizard, { CLOSE_WAIT_MS } from './Wizard';

vi.mock('./api', () => ({
  readStatus: vi.fn(),
  spotifySignIn: vi.fn(),
  leaveSpotifyLogin: vi.fn(),
  saveSoloistKey: vi.fn(),
  locationInUs: vi.fn(),
  skipLocation: vi.fn(),
  findPostcode: vi.fn(),
  postcodesNear: vi.fn(),
  saveLocation: vi.fn()
}));
vi.mock('./browser', () => ({ goTo: vi.fn(), closePage: vi.fn() }));

const DEVICE = '0a1b2c3d4e5f';
/** A location saved at once, as for a postcode with no stops near it. */
const SAVED_AT_ONCE = { postcode: '0184', place: 'Oslo', stop_count: 0 };
const OFFLINE = 'Waiting for the touchscreen. Check that it is switched on and online.';
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** What the server says next: the setup at `step`. */
const serverAt = (step: SetupStep, more: Partial<SetupStatus> = {}) =>
  vi.mocked(readStatus).mockResolvedValue({ step, ...more });

/** The wizard, once the server has said the setup is at `step`. */
async function openAt(step: SetupStep, more: Partial<SetupStatus> = {}) {
  serverAt(step, more);
  render(<Wizard deviceId={DEVICE} />);
  await advance(0);
}

const heading = () => screen.getByRole('heading', { level: 1 }).textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(spotifySignIn).mockResolvedValue(null);
  vi.mocked(locationInUs).mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('Wizard', () => {
  it('waits until the server has said where the setup stands', () => {
    const status = deferred<SetupStatus | null>();
    vi.mocked(readStatus).mockReturnValue(status.promise);
    render(<Wizard deviceId={DEVICE} />);
    expect(heading()).toBe('Setting up');
    expect(screen.getByRole('status')).toHaveTextContent('One moment…');
    expect(document.title).toBe('Setting up');
    expect(readStatus).toHaveBeenCalledWith(DEVICE);
  });

  it('shows the step the touchscreen is on, and follows it', async () => {
    await openAt('account');
    expect(screen.getByRole('status')).toHaveTextContent('One moment…');
    serverAt('presence');
    await advance(POLL_MS);
    expect(heading()).toBe('Bluetooth');
    expect(screen.getByText('Next, the touchscreen pairs with this phone over Bluetooth.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Open Settings, then Bluetooth, on this phone, and tap OK on the touchscreen. Select your phone there when it appears.'
      )
    ).toBeInTheDocument();
    expect(document.title).toBe('Setting up');
  });

  it('goes to the Spotify sign-in the server names, at once', async () => {
    vi.mocked(spotifySignIn).mockResolvedValue({ url: '/spotify/sign-in?id=abc' });
    await openAt('spotify');
    expect(spotifySignIn).toHaveBeenCalledExactlyOnceWith(DEVICE);
    expect(goTo).toHaveBeenCalledExactlyOnceWith('/spotify/sign-in?id=abc');
  });

  it('waits while there is no sign-in to go to, and asks again with each status read', async () => {
    await openAt('spotify');
    expect(screen.getByRole('status')).toHaveTextContent('One moment…');
    expect(spotifySignIn).toHaveBeenCalledTimes(1);
    expect(goTo).not.toHaveBeenCalled();
    await advance(POLL_MS);
    expect(spotifySignIn).toHaveBeenCalledTimes(2);
    vi.mocked(spotifySignIn).mockResolvedValue({ url: '/spotify/sign-in?id=abc' });
    await advance(POLL_MS);
    expect(goTo).toHaveBeenCalledExactlyOnceWith('/spotify/sign-in?id=abc');
  });

  it('asks for one sign-in at a time, and goes nowhere once the setup has moved on', async () => {
    const slow = deferred<SpotifyTarget | null>();
    vi.mocked(spotifySignIn).mockReturnValue(slow.promise);
    await openAt('spotify');
    await advance(POLL_MS);
    expect(spotifySignIn).toHaveBeenCalledTimes(1);
    serverAt('soloist_key');
    await advance(POLL_MS);
    expect(heading()).toBe('Your Spotify Soloist key');
    slow.resolve({ url: '/spotify/sign-in?id=abc' });
    await advance(0);
    expect(goTo).not.toHaveBeenCalled();
  });

  it('stays here while the touchscreen signs in to Spotify, and gives it the email, then the code', async () => {
    vi.mocked(spotifySignIn).mockResolvedValue({ url: '/spotify/sign-in?id=abc', email: 'ada@example.com' });
    vi.mocked(leaveSpotifyLogin).mockResolvedValue('saved');
    await openAt('spotify', { spotify_on_screen: true });
    expect(screen.getByRole('heading', { name: 'Is this your Spotify email?' })).toBeInTheDocument();
    const email = screen.getByLabelText('Email');
    expect(email).toHaveValue('ada@example.com');
    expect(email).toHaveAttribute('type', 'email');
    expect(email).toHaveAttribute('autocomplete', 'email');
    // What they type stays, however often the status is read meanwhile.
    fireEvent.change(email, { target: { value: 'ada@home.example' } });
    await advance(POLL_MS);
    expect(spotifySignIn).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await advance(0);
    expect(leaveSpotifyLogin).toHaveBeenLastCalledWith(DEVICE, 'email', 'ada@home.example');

    const code = screen.getByLabelText('Code');
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    expect(code).toHaveAttribute('inputmode', 'numeric');
    fireEvent.change(code, { target: { value: '49205' } });
    await advance(0);
    expect(leaveSpotifyLogin).toHaveBeenCalledTimes(1);
    // The phone fills it in whole, which is enough.
    fireEvent.change(code, { target: { value: '492057' } });
    await advance(0);
    expect(leaveSpotifyLogin).toHaveBeenLastCalledWith(DEVICE, 'code', '492057');
    expect(screen.getByRole('status')).toHaveTextContent('Sent to the touchscreen.');
    expect(code).toHaveValue('');
    expect(goTo).not.toHaveBeenCalled();
  });

  it('says what is wrong with an email, and takes another once the code is asked for', async () => {
    vi.mocked(spotifySignIn).mockResolvedValue({ url: '/spotify/sign-in?id=abc' });
    vi.mocked(leaveSpotifyLogin).mockResolvedValueOnce('invalid').mockResolvedValueOnce('failed');
    vi.mocked(leaveSpotifyLogin).mockResolvedValue('saved');
    await openAt('spotify', { spotify_on_screen: true });
    expect(screen.getByRole('heading', { name: 'What is your Spotify email?' })).toBeInTheDocument();
    for (const problem of ['Check the email address.', 'Something went wrong there. Try again?']) {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      // eslint-disable-next-line no-await-in-loop
      await advance(0);
      expect(screen.getByRole('alert')).toHaveTextContent(problem);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Use a different email' }));
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
  });

  it('signs in on the phone instead when asked to, with a sign-in made then', async () => {
    vi.mocked(spotifySignIn).mockResolvedValue({ url: '/spotify/sign-in?id=abc' });
    await openAt('spotify', { spotify_on_screen: true });
    vi.mocked(spotifySignIn).mockResolvedValue({ url: '/spotify/sign-in?id=later' });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in on this phone instead' }));
    await advance(0);
    expect(goTo).toHaveBeenCalledExactlyOnceWith('/spotify/sign-in?id=later');
  });

  it('asks for the Soloist key, then waits for the touchscreen once it is saved, asking at once', async () => {
    vi.mocked(saveSoloistKey).mockResolvedValue('saved');
    await openAt('soloist_key');
    expect(document.title).toBe('Your Spotify Soloist key');
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'a-key' } });
    serverAt('soloist_sign_in');
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await advance(0);
    expect(saveSoloistKey).toHaveBeenCalledExactlyOnceWith(DEVICE, 'a-key');
    // No wait for the next turn.
    expect(readStatus).toHaveBeenCalledTimes(2);
    expect(heading()).toBe('Spotify');
  });

  it('keeps waiting after the key is saved while the server still names that step', async () => {
    vi.mocked(saveSoloistKey).mockResolvedValue('saved');
    await openAt('soloist_key');
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'a-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await advance(0);
    expect(heading()).toBe('Setting up');
    expect(screen.getByRole('status')).toHaveTextContent('One moment…');
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
  });

  it('says which device to pick in Spotify, by its name once the touchscreen has reported it', async () => {
    await openAt('soloist_sign_in');
    expect(heading()).toBe('Spotify');
    expect(screen.getByText('The touchscreen now needs to sign in to Spotify for the first time.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Open Spotify on this phone and pick the touchscreen in the device list. Then come back to this page.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('the touchscreen', { selector: '.spotify-pick-kiosk span' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Spotify' })).toHaveAttribute('href', 'https://open.spotify.com/');

    serverAt('soloist_sign_in', { soloist_device: 'THE MAX MIX' });
    await advance(POLL_MS);
    const named = screen.getByText('THE MAX MIX', { selector: 'b' });
    expect(named.parentElement).toHaveTextContent(
      'In your Spotify app, select THE MAX MIX as the speaker. Then come back to this page.'
    );
    expect(screen.getByText('THE MAX MIX', { selector: '.spotify-pick-kiosk span' })).toBeInTheDocument();
  });

  it('says the sign-in worked and waits for Continue, rather than moving on by itself', async () => {
    await openAt('soloist_sign_in', { soloist_device: 'THE MAX MIX' });
    serverAt('location');
    await advance(POLL_MS);
    expect(heading()).toBe('Spotify');
    expect(screen.getByRole('status')).toHaveTextContent('Successful');
    expect(screen.getByText('The touchscreen is signed in to Spotify.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open Spotify' })).not.toBeInTheDocument();
    await advance(POLL_MS * 3);
    expect(screen.getByRole('status')).toHaveTextContent('Successful');

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(heading()).toBe('Location');
    expect(document.title).toBe('Location');
    expect(screen.getByText('Where is your touchscreen?')).toBeInTheDocument();
  });

  it('waits for the touchscreen after the location is skipped, and goes on with it', async () => {
    vi.mocked(skipLocation).mockResolvedValue(true);
    await openAt('location');
    serverAt('presence');
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    await advance(0);
    expect(skipLocation).toHaveBeenCalledExactlyOnceWith(DEVICE);
    expect(heading()).toBe('Bluetooth');
  });

  it("says it is waiting for the touchscreen when the server can't be reached, on the pages that wait for it", async () => {
    await openAt('soloist_sign_in');
    vi.mocked(readStatus).mockResolvedValue(null);
    await advance(POLL_MS * (QUIET_FAILURES - 1));
    expect(screen.queryByText(OFFLINE)).not.toBeInTheDocument();
    await advance(POLL_MS);
    expect(screen.getByText(OFFLINE)).toHaveAttribute('role', 'status');
    serverAt('location');
    await advance(POLL_MS);
    // Signed in: it says that, and no longer that it waits.
    expect(screen.queryByText(OFFLINE)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    vi.mocked(readStatus).mockResolvedValue(null);
    await advance(POLL_MS * QUIET_FAILURES);
    // Location's first page says so too.
    expect(screen.getByText(OFFLINE)).toBeInTheDocument();
  });

  it('does not say so over the Soloist key', async () => {
    await openAt('soloist_key');
    vi.mocked(readStatus).mockResolvedValue(null);
    await advance(POLL_MS * QUIET_FAILURES);
    expect(screen.queryByText(OFFLINE)).not.toBeInTheDocument();
  });

  it('shows the key step alone when its address asks for it, following no setup, and says once the key is saved', async () => {
    vi.mocked(saveSoloistKey).mockResolvedValue('saved');
    render(<Wizard deviceId={DEVICE} step="soloist_key" />);
    await advance(0);
    expect(heading()).toBe('Your Spotify Soloist key');
    expect(document.title).toBe('Your Spotify Soloist key');
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'a-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await advance(0);
    expect(saveSoloistKey).toHaveBeenCalledExactlyOnceWith(DEVICE, 'a-key');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Key saved');
    expect(screen.getByText('The touchscreen plays with it from now on. You can close this page.')).toBeInTheDocument();
    expect(document.title).toBe('Key saved');
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    await advance(POLL_MS * 3);
    expect(readStatus).not.toHaveBeenCalled();
  });

  it('shows the location step alone when its address asks for it, with no Skip, and ends once the save is read', async () => {
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: vi.fn() } });
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'saved', saved: { ...SAVED_AT_ONCE } });
    render(<Wizard deviceId={DEVICE} step="location" />);
    await advance(0);
    expect(heading()).toBe('Location');
    expect(document.title).toBe('Location');
    expect(screen.queryByRole('button', { name: 'Skip for now' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Type my postcode' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '0184' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    await advance(0);
    expect(screen.getByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Location saved');
    expect(screen.getByText('The touchscreen uses it from now on. You can close this page.')).toBeInTheDocument();
    expect(document.title).toBe('Location saved');
    expect(closePage).toHaveBeenCalledTimes(1);
    // It follows no setup: nothing asks where the setup stands, before or after, so nothing comes after it.
    await advance(POLL_MS * 3);
    expect(readStatus).not.toHaveBeenCalled();
    expect(skipLocation).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Bluetooth' })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('says the location cannot be changed now when the server will not take the step alone', async () => {
    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: vi.fn<Geolocation['getCurrentPosition']>(found => {
          found({ coords: { latitude: 59.9, longitude: 10.7, accuracy: 20 } } as GeolocationPosition);
        })
      }
    });
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'not_at_step' });
    render(<Wizard deviceId={DEVICE} step="location" />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    await advance(0);
    expect(screen.getByRole('alert')).toHaveTextContent("The touchscreen's location can't be changed right now.");
    await advance(POLL_MS * 3);
    expect(readStatus).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('says the screen is ready, stops asking, and closes the page where the browser lets it', async () => {
    await openAt('done');
    expect(heading()).toBe('All set');
    expect(document.title).toBe('Screen added');
    expect(screen.getByText('Your screen is ready.')).toBeInTheDocument();
    expect(screen.getByText('You can close this page.')).toBeInTheDocument();
    expect(closePage).toHaveBeenCalledTimes(1);
    await advance(POLL_MS * 3);
    expect(readStatus).toHaveBeenCalledTimes(1);

    // Close tries again; still here after it, the button can't either, and goes.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(closePage).toHaveBeenCalledTimes(2);
    await advance(CLOSE_WAIT_MS - 1);
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    await advance(1);
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  });
});
