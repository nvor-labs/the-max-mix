// cspell:ignore posisjonen berøringsskjermen
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupPhoneRequest, SetupStatus } from 'countdown-api';
import { POSITION_SAVED, WALWORTH } from '../../../e2e/fake-wizard';
import { LanguageContext } from '../i18n/language';
import { deferred } from '../test/deferred';
import { leaveSpotifyLogin, locationInUs, ownerEmail, readStatus, savePosition, spotifySignIn } from './api';
import type { Saved } from './api';
import { closePage, goTo } from './browser';
import { ARRIVED_MS } from './GuidedSetup';
import { POLL_MS, QUIET_FAILURES } from './useSetupPolling';
import Wizard from './Wizard';

vi.mock('./api', () => ({
  readStatus: vi.fn(),
  spotifySignIn: vi.fn(),
  ownerEmail: vi.fn(),
  leaveSpotifyLogin: vi.fn(),
  locationInUs: vi.fn(),
  savePosition: vi.fn()
}));
vi.mock('./browser', () => ({ goTo: vi.fn(), closePage: vi.fn() }));

const DEVICE = '0a1b2c3d4e5f';
const LOOK = 'Look at the touchscreen';
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A new request of that kind, with an id of its own as the touchscreen gives each. */
let requests = 0;
function newRequest(kind: SetupPhoneRequest['kind']): SetupPhoneRequest {
  requests += 1;
  return { id: requests.toString(16).padStart(16, '0'), kind };
}

/** What the server says next of the setup that Claude runs. */
const says = (more: Partial<SetupStatus> = {}) =>
  vi.mocked(readStatus).mockResolvedValue({ step: 'spotify', guided: true, done: ['account'], ...more });

/** The phone is asked for that from the next status on. */
async function ask(kind: SetupPhoneRequest['kind']) {
  says({ phone_request: newRequest(kind) });
  await advance(POLL_MS);
}

/** The wizard for a setup that Claude runs, once the server has said so. */
async function open(more: Partial<SetupStatus> = {}) {
  says(more);
  render(<Wizard deviceId={DEVICE} />);
  await advance(0);
}

const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
/** The line the page says about itself: some are a status, and no heading to the tests. */
const lead = () => document.querySelector('h2')?.textContent;
const type = (label: string, typed: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: typed } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(locationInUs).mockResolvedValue(false);
  vi.mocked(leaveSpotifyLogin).mockResolvedValue('saved');
  // The browser finds the phone in Walworth.
  const getCurrentPosition = (found: PositionCallback) => found({ coords: WALWORTH } as GeolocationPosition);
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the phone in a setup that Claude runs', () => {
  it.each(['account', 'spotify', 'soloist_key', 'soloist_sign_in', 'location', 'presence'] as const)(
    'says to look at the touchscreen while nothing is asked for, with the step at %s',
    async step => {
      await open({ step });
      expect(heading()).toBe('Setting up');
      expect(screen.getByRole('status')).toHaveTextContent(LOOK);
      expect(spotifySignIn).not.toHaveBeenCalled();
      expect(goTo).not.toHaveBeenCalled();
    }
  );

  it('leaves the email typed for the touchscreen, says it arrived, and waits for the next request', async () => {
    await open();
    await ask('spotify_email');
    expect([heading(), lead()]).toEqual(['Spotify', 'What is your Spotify email?']);
    expect(screen.getByLabelText('Email')).toHaveValue('');
    type('Email', 'ada@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await advance(0);
    expect(leaveSpotifyLogin).toHaveBeenCalledExactlyOnceWith(DEVICE, 'email', 'ada@example.com');
    expect(screen.getByRole('status')).toHaveTextContent('Got your email');
    // The server may still say that it waits, in an answer from before.
    await advance(ARRIVED_MS - 1);
    expect(lead()).toBe('Got your email');
    await advance(1);
    expect(lead()).toBe(LOOK);
    await ask('spotify_code');
    expect(lead()).toBe('Enter the code from Spotify');
  });

  it('sends the email they are signed in with by itself when they said that is the one', async () => {
    vi.mocked(ownerEmail).mockResolvedValue('ada@example.com');
    const leaving = deferred<Saved>();
    vi.mocked(leaveSpotifyLogin).mockReturnValue(leaving.promise);
    await open({ phone_request: newRequest('spotify_email_known') });
    expect(lead()).toBe('Sending your email to the touchscreen…');
    // Once, however often the status is read meanwhile.
    await advance(2 * POLL_MS);
    expect(leaveSpotifyLogin).toHaveBeenCalledExactlyOnceWith(DEVICE, 'email', 'ada@example.com');
    leaving.resolve('saved');
    await advance(0);
    expect(lead()).toBe('Got your email');
  });

  it("asks for the email when the login doesn't say it, or it couldn't be sent", async () => {
    vi.mocked(ownerEmail).mockResolvedValue(null);
    await open({ phone_request: newRequest('spotify_email_known') });
    expect(lead()).toBe('What is your Spotify email?');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(leaveSpotifyLogin).not.toHaveBeenCalled();

    vi.mocked(ownerEmail).mockResolvedValue('ada@example.com');
    vi.mocked(leaveSpotifyLogin).mockResolvedValueOnce('failed');
    await ask('spotify_email_known');
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong there. Try again?');
    expect(screen.getByLabelText('Email')).toHaveValue('ada@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await advance(0);
    expect(lead()).toBe('Got your email');
  });

  it("doesn't send the known email once something else is asked for", async () => {
    const login = deferred<string | null>();
    vi.mocked(ownerEmail).mockReturnValue(login.promise);
    await open({ phone_request: newRequest('spotify_email_known') });
    await ask('location');
    login.resolve('ada@example.com');
    await advance(0);
    expect(leaveSpotifyLogin).not.toHaveBeenCalled();
    expect(lead()).toBe('Where is your touchscreen?');
  });

  it('sends the code as soon as it is whole, and says what is wrong with one', async () => {
    await open({ phone_request: newRequest('spotify_code') });
    expect(screen.getByLabelText('Code')).toHaveAttribute('autocomplete', 'one-time-code');
    type('Code', '49205');
    await advance(0);
    expect(leaveSpotifyLogin).not.toHaveBeenCalled();
    vi.mocked(leaveSpotifyLogin).mockResolvedValueOnce('invalid');
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    await advance(0);
    expect(screen.getByRole('alert')).toHaveTextContent('The code is six digits.');
    type('Code', '492057');
    await advance(0);
    expect(leaveSpotifyLogin).toHaveBeenLastCalledWith(DEVICE, 'code', '492057');
    expect(lead()).toBe('Got the code');
  });

  it('shows a new request at once in place of the old, with nothing of what was typed', async () => {
    await open({ phone_request: newRequest('spotify_code') });
    type('Code', '492');
    // Again for the same request, which leaves what they have typed.
    await advance(POLL_MS);
    expect(screen.getByLabelText('Code')).toHaveValue('492');
    await ask('spotify_code');
    expect(screen.getByLabelText('Code')).toHaveValue('');
    type('Code', '492');
    await ask('location');
    expect([heading(), lead()]).toEqual(['Location', 'Where is your touchscreen?']);
    says();
    await advance(POLL_MS);
    expect(lead()).toBe(LOOK);
  });

  it('says nothing of an answer that comes after something else was asked for', async () => {
    const leaving = deferred<Saved>();
    vi.mocked(leaveSpotifyLogin).mockReturnValue(leaving.promise);
    await open({ phone_request: newRequest('spotify_email') });
    type('Email', 'ada@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await ask('location');
    leaving.resolve('saved');
    await advance(0);
    expect(lead()).toBe('Where is your touchscreen?');
  });

  it('says which postcode and town the location became', async () => {
    vi.mocked(savePosition).mockResolvedValue({ kind: 'saved', saved: POSITION_SAVED });
    await open({ phone_request: newRequest('location') });
    fireEvent.click(screen.getByRole('button', { name: 'Share my location' }));
    await advance(0);
    expect(lead()).toBe('Location saved');
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['SE17 2PU', 'London']);
  });

  it('ends once the setup has finished, and asks no more', async () => {
    await open({ phone_request: newRequest('location') });
    says({ step: 'done' });
    await advance(POLL_MS);
    expect([heading(), lead()]).toEqual(['All set', 'Your screen is ready.']);
    expect(document.title).toBe('Screen added');
    expect(closePage).toHaveBeenCalled();
    vi.mocked(readStatus).mockClear();
    await advance(5 * POLL_MS);
    expect(readStatus).not.toHaveBeenCalled();
  });

  it("says so when the server can't be reached, and keeps what it asks for", async () => {
    const offline = 'Waiting for the touchscreen. Check that it is switched on and online.';
    await open();
    vi.mocked(readStatus).mockResolvedValue(null);
    await advance(QUIET_FAILURES * POLL_MS);
    expect(screen.getByText(offline)).toBeInTheDocument();
    await ask('spotify_email');
    vi.mocked(readStatus).mockResolvedValue(null);
    await advance(QUIET_FAILURES * POLL_MS);
    expect(lead()).toBe('What is your Spotify email?');
    expect(screen.queryByText(offline)).not.toBeInTheDocument();
  });

  it('follows the steps again when Claude no longer runs the setup, and back', async () => {
    await open();
    vi.mocked(readStatus).mockResolvedValue({ step: 'presence' });
    await advance(POLL_MS);
    expect(heading()).toBe('Bluetooth');
    says();
    await advance(POLL_MS);
    expect(lead()).toBe(LOOK);
  });

  it('speaks English on a Norwegian phone too, as the guide does', async () => {
    says();
    render(
      <LanguageContext value="nb">
        <Wizard deviceId={DEVICE} />
      </LanguageContext>
    );
    await advance(0);
    expect(lead()).toBe(LOOK);
    await ask('location');
    expect(screen.getByRole('button', { name: 'Share my location' })).toBeInTheDocument();
  });
});
