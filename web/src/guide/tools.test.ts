import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DepartureStop, SetupPart } from 'countdown-api';
import type { GuideTools, ToolCall } from '../../../shared/src/guide';
import { stopsNearby } from '../countdown/setupStops';
import type { PersonOnKiosk } from '../spotify/auth';
import type { PhoneSearch } from './Runners';
import { runTool } from './tools';
import type { Desk, Open } from './tools';

vi.mock('../countdown/registration', () => ({ setupStatus: vi.fn(), sendSetupReport: vi.fn() }));
vi.mock('../countdown/config', () => ({ loadDeviceConfig: vi.fn() }));
vi.mock('../countdown/setupStops', () => ({ stopsNearby: vi.fn(), saveStops: vi.fn() }));

const MAX: PersonOnKiosk = {
  spotifyId: 'max',
  name: 'Max Power',
  imageUrl: '',
  phoneAddress: '',
  active: true,
  signedIn: true
};
const IPHONE = { id: '1', address: '1C:3C:78:F2:61:1D', name: 'Max’s iPhone' };

const show = vi.fn<(open: Open) => void>();
const ask = vi.fn<Desk['ask']>();
const readKey = vi.fn();
const stopKey = vi.fn();
const pair = vi.fn();
const SEARCH: PhoneSearch = { phones: [IPHONE], pairing: { state: 'scanning', secondsLeft: 9, nearby: [] }, pair };

/** The setup with `done` done and `open` open. */
const desk = (
  done: readonly SetupPart[],
  { open = 'nothing', ...change }: Partial<Omit<Desk, 'open'>> & { open?: Open } = {}
): Desk => ({
  isOwned: done.includes('account'),
  person: done.includes('spotify') ? MAX : undefined,
  done,
  open: () => open,
  asked: undefined,
  isCodeWanted: false,
  isReadingKey: false,
  isKeyShown: false,
  phoneSearch: null,
  stops: new Map<string, DepartureStop>(),
  show,
  readKey,
  stopKey,
  ask,
  drop: () => Promise.resolve(),
  ...change
});
const wants = <Name extends keyof GuideTools>(on: Desk, name: Name, input: GuideTools[Name]) =>
  runTool(on, { id: 'call_1', name, input } as ToolCall);

/** What it answers. */
const told = async (...call: Parameters<typeof wants>) => {
  const { text } = await wants(...call);
  return text;
};

const OWNED = ['account'] as const;
const SIGNED_IN = ['account', 'spotify'] as const;
const WITH_KEY = ['account', 'spotify', 'soloist_key'] as const;

beforeEach(() => {
  vi.clearAllMocks();
  ask.mockResolvedValue(true);
});

describe('a tool that can’t be used yet', () => {
  it.each<[string, keyof GuideTools, object, Desk, RegExp]>([
    ['the sign-in with no owner', 'open_spotify_sign_in', {}, desk([]), /show_setup_code/],
    ['the sign-in of someone signed in', 'open_spotify_sign_in', {}, desk(SIGNED_IN), /^Max is signed in/],
    ['asking a phone with no owner', 'ask_phone', { kind: 'location' }, desk([]), /show_setup_code/],
    ['an email with no window', 'ask_phone', { kind: 'spotify_email' }, desk(OWNED), /open_spotify_sign_in/],
    ['their own email with no window', 'ask_phone', { kind: 'spotify_email_known' }, desk(OWNED), /not open/],
    [
      'a code with the window gone',
      'ask_phone',
      { kind: 'spotify_code' },
      desk(OWNED, { open: 'setup_code' }),
      /not open/
    ],
    ['number keys with no window', 'open_number_pad', {}, desk(OWNED), /not asking for a code/],
    ['number keys with no box', 'open_number_pad', {}, desk(OWNED, { open: 'sign_in' }), /not asking for a code/],
    ['the key before Spotify', 'get_soloist_key', {}, desk(OWNED), /open_spotify_sign_in/],
    ['picking before Spotify', 'show_pick_in_spotify', {}, desk(OWNED), /open_spotify_sign_in/],
    ['picking before the key', 'show_pick_in_spotify', {}, desk(SIGNED_IN), /get_soloist_key/],
    ['stops with no location', 'list_stops', {}, desk(SIGNED_IN), /ask_phone, location/],
    ['saving stops with no location', 'save_stops', { ids: ['1'] }, desk(SIGNED_IN), /ask_phone, location/],
    ['saving stops never offered', 'save_stops', { ids: ['1'] }, desk([...OWNED, 'location']), /list_stops/],
    ['saving no stops', 'save_stops', { ids: [] }, desk([...OWNED, 'location']), /list_stops/],
    ['phones before Spotify', 'look_for_phone', {}, desk(OWNED), /open_spotify_sign_in/],
    ['pairing while not listening', 'pair_phone', { id: '1' }, desk(SIGNED_IN), /look_for_phone/],
    [
      'a phone that isn’t heard',
      'pair_phone',
      { id: '7' },
      desk(SIGNED_IN, { open: 'phones', phoneSearch: SEARCH }),
      /no phone 7\. It hears: 1: Max’s iPhone/
    ]
  ])('is refused, and says what comes first: %s', async (_, name, input, on, first) => {
    const { text, isRefused } = await wants(on, name, input as never);
    expect(isRefused).toBe(true);
    expect(text).toMatch(first);
    for (const did of [show, ask, readKey, pair]) expect(did).not.toHaveBeenCalled();
  });
});

describe('a tool that can', () => {
  it('shows the setup code whether or not the tablet is theirs, over Spotify’s window too', async () => {
    expect(await told(desk([]), 'show_setup_code', {})).toContain('once the tablet is theirs');
    expect(await told(desk(OWNED, { open: 'sign_in' }), 'show_setup_code', {})).toContain('open_spotify_sign_in');
    expect(stopKey).not.toHaveBeenCalled();
    const key = desk(SIGNED_IN, { isReadingKey: true, isKeyShown: true });
    expect(await told(key, 'show_setup_code', {})).toContain('get_soloist_key');
    expect(stopKey).toHaveBeenCalledTimes(1);
    expect(show.mock.calls).toEqual([['setup_code'], ['setup_code'], ['setup_code']]);
  });

  it('asks the phone with a new id each time, and says when it could not', async () => {
    const window = desk(OWNED, { open: 'sign_in' });
    await wants(window, 'ask_phone', { kind: 'spotify_email' });
    await wants(window, 'ask_phone', { kind: 'spotify_email' });
    const [first, second] = ask.mock.calls.map(([request]) => request);
    expect(first).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}$/) as string, kind: 'spotify_email' });
    expect(second?.id).not.toBe(first?.id);
    ask.mockResolvedValue(false);
    expect(await wants(window, 'ask_phone', { kind: 'location' })).toMatchObject({ isRefused: true });
  });

  it('leaves what the phone is asked for already as it is, as they may be typing it', async () => {
    const window = desk(OWNED, { open: 'sign_in', asked: 'spotify_code' });
    expect(await told(window, 'ask_phone', { kind: 'spotify_code' })).toContain('already');
    expect(ask).not.toHaveBeenCalled();
    await wants(window, 'ask_phone', { kind: 'location' });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('never says that something worked before it has', async () => {
    const wanted = desk(OWNED, { open: 'sign_in', isCodeWanted: true });
    const answers = await Promise.all([
      wants(desk(OWNED), 'open_spotify_sign_in', {}),
      wants(wanted, 'ask_phone', { kind: 'spotify_code' }),
      wants(desk(SIGNED_IN), 'get_soloist_key', {}),
      wants(desk(WITH_KEY), 'show_pick_in_spotify', {}),
      wants(desk(SIGNED_IN), 'look_for_phone', {}),
      wants(desk(SIGNED_IN, { open: 'phones', phoneSearch: SEARCH }), 'pair_phone', { id: '1' })
    ]);
    for (const { text, isRefused = false } of answers) {
      expect(text).toContain('You are told');
      expect(isRefused).toBe(false);
    }
    expect(pair).toHaveBeenCalledExactlyOnceWith(IPHONE);
    expect(await wants(wanted, 'open_number_pad', {})).not.toHaveProperty('isRefused');
  });

  it('says so when there is nothing left to do, rather than doing it again', async () => {
    const all = desk([...WITH_KEY, 'soloist_sign_in', 'presence']);
    const answers = await Promise.all([
      wants(all, 'get_soloist_key', {}),
      wants(all, 'show_pick_in_spotify', {}),
      wants(all, 'look_for_phone', {})
    ]);
    for (const { text } of answers) expect(text).toContain('already');
    for (const did of [show, readKey]) expect(did).not.toHaveBeenCalled();
  });

  it('says when the stops can’t be had, which the setup can finish without', async () => {
    vi.mocked(stopsNearby).mockResolvedValue(null);
    expect(await told(desk([...OWNED, 'location']), 'list_stops', {})).toContain('could not be looked up');
    // Only some cities' stops are in the list the setup has, so none there is not none at all.
    vi.mocked(stopsNearby).mockResolvedValue({ area: 'Oslo', postcode_area: '0154', stations: [], bus_stops: [] });
    expect(await told(desk([...OWNED, 'location']), 'list_stops', {})).toMatch(/no list of stops for Oslo.*Settings/);
  });

  it('does nothing more once the setup is finished', async () => {
    const { text } = await wants(desk(WITH_KEY, { open: 'complete' }), 'open_spotify_sign_in', {});
    expect(text).toBe('The setup is finished already.');
    expect(show).not.toHaveBeenCalled();
  });
});
