import { act, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DepartureStop, SetupPart, SetupStatus } from 'countdown-api';
import { followSetup } from '../../../e2e/fake-countdown';
import type { GuideNews, GuideReply, GuideTools, ToolCall } from '../../../shared/src/guide';
import { sendSetupReport, setupStatus } from '../countdown/registration';
import { saveStops, stopsNearby } from '../countdown/setupStops';
import { usePhonePairing } from '../hooks/usePhonePairing';
import { useSetupStatus } from '../hooks/useSetupStatus';
import { useSignInWindow } from '../hooks/useSignInWindow';
import { useSoloistKeyWindow } from '../hooks/useSoloistKeyWindow';
import { useSoloistSignIn } from '../hooks/useSoloistSignIn';
import { checkPerson, peopleOnKiosk } from '../spotify/auth';
import type { PersonOnKiosk } from '../spotify/auth';
import { watchSoloistAuth } from '../spotify/soloistSignIn';
import { readBluetoothReport } from '../utils/bluetoothMonitor';
import type { BluetoothReport } from '../utils/bluetoothMonitor';
import { closeWindow } from '../utils/kioskWindow';
import { setPersonPhone } from '../utils/phoneLinks';
import { SOLOIST_ANSWER_MS } from './check';
import { useGuidedSetup } from './useGuidedSetup';
import type { GuidedSetupState } from './useGuidedSetup';
import { EVENTS_MS, STALLED_MS } from './useGuideTalk';

vi.mock('../countdown/registration', () => ({
  deviceSecret: () => 'a-secret',
  setupStart: vi.fn(),
  setupStatus: vi.fn(),
  sendSetupReport: vi.fn()
}));
vi.mock('../countdown/server', () => ({ countdownApi: () => 'https://api.countdown.build' }));
vi.mock('../countdown/config', () => ({ loadDeviceConfig: vi.fn(() => Promise.resolve(null)) }));
vi.mock('../countdown/setupStops', () => ({ stopsNearby: vi.fn(), saveStops: vi.fn() }));
vi.mock('../countdown/soloist', () => ({ tellSoloistPerson: vi.fn() }));
vi.mock('../hooks/usePhonePairing', () => ({ usePhonePairing: vi.fn() }));
vi.mock('../hooks/useSignInWindow', () => ({ useSignInWindow: vi.fn() }));
vi.mock('../hooks/useSoloistKeyWindow', () => ({ useSoloistKeyWindow: vi.fn() }));
vi.mock('../hooks/useSoloistSignIn', () => ({ useSoloistSignIn: vi.fn() }));
vi.mock('../spotify/auth', () => ({ peopleOnKiosk: vi.fn(), checkPerson: vi.fn(), discardAccessToken: vi.fn() }));
vi.mock('../spotify/soloistSignIn', () => ({ watchSoloistAuth: vi.fn() }));
vi.mock('../utils/bluetoothMonitor', () => ({ readBluetoothReport: vi.fn() }));
vi.mock('../utils/kioskWindow', () => ({ closeWindow: vi.fn(() => Promise.resolve()) }));
vi.mock('../utils/phoneLinks', () => ({ setPersonPhone: vi.fn() }));

const ADDRESS = '1C:3C:78:F2:61:1D';
const MAX: PersonOnKiosk = {
  spotifyId: 'max',
  name: 'Max Power',
  imageUrl: '',
  phoneAddress: '',
  active: true,
  signedIn: true
};

/** What the kiosk has beside the server: who is signed in, its windows, and what Soloist and the Pi say when asked. */
function newKiosk() {
  return {
    person: undefined as PersonOnKiosk | undefined,
    window: { page: 'opening', error: null, isCodeWanted: false, open: () => {} } as ReturnType<typeof useSignInWindow>,
    key: { page: 'opening', hasFailed: false, isBackground: true, open: () => {} } as ReturnType<
      typeof useSoloistKeyWindow
    >,
    pairing: { pairing: { state: 'idle' }, error: null, pick: () => {}, retry: () => {} } as ReturnType<
      typeof usePhonePairing
    >,
    isPicked: false,
    /** What Soloist says when it is asked again: null for nothing. */
    soloist: true as boolean | null,
    paired: [ADDRESS]
  };
}
let kiosk = newKiosk();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
/** Something changes on the kiosk. */
const happens = (change: Partial<ReturnType<typeof newKiosk>>) =>
  act(async () => {
    kiosk = { ...kiosk, ...change };
    for (const listener of listeners) listener();
    await Promise.resolve();
  });
const useKiosk = <Value,>(read: (now: typeof kiosk) => Value) => useSyncExternalStore(subscribe, () => read(kiosk));

let hasKey = false;
let isServerUp = true;
let server = followSetup(() => hasKey);

/** What Claude does in each turn, in order; after the last, nothing but a word. */
let script: ((news: GuideNews) => [say: string | null, ...tools: Wanted[]] | null)[] = [];
/** The answers to tap that go with whatever she says. */
let chips: string[] = [];
type Wanted = { [Name in keyof GuideTools]: [name: Name, input?: GuideTools[Name]] }[keyof GuideTools];
/** What she was told in each turn, with whether it began a new conversation. */
let turns: (GuideNews & { start: boolean })[] = [];
const lastTurn = () => turns.at(-1);
const resultsOf = (turn: GuideNews | undefined) => turn?.results.map(({ text }) => text).join('\n') ?? '';

const fetchMock = vi.fn<(url: string, init: { body: string }) => Promise<Response>>(async (_, { body }) => {
  const news = JSON.parse(body) as GuideNews & { start: boolean };
  turns.push(news);
  await Promise.resolve();
  const said = script.length > 0 ? script.shift()?.(news) : (['Hm.'] as [string]);
  if (!said) return new Response(null, { status: 502 });
  const [say, ...tools] = said;
  const reply: GuideReply = {
    say,
    chips,
    tools: tools.map(([name, input = {}]) => ({ id: `call_${name}`, name, input }) as ToolCall)
  };
  return Response.json(reply);
});

let guided: GuidedSetupState | undefined;
const reload = vi.fn();
function Setup({ isOwned }: Readonly<{ isOwned: boolean }>) {
  const setup = useSetupStatus(true);
  const state = useGuidedSetup({ isOwned, isPairingUnfinished: false, setup, reload });
  guided = state;
  return <div data-testid="setup">{state.running}</div>;
}
/** Long enough for her to have left it with something missing, and for the turn she then has. */
const QUIET_MS = STALLED_MS + 500;
/** How often the page is drawn again while time goes by: what comes of one timer may set the next. */
const STEP_MS = 50;
const wait = async (ms: number) => {
  for (let elapsed = 0; elapsed < ms; elapsed += STEP_MS) {
    // eslint-disable-next-line no-await-in-loop -- one step after another
    await act(() => vi.advanceTimersByTimeAsync(STEP_MS));
  }
};
/** They tap an answer, or type it. */
const they = (words: string) => act(() => guided?.say(words));
/** The page opens; `unmount` is the page going, as it does when it loads again. */
const open = async ({ isOwned = true } = {}) => {
  const page = render(<Setup isOwned={isOwned} />);
  await wait(100);
  return page;
};

/** A setup with these parts done, as the server and the kiosk both have them. */
function withDone(parts: readonly SetupPart[]) {
  const is = (part: SetupPart) => parts.includes(part);
  if (is('account')) server.phone.pair();
  if (is('location')) server.phone.leaves('location');
  hasKey = is('soloist_key');
  if (is('spotify')) kiosk.person = { ...MAX, phoneAddress: is('presence') ? ADDRESS : '' };
  server.report({
    guided: true,
    spotify_signed_in: is('spotify'),
    soloist_signed_in: is('soloist_sign_in'),
    phone_paired: is('presence')
  });
}
const ALL = ['account', 'spotify', 'soloist_key', 'soloist_sign_in', 'location', 'presence'] as const;
const allBut = (...missing: SetupPart[]) => ALL.filter(part => !missing.includes(part));
const isFinished = () => server.reports.some(({ finished }) => finished);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  sessionStorage.clear();
  kiosk = newKiosk();
  hasKey = false;
  isServerUp = true;
  server = followSetup(() => hasKey);
  script = [];
  chips = [];
  turns = [];
  guided = undefined;
  vi.mocked(setupStatus).mockImplementation(() => Promise.resolve(isServerUp ? server.status() : null));
  vi.mocked(sendSetupReport).mockImplementation(report => {
    if (!isServerUp) return Promise.resolve(null);
    server.report(report);
    return Promise.resolve(server.status());
  });
  vi.mocked(peopleOnKiosk).mockImplementation(() => (kiosk.person ? [kiosk.person] : []));
  vi.mocked(checkPerson).mockResolvedValue('connected');
  vi.mocked(setPersonPhone).mockImplementation((_, phoneAddress) => {
    if (kiosk.person) kiosk.person = { ...kiosk.person, phoneAddress };
  });
  vi.mocked(watchSoloistAuth).mockImplementation(onAuth => {
    const { soloist } = kiosk;
    if (soloist !== null) queueMicrotask(() => onAuth(soloist));
    return () => {};
  });
  vi.mocked(readBluetoothReport).mockImplementation(() =>
    Promise.resolve({ phones: kiosk.paired.map(address => ({ address, name: 'iPhone' })) } as BluetoothReport)
  );
  vi.mocked(useSignInWindow).mockImplementation(() => useKiosk(now => now.window));
  vi.mocked(useSoloistKeyWindow).mockImplementation(() => useKiosk(now => now.key));
  vi.mocked(usePhonePairing).mockImplementation(() => useKiosk(now => now.pairing));
  vi.mocked(useSoloistSignIn).mockImplementation(() => useKiosk(now => now.isPicked));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the check, when she says that the setup is done', () => {
  it.each(ALL.slice(1))(
    'sends her back for %s, tells the server nothing, and finishes once it is there',
    async part => {
      withDone(allBut(part));
      // A kiosk with nobody signed in can have no phone of theirs either.
      const missing = part === 'spotify' ? ['spotify', 'presence'] : [part];
      script = [() => ['All done!', ['finish_setup']]];
      await open();
      await wait(SOLOIST_ANSWER_MS);
      expect(resultsOf(turns[1])).toMatch(/^Not finished\. Still missing:/);
      expect(resultsOf(turns[1]).match(/^- \w+/gm)).toEqual(missing.map(name => `- ${name}`));
      expect(isFinished()).toBe(false);
      expect(guided?.open).not.toBe('complete');

      withDone(ALL);
      await happens({ person: { ...MAX, phoneAddress: ADDRESS } });
      await open();
      script = [() => ['Now it is.', ['finish_setup']]];
      they('And now?');
      await wait(SOLOIST_ANSWER_MS);
      expect(server.step()).toBe('done');
      expect(guided?.open).toBe('complete');
    }
  );

  it('asks the server and the kiosk again rather than going by what was so, and sends her back for what no longer is', async () => {
    withDone(ALL);
    script = [() => ['Nearly.'], () => ['All done!', ['finish_setup']]];
    await open();
    // None of this shows until it is asked after.
    vi.mocked(checkPerson).mockResolvedValue('expired');
    kiosk.soloist = false;
    kiosk.paired = [];
    they('Done?');
    await wait(SOLOIST_ANSWER_MS + 100);
    const told = resultsOf(turns[2]);
    expect(told).toContain('spotify: Spotify no longer accepts their sign-in');
    expect(told).toContain('soloist_sign_in: the tablet’s Spotify player is signed out');
    expect(told).toContain('presence: their phone is no longer paired');
    // They are missing from now on, here, on the server, and in what she is told of it.
    expect(turns[2]?.state).toContain('Done: account, soloist_key, location\n');
    await wait(100);
    expect(server.parts()).toEqual(['account', 'soloist_key', 'location']);
    expect(server.step()).not.toBe('done');
    expect(isFinished()).toBe(false);
  });

  it('keeps what could only not be asked after just now, and still does not finish', async () => {
    withDone(ALL);
    vi.mocked(checkPerson).mockResolvedValue('unknown');
    vi.mocked(readBluetoothReport).mockRejectedValue(new Error('no answer'));
    kiosk.soloist = null;
    script = [() => ['All done!', ['finish_setup']]];
    await open();
    await wait(SOLOIST_ANSWER_MS + 100);
    expect(resultsOf(turns[1]).match(/try again in a moment/g)).toHaveLength(3);
    expect(server.parts()).toEqual(ALL);
    expect(isFinished()).toBe(false);
    expect(setPersonPhone).not.toHaveBeenCalled();
  });

  it('does not finish without a location even when the kiosk thinks it has one, as the server has the last word', async () => {
    withDone(ALL);
    await open();
    // The server answers that all is there, and then refuses, as the location went in between.
    vi.mocked(sendSetupReport).mockImplementation(report => {
      const without: SetupStatus = { ...server.status(), done: allBut('location'), step: 'presence' };
      return Promise.resolve(report.finished ? without : server.status());
    });
    script = [() => ['All done!', ['finish_setup']]];
    they('I won’t say where I live');
    await wait(SOLOIST_ANSWER_MS);
    expect(resultsOf(lastTurn())).toBe(
      'Not finished. Still missing:\n- location: the tablet has not been told where it is'
    );
    expect(guided?.open).not.toBe('complete');
  });

  it('says that it is not finished when the server can’t be asked', async () => {
    withDone(ALL);
    await open();
    isServerUp = false;
    script = [() => ['All done!', ['finish_setup']]];
    they('Done?');
    await wait(100);
    expect(resultsOf(lastTurn())).toMatch(/^Not finished: the server could not be asked/);
    expect(guided?.open).not.toBe('complete');
  });
});

describe('the check, when she goes quiet', () => {
  it('tells her what is missing, twice at most, and then leaves it to the screen until they carry on', async () => {
    withDone(allBut('location', 'presence'));
    await open();
    expect(turns).toHaveLength(1);
    await wait(QUIET_MS);
    expect(lastTurn()?.check).toMatch(/^- location: .*\n- presence: /);
    await wait(QUIET_MS * 2);
    expect(turns).toHaveLength(3);
    expect(guided).toMatchObject({ talk: { isStuck: true }, missing: ['location', 'presence'] });
    await wait(QUIET_MS * 10);
    expect(turns).toHaveLength(3);
    they('Carry on');
    await wait(100);
    expect(lastTurn()).toMatchObject({ said: 'Carry on', check: null });
    expect(guided?.talk.isStuck).toBe(false);
  });

  it('has her finish what is all done', async () => {
    withDone(ALL);
    await open();
    await wait(QUIET_MS);
    expect(lastTurn()?.check).toBe('Nothing. Finish the setup (finish_setup).');
    script = [() => ['Right.', ['finish_setup']]];
    they('Well?');
    await wait(SOLOIST_ANSWER_MS);
    expect(resultsOf(lastTurn())).toContain('The setup is finished.');
    expect(lastTurn()?.state).not.toContain('finish_setup');
  });

  it.each<[string, Wanted]>([
    ['the phone is asked for something', ['ask_phone', { kind: 'location' }]],
    ['something is open on the screen', ['show_pick_in_spotify']],
    ['it listens for phones', ['look_for_phone']]
  ])('leaves her alone while %s', async (_, tool) => {
    withDone(allBut('soloist_sign_in', 'location', 'presence'));
    script = [() => ['There.', tool]];
    await open();
    await wait(QUIET_MS * 10);
    expect(turns).toHaveLength(1);
  });

  it('has her look at Spotify’s window again when it only waits, as with a code that it would not have', async () => {
    withDone(['account']);
    await happens({ window: { ...kiosk.window, page: 'https://accounts.spotify.com/code Code', isCodeWanted: true } });
    script = [() => ['Look at your phone.', ['open_spotify_sign_in'], ['ask_phone', { kind: 'spotify_code' }]]];
    await open();
    await wait(QUIET_MS * 3);
    expect(turns.some(({ check }) => check !== null)).toBe(false);
    server.phone.leaves('code');
    await wait(3000);
    expect(lastTurn()?.events).toEqual(['phone_answered(spotify_code)']);
    await wait(QUIET_MS);
    expect(lastTurn()?.check).toContain('- spotify:');
  });

  it('asks the phone for no code once Spotify’s window is gone, as the next one has another', async () => {
    withDone(['account']);
    script = [() => ['Look at your phone.', ['open_spotify_sign_in'], ['ask_phone', { kind: 'spotify_code' }]]];
    await open();
    expect(server.status().phone_request?.kind).toBe('spotify_code');
    await happens({ window: { ...kiosk.window, page: 'closed' } });
    await wait(EVENTS_MS + 200);
    expect(server.status().phone_request).toBeUndefined();
    expect(lastTurn()?.events[0]).toMatch(/^sign_in_failed/);
    expect(lastTurn()?.state).toContain('Their phone is being asked for: nothing');
  });

  it('goes by what the server says the phone is asked for, not by what it once was', async () => {
    withDone(allBut('location'));
    script = [() => ['Look at your phone.', ['ask_phone', { kind: 'location' }]]];
    const page = await open();
    await wait(QUIET_MS * 2);
    expect(turns).toHaveLength(1);
    page.unmount();
    // The setup was taken from her and given back (useFirstSetup), which withdrew it.
    server.report({ guided: false, phone_request: null });
    server.report({ guided: true });
    await open();
    expect(lastTurn()?.state).toContain('Their phone is being asked for: nothing');
    await wait(QUIET_MS);
    expect(lastTurn()?.check).toContain('location');
  });
});

describe('a thing that stops being so', () => {
  it('is missing again for her, and told as new once it is back', async () => {
    withDone(ALL);
    script = [() => ['Hm.'], () => ['All done!', ['finish_setup']]];
    await open();
    kiosk.paired = [];
    they('Done?');
    await wait(100);
    expect(setPersonPhone).toHaveBeenCalledWith('max', '');
    expect(lastTurn()?.state).toMatch(/Missing:\n- presence/);
    await wait(100);
    expect(server.parts()).not.toContain('presence');

    script = [() => ['Look.', ['look_for_phone']]];
    they('Again then');
    await wait(100);
    kiosk.person = { ...MAX, phoneAddress: ADDRESS };
    kiosk.paired = [ADDRESS];
    await happens({ pairing: { ...kiosk.pairing, pairing: { state: 'paired', name: 'iPhone', address: ADDRESS } } });
    script = [() => ['All done!', ['finish_setup']]];
    await wait(EVENTS_MS + 200);
    expect(turns.flatMap(({ events }) => events)).toEqual(['phone_paired']);
    await wait(SOLOIST_ANSWER_MS);
    expect(server.step()).toBe('done');
  });
});

describe('a page that loads again half-way', () => {
  it('goes on with the same conversation, and tells her what came of it meanwhile, once', async () => {
    withDone([]);
    script = [() => ['Scan it.', ['show_setup_code']]];
    const first = await open({ isOwned: false });
    expect(turns[0]).toMatchObject({ start: true, said: null, results: [] });
    expect(guided?.open).toBe('setup_code');
    first.unmount();

    // Pairing loads the page again.
    server.phone.pair();
    script = [() => ['Good. Sign in.', ['open_spotify_sign_in'], ['ask_phone', { kind: 'spotify_code' }]]];
    const second = await open();
    expect(turns[1]).toMatchObject({ start: false });
    expect(turns[1]?.state).toMatch(/^Done: account\n/);
    expect(turns[1]?.state).not.toContain('has not been heard from');
    expect(guided?.isWindowOpen).toBe(true);
    await wait(2000);
    second.unmount();

    // So does the sign-in, with the code just left on the phone. The server hears of the sign-in from here.
    server.phone.leaves('code');
    kiosk.person = MAX;
    const third = await open();
    expect(turns[2]).toMatchObject({
      start: false,
      results: [],
      events: ['phone_answered(spotify_code)', 'signed_in(Max)']
    });
    // She isn't asked before the server has it: she would be told that nobody is signed in.
    expect(turns[2]?.state).toContain('Done: account, spotify\n');
    // A page with nobody signed in closes a window left over from before; now the key is read in it.
    expect(closeWindow).toHaveBeenCalledTimes(2);
    third.unmount();
    await open();
    expect(lastTurn()).toMatchObject({ start: false, events: [], said: null });
  });

  it('forgets a tool that was still running, as the Pi answers it, and never runs it twice', async () => {
    withDone(ALL);
    const unanswered = new Promise<never>(() => {});
    vi.mocked(checkPerson).mockReturnValue(unanswered);
    script = [() => ['Checking.', ['finish_setup']]];
    const page = await open();
    // Her words are up before the tool is done.
    expect(guided?.talk).toMatchObject({ phase: 'working', say: 'Checking.' });
    page.unmount();
    vi.mocked(checkPerson).mockResolvedValue('connected');
    await open();
    expect(lastTurn()).toMatchObject({ start: false, results: [] });
    expect(isFinished()).toBe(false);
  });
});

describe('what she is told', () => {
  it('waits until the server has said that she runs the setup, as it says nothing of what is done before', async () => {
    withDone(allBut('location'));
    server.report({ guided: false });
    await open();
    expect(turns).toHaveLength(0);
    server.report({ guided: true });
    await wait(2000);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.state).toContain('Done: account, spotify, soloist_key, soloist_sign_in, presence');
    // Turned on half-way: their phone is not known to have the page.
    expect(turns[0]?.state).toContain('Their phone has not been heard from in this setup');
    expect(turns[0]).toMatchObject({ start: true, events: [] });
  });

  it('has the phones by a number and a name, asks about them once, and pairs the one she says', async () => {
    withDone(allBut('presence'));
    // The first ones can't wait for an answer, and those after them do.
    chips = ['Yes', 'No'];
    const pick = vi.fn();
    script = [
      () => ['Open Bluetooth.', ['look_for_phone']],
      () => ['Is Max’s iPhone yours?'],
      () => ['Good.', ['pair_phone', { id: '2' }]]
    ];
    await open();
    const nearby = [
      { address: 'AA:BB:CC:DD:EE:FF', name: 'TV' },
      { address: ADDRESS, name: 'Max’s iPhone' }
    ];
    await happens({ pairing: { ...kiosk.pairing, pick, pairing: { state: 'scanning', secondsLeft: 100, nearby } } });
    await wait(5000);
    expect(turns[1]?.events).toEqual(['phones_heard(1: TV, 2: Max’s iPhone)']);
    const more = [...nearby, { address: 'AA:BB:CC:DD:EE:00', name: 'Pixel' }];
    await happens({
      pairing: { ...kiosk.pairing, pairing: { state: 'scanning', secondsLeft: 90, nearby: more } }
    });
    await wait(5000);
    expect(turns).toHaveLength(2);
    they('Yes');
    await wait(100);
    expect(pick).toHaveBeenCalledExactlyOnceWith(ADDRESS, 'Max’s iPhone');
    await happens({ pairing: { ...kiosk.pairing, error: 'The phone did not pair.' } });
    await wait(EVENTS_MS);
    expect(lastTurn()?.events).toEqual([
      'pairing_failed(The phone did not pair. Heard: 1: TV, 2: Max’s iPhone, 3: Pixel)'
    ]);
    expect(JSON.stringify(turns)).not.toMatch(/1C:3C|AA:BB/);
  });

  it('has the stops with no position, and saves those she picks from the latest list', async () => {
    withDone(ALL);
    const value = { source: 'tfl', id: '940GZZLUKNG' } satisfies DepartureStop;
    const kennington = { id: '1', name: 'Kennington', subtitle: 'Underground • Northern', distance: 1062, value };
    vi.mocked(stopsNearby).mockResolvedValue({
      area: 'Southwark',
      postcode_area: 'SE17',
      stations: [kennington],
      bus_stops: []
    } as unknown as Awaited<ReturnType<typeof stopsNearby>>);
    vi.mocked(saveStops).mockResolvedValue(true);
    script = [
      () => ['Let me look.', ['save_stops', { ids: ['1'] }], ['list_stops']],
      () => ['Kennington?', ['save_stops', { ids: ['1'] }]]
    ];
    await open();
    await wait(100);
    const [refusal, list] = turns[1]?.results ?? [];
    expect(refusal).toMatchObject({ isRefused: true });
    expect(list?.text).toBe('Near Southwark (SE17):\n1: Kennington, Underground • Northern, about 1100 m away');
    expect(saveStops).toHaveBeenCalledExactlyOnceWith([value]);
  });

  it('gets the key by itself, shows its window only when it needs them, and closes it when there is a key already', async () => {
    withDone(['account', 'spotify']);
    await open();
    expect(turns[0]?.state).toContain('getting the key for its player, with nothing shown');
    expect(guided?.isWindowOpen).toBe(false);
    await happens({ key: { ...kiosk.key, isBackground: false, page: 'https://developer.spotify.com/ Terms' } });
    await wait(EVENTS_MS);
    expect(lastTurn()?.events).toEqual(['key_needs_them']);
    expect(guided?.isWindowOpen).toBe(true);
    // The setup code takes its place.
    script = [() => ['Scan it again.', ['show_setup_code']]];
    they('My phone lost the page');
    await wait(100);
    expect(guided).toMatchObject({ open: 'setup_code', isWindowOpen: false });
    expect(closeWindow).toHaveBeenCalledTimes(1);
    hasKey = true;
    await wait(2000 + EVENTS_MS);
    expect(lastTurn()?.events).toEqual(['key_saved']);
    expect(closeWindow).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('setup')).toBeEmptyDOMElement();
  });
});
