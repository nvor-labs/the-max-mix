import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WIZARD_DEVICE as DEVICE,
  LONDON_STOPS,
  PHONE_POSITION,
  POSITION_SAVED,
  SAVED_AT_ONCE,
  WALWORTH
} from '../../../e2e/fake-wizard';
import { findPostcode, locationInUs, saveLocation, savePosition } from './api';
import type { PositionAnswer } from './api';
import GuidedLocation, { SLOW_MS } from './GuidedLocation';
import { LOCATE_TIMEOUT_MS } from './Location';

vi.mock('./api', () => ({
  locationInUs: vi.fn(),
  savePosition: vi.fn(),
  findPostcode: vi.fn(),
  saveLocation: vi.fn()
}));

const NO_POSITION = "We couldn't get this phone's location. Type your postcode instead.";
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The browser's location: `getCurrentPosition` finds the phone in Walworth, unless a test says otherwise. */
const getCurrentPosition = vi.fn<Geolocation['getCurrentPosition']>();
const finds: Geolocation['getCurrentPosition'] = found => found({ coords: WALWORTH } as GeolocationPosition);
const refuses: Geolocation['getCurrentPosition'] = (_, failed) => failed?.({ code: 1 } as GeolocationPositionError);

async function open() {
  const onLeft = vi.fn();
  render(<GuidedLocation deviceId={DEVICE} onLeft={onLeft} />);
  await settle();
  return onLeft;
}

/** Taps the button to share where the phone is. */
async function share() {
  fireEvent.click(screen.getByRole('button', { name: 'Share my location' }));
  await settle();
}

/** Types a postcode into the box and sends it. */
async function send(typed: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: typed } });
  fireEvent.click(screen.getByRole('button', { name: 'Use' }));
  await settle();
}

const buttons = () => screen.getAllByRole('button').map(button => button.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(locationInUs).mockResolvedValue(false);
  getCurrentPosition.mockImplementation(finds);
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('where the touchscreen is, in a setup that Claude runs', () => {
  it('asks for it with one button, which shares where the phone is on a tap and never before', async () => {
    vi.mocked(savePosition).mockResolvedValue({ kind: 'saved', saved: POSITION_SAVED });
    const onLeft = await open();
    expect(buttons()).toEqual(['Share my location']);
    expect(getCurrentPosition).not.toHaveBeenCalled();
    await share();
    expect(getCurrentPosition.mock.calls[0]?.[2]).toMatchObject({ timeout: LOCATE_TIMEOUT_MS });
    expect(savePosition).toHaveBeenCalledExactlyOnceWith(DEVICE, WALWORTH);
    expect(onLeft).toHaveBeenCalledExactlyOnceWith(POSITION_SAVED);
  });

  it('asks for a postcode when the phone is refused its location, with a way back to the button', async () => {
    getCurrentPosition.mockImplementation(refuses);
    await open();
    await share();
    expect(screen.getByText(NO_POSITION)).toBeInTheDocument();
    expect(buttons()).toEqual(['Use', 'Back']);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(buttons()).toEqual(['Share my location']);
    expect(screen.getByRole('button')).toBeEnabled();
  });

  it('asks for a postcode at once in a browser with no location to give', async () => {
    vi.stubGlobal('navigator', {});
    await open();
    expect(buttons()).toEqual(['Use']);
  });

  it('offers to type a postcode once finding the phone takes long, and then drops what is found', async () => {
    getCurrentPosition.mockImplementation(() => {});
    const onLeft = await open();
    await share();
    expect(screen.getByRole('status')).toHaveTextContent('Finding where you are…');
    await settle(SLOW_MS - 1);
    expect(buttons()).toEqual(['Share my location']);
    await settle(1);
    expect(buttons()).toEqual(['Share my location', 'Type my postcode']);
    fireEvent.click(screen.getByRole('button', { name: 'Type my postcode' }));
    getCurrentPosition.mock.calls[0]?.[0]({ coords: WALWORTH } as GeolocationPosition);
    await settle();
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(savePosition).not.toHaveBeenCalled();
    expect(onLeft).not.toHaveBeenCalled();
  });

  it.each<[string, PositionAnswer, string, typeof PHONE_POSITION | null]>([
    [
      'none is near',
      { kind: 'no_postcode' },
      "We couldn't find a postcode near you. Type it in instead.",
      PHONE_POSITION
    ],
    ["the position isn't one", { kind: 'no_position' }, NO_POSITION, null],
    [
      "it couldn't be saved",
      { kind: 'problem', problem: 'unavailable' },
      'Something went wrong there. Try again?',
      PHONE_POSITION
    ]
  ])('asks for a postcode when %s, and keeps where the phone is if it knows', async (_, answer, said, phone) => {
    vi.mocked(savePosition).mockResolvedValue(answer);
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'saved', saved: SAVED_AT_ONCE.saved });
    const onLeft = await open();
    await share();
    expect(screen.getByText(said)).toBeInTheDocument();
    await send(' 0184 ');
    expect(findPostcode).toHaveBeenCalledExactlyOnceWith(DEVICE, '0184', phone);
    expect(saveLocation).not.toHaveBeenCalled();
    expect(onLeft).toHaveBeenCalledExactlyOnceWith(SAVED_AT_ONCE.saved);
  });

  it('saves a typed postcode with no stops when there are some near it, without asking', async () => {
    getCurrentPosition.mockImplementation(refuses);
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'stops', stops: LONDON_STOPS });
    vi.mocked(saveLocation).mockResolvedValue({ kind: 'saved', saved: POSITION_SAVED });
    const onLeft = await open();
    await share();
    await send('SE17 2PU');
    expect(saveLocation).toHaveBeenCalledExactlyOnceWith(DEVICE, LONDON_STOPS.postcode, [], null);
    expect(onLeft).toHaveBeenCalledExactlyOnceWith(POSITION_SAVED);
  });

  it('says what was wrong with a typed postcode, and keeps it in the box', async () => {
    getCurrentPosition.mockImplementation(refuses);
    const onLeft = await open();
    await share();
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'problem', problem: 'unknown', us: true });
    await send('99999');
    expect(screen.getByRole('alert')).toHaveTextContent("Hmm, we couldn't find that ZIP code.");
    expect(screen.getByRole('textbox', { name: 'ZIP code' })).toHaveValue('99999');
    vi.mocked(findPostcode).mockResolvedValue({ kind: 'not_at_step' });
    await send('10036');
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong there. Try again?');
    expect(screen.getByRole('textbox')).toHaveValue('10036');
    expect(onLeft).not.toHaveBeenCalled();
  });

  it('calls it a ZIP code where the touchscreen seems to be in the US', async () => {
    vi.mocked(locationInUs).mockResolvedValue(true);
    vi.stubGlobal('navigator', {});
    await open();
    expect(screen.getByRole('heading')).toHaveTextContent("What's your ZIP code?");
  });
});
