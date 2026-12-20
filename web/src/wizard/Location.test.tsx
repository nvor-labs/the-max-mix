// cspell:ignore GZZLUEAC
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WIZARD_DEVICE as DEVICE,
  LONDON_STOPS,
  LOS_ANGELES_STOPS,
  NEW_YORK_STOPS,
  PHONE_POSITION,
  POSTCODES_NEAR,
  SAVED_AT_ONCE,
  savedLocation,
  WALWORTH
} from '../../../e2e/fake-wizard';
import { deferred } from '../test/deferred';
import { findPostcode, locationInUs, postcodesNear, saveLocation, skipLocation } from './api';
import type { Found } from './api';
import Location, { LOCATE_MAXIMUM_AGE_MS, LOCATE_TIMEOUT_MS } from './Location';

vi.mock('./api', () => ({
  locationInUs: vi.fn(),
  postcodesNear: vi.fn(),
  findPostcode: vi.fn(),
  saveLocation: vi.fn(),
  skipLocation: vi.fn()
}));

const SAVED = savedLocation(1);
/** A ZIP code near a phone in New York, as the server answers one. */
const ZIP_NEAR = { postcode: '10036', latitude: 40.7602, longitude: -73.9932, distance: 310, country: 'US' as const };

/** The contract's example stop of London's with that name. */
function londonStop(name: string) {
  const stop = [...LONDON_STOPS.stations, ...LONDON_STOPS.bus_stops].find(candidate => candidate.name.startsWith(name));
  if (!stop) throw new Error(`No stop named ${name} in setup_wizard.json`);
  return stop;
}

/** The browser's location: `getCurrentPosition` finds the phone in Walworth, unless a test says otherwise. */
const getCurrentPosition = vi.fn<Geolocation['getCurrentPosition']>();

function open(isQuiet = false, isAlone = false) {
  const on = { onSaved: vi.fn(), onContinue: vi.fn(), onSkipped: vi.fn(), onMoved: vi.fn() };
  render(<Location deviceId={DEVICE} isQuiet={isQuiet} isAlone={isAlone} {...on} />);
  return on;
}

/** Types a postcode into the box and sends it. */
function send(typed: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: typed } });
  fireEvent.click(screen.getByRole('button', { name: 'Use' }));
}

/** Finds the phone, and picks `name` from the postcodes near it: the stops near that, saved with Kennington ticked. */
async function pickAndSave(name: string) {
  vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: POSTCODES_NEAR });
  vi.mocked(findPostcode).mockResolvedValue({ kind: 'stops', stops: LONDON_STOPS });
  vi.mocked(saveLocation).mockResolvedValue({ kind: 'saved', saved: SAVED });
  open();
  fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
  fireEvent.click(await screen.findByRole('button', { name }));
  fireEvent.click(await screen.findByRole('checkbox', { name: /Kennington/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
}

/** Opens the box from the first page and sends a postcode, which the server answers with `answer`. */
async function typeFor(answer: Found, typed = 'SE17 2PU') {
  vi.mocked(findPostcode).mockResolvedValue(answer);
  fireEvent.click(await screen.findByRole('button', { name: /^Type my/ }));
  send(typed);
}

beforeEach(() => {
  vi.mocked(locationInUs).mockResolvedValue(false);
  getCurrentPosition.mockImplementation(found => {
    found({ coords: WALWORTH } as GeolocationPosition);
  });
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Location', () => {
  it('asks where the touchscreen is, with three ways to answer', () => {
    open();
    expect(screen.getByRole('heading', { name: 'Where is your touchscreen?' })).toBeInTheDocument();
    expect(
      screen.getByText('It shows the weather, local notices and live departures for where it is.')
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
      'Use my location',
      'Type my postcode',
      'Skip for now'
    ]);
    // Never asked before the tap.
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('says ZIP code where the place seems to be in the US', async () => {
    vi.mocked(locationInUs).mockResolvedValue(true);
    open();
    expect(await screen.findByRole('button', { name: 'Type my ZIP code' })).toBeInTheDocument();
    expect(locationInUs).toHaveBeenCalledWith(DEVICE);
    fireEvent.click(screen.getByRole('button', { name: 'Type my ZIP code' }));
    expect(screen.getByRole('heading', { name: "What's your ZIP code?" })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'ZIP code' })).toBeInTheDocument();
  });

  it('has no Use my location where the browser cannot say where the phone is', () => {
    vi.stubGlobal('navigator', {});
    open();
    expect(screen.queryByRole('button', { name: 'Use my location' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Type my postcode' })).toBeInTheDocument();
  });

  it('says it is waiting for the touchscreen on its first page only', () => {
    open(true);
    const offline = 'Waiting for the touchscreen. Check that it is switched on and online.';
    expect(screen.getByText(offline)).toHaveAttribute('role', 'status');
    fireEvent.click(screen.getByRole('button', { name: 'Type my postcode' }));
    expect(screen.queryByText(offline)).not.toBeInTheDocument();
  });

  it("finds the phone on a tap, and offers the postcodes near it: the server's first, then the rest in order", async () => {
    const near = deferred<Awaited<ReturnType<typeof postcodesNear>>>();
    vi.mocked(postcodesNear).mockReturnValue(near.promise);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(getCurrentPosition).toHaveBeenCalledExactlyOnceWith(expect.any(Function), expect.any(Function), {
      enableHighAccuracy: true,
      timeout: LOCATE_TIMEOUT_MS,
      maximumAge: LOCATE_MAXIMUM_AGE_MS
    });
    expect(LOCATE_TIMEOUT_MS).toBe(15_000);
    expect(LOCATE_MAXIMUM_AGE_MS).toBe(60_000);
    expect(screen.getByRole('status')).toHaveTextContent('Finding where you are…');
    expect(screen.getByRole('button', { name: 'Use my location' })).toBeDisabled();
    expect(postcodesNear).toHaveBeenCalledExactlyOnceWith(DEVICE, WALWORTH);

    // As the server found them, nearest first: the wizard puts all but the first in alphabetical order.
    expect(POSTCODES_NEAR.map(found => found.postcode)).toEqual([
      'SE17 2PU',
      'SE17 2PT',
      'SE17 2PX',
      'SE17 2AS',
      'SE17 2GS'
    ]);
    near.resolve({ kind: 'postcodes', postcodes: POSTCODES_NEAR });
    expect(await screen.findByRole('heading', { name: 'Is this your postcode?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Our best guess SE17 2PU' })).toHaveClass('is-best');
    expect(screen.getByText('Or one of these nearby?')).toBeInTheDocument();
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
      'Our best guess SE17 2PU',
      'SE17 2AS',
      'SE17 2GS',
      'SE17 2PT',
      'SE17 2PX',
      'Not here? Type it in',
      'Skip for now'
    ]);

    vi.mocked(findPostcode).mockResolvedValue({ kind: 'stops', stops: LONDON_STOPS });
    fireEvent.click(screen.getByRole('button', { name: 'SE17 2PT' }));
    expect(await screen.findByText('Tap the stops you use most.')).toBeInTheDocument();
    expect(findPostcode).toHaveBeenCalledExactlyOnceWith(DEVICE, 'SE17 2PT', PHONE_POSITION);
  });

  it('says it is finding the stops near a postcode, tapped or typed, until the server answers', async () => {
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: POSTCODES_NEAR });
    const tapped = deferred<Found>();
    vi.mocked(findPostcode).mockReturnValue(tapped.promise);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    fireEvent.click(await screen.findByRole('button', { name: 'SE17 2PT' }));
    expect(screen.getByRole('status')).toHaveTextContent('Finding stops near SE17 2PT…');
    // Nothing is left to tap twice.
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    tapped.resolve({ kind: 'problem', problem: 'unavailable' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong there. Try again?');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    const typed = deferred<Found>();
    vi.mocked(findPostcode).mockReturnValue(typed.promise);
    send(' se17 2pu ');
    expect(screen.getByRole('status')).toHaveTextContent('Finding stops near SE17 2PU…');
    typed.resolve({ kind: 'stops', stops: LONDON_STOPS });
    expect(await screen.findByText('Tap the stops you use most.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('sends where the phone found itself, without its accuracy, with the best guess and its save', async () => {
    await pickAndSave('Our best guess SE17 2PU');
    expect(findPostcode).toHaveBeenCalledExactlyOnceWith(DEVICE, 'SE17 2PU', PHONE_POSITION);
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(
      DEVICE,
      LONDON_STOPS.postcode,
      [londonStop('Kennington').value],
      PHONE_POSITION
    );
  });

  it('sends where the phone found itself with another postcode near it, and its save', async () => {
    await pickAndSave('SE17 2PT');
    expect(findPostcode).toHaveBeenCalledExactlyOnceWith(DEVICE, 'SE17 2PT', PHONE_POSITION);
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(
      DEVICE,
      LONDON_STOPS.postcode,
      [londonStop('Kennington').value],
      PHONE_POSITION
    );
  });

  it('sends nothing of where the phone is with a typed postcode, or its save', async () => {
    vi.mocked(saveLocation).mockResolvedValue({ kind: 'saved', saved: SAVED });
    open();
    await typeFor({ kind: 'stops', stops: LONDON_STOPS });
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
    expect(findPostcode).toHaveBeenCalledExactlyOnceWith(DEVICE, 'SE17 2PU', null);
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(DEVICE, LONDON_STOPS.postcode, [], null);
  });

  it('keeps where the phone found itself with a postcode typed after it, however far, until it is asked again', async () => {
    // In London, setting up a touchscreen in New York: the postcode is New York's, the bike map at the phone.
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: POSTCODES_NEAR });
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'problem', problem: 'unavailable' });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Not here? Type it in' }));
    send('10036');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(findPostcode).toHaveBeenLastCalledWith(DEVICE, '10036', PHONE_POSITION);
    // The box again after a problem still has the phone's position.
    send('10036');
    await waitFor(() => expect(findPostcode).toHaveBeenCalledTimes(2));
    expect(findPostcode).toHaveBeenLastCalledWith(DEVICE, '10036', PHONE_POSITION);

    // Back on the first page, typing without asking the phone sends none.

    vi.mocked(findPostcode).mockResolvedValue({ kind: 'stops', stops: NEW_YORK_STOPS });
    vi.mocked(saveLocation).mockResolvedValue({ kind: 'saved', saved: SAVED });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Type my postcode' }));
    send('10036');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
    expect(findPostcode).toHaveBeenLastCalledWith(DEVICE, '10036', null);
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(DEVICE, NEW_YORK_STOPS.postcode, [], null);
  });

  it('offers the one ZIP code near, with no others, and the box for another', async () => {
    // A ZIP code by its own country, whatever the touchscreen seemed to be in.
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: [ZIP_NEAR] });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(await screen.findByRole('heading', { name: 'Is this your ZIP code?' })).toBeInTheDocument();
    expect(screen.queryByText('Or one of these nearby?')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Not here? Type it in' }));
    expect(screen.getByRole('textbox', { name: 'ZIP code' })).toHaveValue('');
  });

  it('asks to type the postcode when the phone will not say where it is', () => {
    getCurrentPosition.mockImplementation((_found, refused) => {
      refused?.({ code: 1 } as GeolocationPositionError);
    });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(screen.getByRole('heading', { name: "What's your postcode?" })).toBeInTheDocument();
    expect(screen.getByText("We couldn't get this phone's location. Type your postcode instead.")).toBeInTheDocument();
    expect(postcodesNear).not.toHaveBeenCalled();
    // Back is the first page again, where the phone can be asked once more.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Use my location' })).toBeEnabled();
    expect(screen.queryByText('Finding where you are…')).not.toBeInTheDocument();
  });

  it('stays on the box when the phone finds itself after the owner chose to type', async () => {
    let found: PositionCallback = () => {};
    getCurrentPosition.mockImplementation(callback => {
      found = callback;
    });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    fireEvent.click(screen.getByRole('button', { name: 'Type my postcode' }));
    found({ coords: WALWORTH } as GeolocationPosition);
    await act(() => Promise.resolve());
    expect(postcodesNear).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: "What's your postcode?" })).toBeInTheDocument();
    // Back is the first page again, where the phone can be asked once more.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Use my location' })).toBeEnabled();
    expect(screen.queryByText('Finding where you are…')).not.toBeInTheDocument();
  });

  it('stays on the box when the postcodes near the phone come after the owner chose to type', async () => {
    const near = deferred<Awaited<ReturnType<typeof postcodesNear>>>();
    vi.mocked(postcodesNear).mockReturnValue(near.promise);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    fireEvent.click(screen.getByRole('button', { name: 'Type my postcode' }));
    near.resolve({ kind: 'postcodes', postcodes: POSTCODES_NEAR });
    await act(() => near.promise);
    expect(screen.getByRole('heading', { name: "What's your postcode?" })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Is this your postcode?' })).not.toBeInTheDocument();
  });

  it('keeps where the phone found itself when no postcode is near it, as in Norway, for the postcode typed and its save', async () => {
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: [] });
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'stops', stops: LONDON_STOPS });
    vi.mocked(saveLocation).mockResolvedValue({ kind: 'saved', saved: SAVED });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(await screen.findByText("We couldn't find a postcode near you. Type it in instead.")).toBeInTheDocument();
    send('0184');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
    expect(findPostcode).toHaveBeenCalledExactlyOnceWith(DEVICE, '0184', PHONE_POSITION);
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(DEVICE, LONDON_STOPS.postcode, [], PHONE_POSITION);
  });

  it('has no Skip when it is the step alone, on any page', async () => {
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: POSTCODES_NEAR });
    open(false, true);
    expect(screen.getByRole('button', { name: 'Use my location' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Skip/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(await screen.findByRole('button', { name: 'Not here? Type it in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Skip/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Not here? Type it in' }));
    expect(screen.queryByRole('button', { name: /Skip/ })).not.toBeInTheDocument();
  });

  it('asks to type it when the server finds no postcode near, takes no position, or does not answer', async () => {
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: [] });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(await screen.findByText("We couldn't find a postcode near you. Type it in instead.")).toBeInTheDocument();

    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'no_position' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(
      await screen.findByText("We couldn't get this phone's location. Type your postcode instead.")
    ).toBeInTheDocument();

    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'problem', problem: 'unavailable' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong there. Try again?');
  });

  it('with no postcode near, calls it what the server said of where the touchscreen seems to be', async () => {
    vi.mocked(locationInUs).mockResolvedValue(true);
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'postcodes', postcodes: [] });
    open();
    // A typed one that isn't a ZIP code, which the server says: the words follow it.
    await typeFor({ kind: 'problem', problem: 'not_a_postcode', us: false }, 'nope');
    expect(await screen.findByRole('textbox', { name: 'Postcode' })).toBeInTheDocument();
    // None found says nothing of the country, so it is the touchscreen's again.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(await screen.findByText("We couldn't find a ZIP code near you. Type it in instead.")).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'ZIP code' })).toBeInTheDocument();
  });

  it('says the setup has moved on when the server says it is not at this step', async () => {
    vi.mocked(postcodesNear).mockResolvedValue({ kind: 'not_at_step' });
    const { onMoved } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    await waitFor(() => {
      expect(onMoved).toHaveBeenCalledTimes(1);
    });
    await typeFor({ kind: 'not_at_step' });
    await waitFor(() => {
      expect(onMoved).toHaveBeenCalledTimes(2);
    });
    // Back on the box it was sent from, not waiting for an answer that has come.
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('says what was wrong with a typed postcode, in the words for where it seems to be, and keeps it in the box', async () => {
    open();
    await typeFor({ kind: 'problem', problem: 'unknown', us: true }, ' 00000 ');
    expect(await screen.findByRole('alert')).toHaveTextContent("Hmm, we couldn't find that ZIP code.");
    expect(findPostcode).toHaveBeenCalledExactlyOnceWith(DEVICE, '00000', null);
    expect(screen.getByRole('heading', { name: "What's your ZIP code?" })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'ZIP code' })).toHaveValue(' 00000 ');

    vi.mocked(findPostcode).mockResolvedValue({ kind: 'problem', problem: 'not_a_postcode', us: false });
    send('nope');
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "That doesn't look like a UK or Norwegian postcode, or a US ZIP code."
      );
    });
    expect(screen.getByRole('textbox', { name: 'Postcode' })).toHaveValue('nope');

    // No word on the country: the words stay as they were.
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'problem', problem: 'unavailable' });
    send('SE17 2PU');
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong there. Try again?');
    });
    expect(screen.getByRole('textbox', { name: 'Postcode' })).toHaveValue('SE17 2PU');
  });

  it('lists the stops near a London postcode, and saves the ones ticked', async () => {
    const { onSaved, onContinue } = open();
    await typeFor({ kind: 'stops', stops: LONDON_STOPS });
    expect(
      await screen.findByRole('heading', { name: 'The touchscreen can show live bus and Tube times' })
    ).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map(title => title.textContent)).toEqual([
      'Stations',
      'Bus stops'
    ]);
    expect(screen.queryByText('Data: LA Metro')).not.toBeInTheDocument();
    // Drawn here from what the server found: a station's name without "Underground Station", a Tube line in TfL's
    // colours, a bus stop with its letter and its routes in bus red, the rest counted, and how far each is.
    expect(screen.getByText('Kennington')).toHaveClass('stop-name');
    expect(screen.getByText('Elephant & Castle')).toHaveClass('stop-name');
    expect(screen.getByText('Bakerloo')).toHaveStyle({ background: '#a45a2a', color: '#fff' });
    expect(screen.getByText('Bakerloo')).not.toHaveClass('is-bullet');
    expect(screen.getAllByText('Northern')).toHaveLength(2);
    expect(screen.getByText('W')).toHaveClass('stop-letter');
    expect(screen.getByText('W')).not.toHaveClass('is-plain');
    expect(screen.getByText('42')).toHaveClass('chip', 'is-bus');
    expect(screen.getByText('+3')).toHaveClass('chip', 'is-more');
    expect(screen.getAllByText('12', { selector: '.chip.is-bus' })).toHaveLength(1);
    expect(screen.queryByText('N89')).not.toBeInTheDocument();
    expect(screen.getByText('140 m')).toHaveClass('stop-distance');
    expect(screen.getByText('1.1 km')).toHaveClass('stop-distance');

    const kennington = screen.getByRole('checkbox', { name: /Kennington/ });
    const portlandStreet = screen.getByRole('checkbox', { name: /Portland Street/ });
    fireEvent.click(kennington);
    fireEvent.click(portlandStreet);
    fireEvent.click(kennington);
    fireEvent.click(screen.getByRole('checkbox', { name: /Elephant & Castle/ }));
    expect(kennington).not.toBeChecked();
    expect(portlandStreet).toBeChecked();

    vi.mocked(saveLocation).mockResolvedValue({ kind: 'saved', saved: SAVED });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
    // The postcode as the server found it, and each ticked result's `value`, in the order they were ticked.
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(
      DEVICE,
      LONDON_STOPS.postcode,
      [
        { source: 'tfl', id: '490011132W' },
        { source: 'tfl', id: '940GZZLUEAC' }
      ],
      null
    );
    expect(londonStop('Portland Street').value).toEqual({ source: 'tfl', id: '490011132W' });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['SE17 2PU', 'London', '1 stop']);
    expect(
      screen.getByText("You can change these, or add more stops, in the touchscreen's settings whenever you like.")
    ).toBeInTheDocument();
    expect(onContinue).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("draws New York's subway lines as bullets, with no bus stops", async () => {
    open();
    await typeFor({ kind: 'stops', stops: NEW_YORK_STOPS }, '10036');
    expect(
      await screen.findByRole('heading', { name: 'The touchscreen can show live subway times' })
    ).toBeInTheDocument();
    expect(screen.getByText('N')).toHaveClass('chip', 'is-bullet');
    expect(screen.getByText('N')).toHaveStyle({ background: '#fccc0a', color: '#000' });
    expect(screen.getByText('560 m')).toHaveClass('stop-distance');
    expect(screen.getAllByRole('heading', { level: 3 }).map(title => title.textContent)).toEqual(['Stations']);

    // A postcode in the United States is a ZIP code, whatever the touchscreen seemed to be in.
    vi.mocked(saveLocation).mockResolvedValue({ kind: 'problem', problem: 'unavailable' });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('textbox', { name: 'ZIP code' })).toHaveValue('10036');
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(DEVICE, NEW_YORK_STOPS.postcode, [], null);
  });

  it("draws LA Metro's bus lines plain, and credits Metro", async () => {
    open();
    await typeFor({ kind: 'stops', stops: LOS_ANGELES_STOPS }, '90017');
    expect(
      await screen.findByRole('heading', { name: 'The touchscreen can show live Metro times' })
    ).toBeInTheDocument();
    // A Metro Rail station's name without its "Station", and its lines as letters in circles, in Metro's colours.
    expect(screen.getByText('7th Street / Metro Center')).toHaveClass('stop-name');
    expect(screen.getByText('E')).toHaveClass('chip', 'is-bullet');
    expect(screen.getByText('E')).toHaveStyle({ background: '#fdb913', color: '#000' });
    expect(screen.getByText('SB')).toHaveClass('stop-letter', 'is-plain');
    expect(screen.getByText('720')).toHaveClass('chip', 'is-plain');
    expect(screen.getByText('720')).not.toHaveClass('is-bus');
    expect(screen.getByText('Data: LA Metro')).toBeInTheDocument();
  });

  it('lists bus stops alone where no station is near, one with no letter', async () => {
    open();
    await typeFor({
      kind: 'stops',
      stops: { ...LONDON_STOPS, stations: [], bus_stops: [{ ...londonStop('Portland Street'), letter: '' }] }
    });
    expect(await screen.findByText('Portland Street')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map(title => title.textContent)).toEqual(['Bus stops']);
    expect(screen.queryByText('W')).not.toBeInTheDocument();
  });

  it('says what was saved at once where no stop is near the postcode', async () => {
    const { onSaved } = open();
    await typeFor({ kind: 'saved', saved: SAVED_AT_ONCE.saved }, '0150');
    expect(await screen.findByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['0150', 'Oslo', 'No stops yet']);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('leaves out the place when the weather stayed as it was', async () => {
    open();
    await typeFor({ kind: 'saved', saved: { ...SAVED_AT_ONCE.saved, place: null } }, '0150');
    expect(await screen.findByRole('heading', { name: "You're all set!" })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['0150', 'No stops yet']);
  });

  it('counts several stops, and goes back to the box when the save is refused', async () => {
    open();
    await typeFor({ kind: 'stops', stops: LONDON_STOPS });
    await screen.findByText('Tap the stops you use most.');
    vi.mocked(saveLocation).mockResolvedValue({ kind: 'problem', problem: 'unavailable' });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong there. Try again?');
    expect(saveLocation).toHaveBeenCalledWith(DEVICE, LONDON_STOPS.postcode, [], null);
    expect(screen.getByRole('textbox', { name: 'Postcode' })).toHaveValue('SE17 2PU');

    vi.mocked(findPostcode).mockResolvedValue({ kind: 'saved', saved: { ...SAVED, stop_count: 3 } });
    send('SE17 2PU');
    expect(await screen.findByText('3 stops')).toBeInTheDocument();
  });

  it('skips for now, once, and stays when the server did not take it', async () => {
    const skipped = deferred<boolean>();
    vi.mocked(skipLocation).mockReturnValue(skipped.promise);
    const { onSkipped } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeDisabled();
    skipped.resolve(false);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Skip for now' })).toBeEnabled();
    });
    expect(onSkipped).not.toHaveBeenCalled();

    vi.mocked(skipLocation).mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    await waitFor(() => {
      expect(onSkipped).toHaveBeenCalledTimes(1);
    });
    expect(skipLocation).toHaveBeenCalledWith(DEVICE);
  });

  it('says nothing of a skip, a save or a postcode answered after the step was left', async () => {
    const skipped = deferred<boolean>();
    vi.mocked(skipLocation).mockReturnValue(skipped.promise);
    const on = { onSaved: vi.fn(), onContinue: vi.fn(), onSkipped: vi.fn(), onMoved: vi.fn() };
    const skipping = render(<Location deviceId={DEVICE} isQuiet={false} {...on} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    skipping.unmount();
    skipped.resolve(true);

    const found = deferred<Found>();
    vi.mocked(findPostcode).mockReturnValue(found.promise);
    const finding = render(<Location deviceId={DEVICE} isQuiet={false} {...on} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Type my/ }));
    send('SE17 2PU');
    finding.unmount();
    found.resolve({ kind: 'saved', saved: SAVED });
    await act(() => Promise.resolve());

    expect(on.onSkipped).not.toHaveBeenCalled();
    expect(on.onSaved).not.toHaveBeenCalled();
  });

  it('drops the answer about the country once it is gone', async () => {
    const inUs = deferred<boolean>();
    vi.mocked(locationInUs).mockReturnValue(inUs.promise);
    const on = { onSaved: vi.fn(), onContinue: vi.fn(), onSkipped: vi.fn(), onMoved: vi.fn() };
    const { unmount } = render(<Location deviceId={DEVICE} isQuiet={false} {...on} />);
    unmount();
    inUs.resolve(true);
    await Promise.resolve();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
