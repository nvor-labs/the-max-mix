// Runs the tools Claude wants during a guided setup (server/src/claude/tools.ts says what each is for). Each answers at
// once with what is true now, and never that something has worked before it has: what takes a person's time comes later as
// an event (useGuidedSetup). What has to come first is checked here, whatever she was told: a tool that can't be used yet
// is refused, with what it needs.
import type { DepartureStop, SetupPart, SetupPhoneRequest } from 'countdown-api';
import type { PhoneRequestKind, ToolCall } from '../../../shared/src/guide';
import { BRAND_NAME } from '../brand';
import { loadDeviceConfig } from '../countdown/config';
import { sendSetupReport, setupStatus } from '../countdown/registration';
import { saveStops, stopsNearby } from '../countdown/setupStops';
import type { PersonOnKiosk } from '../spotify/auth';
import { lookAgain } from './check';
import type { Problem } from './check';
import { describeMissing, firstName, missingParts, partsDone } from './parts';
import { listPhones } from './Runners';
import type { HeardPhone, PhoneSearch } from './Runners';
import type { Outcome } from './useGuideTalk';

/** How long the server has to answer before she is told that it could not be reached. */
export const SERVER_MS = 5000;

/** The one thing that is open on the kiosk. Spotify's page for the key opens over it by itself (`isReadingKey`). */
export type Open = 'nothing' | 'setup_code' | 'sign_in' | 'number_pad' | 'pick' | 'phones' | 'complete';

/** The setup as the tools find it, and what they can do to it. */
export interface Desk {
  isOwned: boolean;
  person: PersonOnKiosk | undefined;
  done: readonly SetupPart[];
  /** Read through a call, as the tool before may just have changed it. */
  open: () => Open;
  /** What their phone is being asked for. */
  asked: PhoneRequestKind | undefined;
  isCodeWanted: boolean;
  isReadingKey: boolean;
  /** Whether Spotify's window is open on its page for the key, over whatever else there is. */
  isKeyShown: boolean;
  /** The phones the kiosk hears while it listens. */
  phoneSearch: PhoneSearch | null;
  /** The stops she was last offered, by the numbers she knows them by. */
  stops: Map<string, DepartureStop>;
  show: (open: Open) => void;
  readKey: () => void;
  /** Closes that window, and leaves the key until it is asked for again. */
  stopKey: () => void;
  /** Has the server ask their phone for this; whether it could. */
  ask: (request: SetupPhoneRequest) => Promise<boolean>;
  /** These parts turned out not to be so any more; resolves once the server has been told. */
  drop: (parts: SetupPart[]) => Promise<void>;
}

const refused = (text: string): Outcome => ({ text, isRefused: true });
const news = (text: string): Outcome => ({ text, isNews: true });

const NOT_THEIRS =
  'The tablet is nobody’s yet. First they scan the setup code (show_setup_code) and sign in on their phone.';
const NO_SPOTIFY = 'Nobody is signed in to Spotify on the tablet yet. That comes first (open_spotify_sign_in).';

/** Whether Spotify's sign-in is in front of them; the number keys are for the same page. */
const isSigningIn = (open: Open) => open === 'sign_in' || open === 'number_pad';

function showSetupCode({ isOwned, isKeyShown, stopKey, show, open }: Desk): Outcome {
  let closed = '';
  if (isSigningIn(open())) closed = ' Spotify’s window is closed for it: open_spotify_sign_in opens it again.';
  if (isKeyShown) {
    stopKey();
    closed = ' Spotify’s window is closed for it: get_soloist_key goes on with the key.';
  }
  show('setup_code');
  if (!isOwned) return { text: 'The code is on the tablet. You will have a turn once the tablet is theirs.' };
  return {
    text: `The code is on the tablet. It is theirs already, so scanning it only brings the setup page back on their phone, and you are not told when it does: ask their phone for what comes next too (ask_phone), or give them an answer to tap.${closed}`
  };
}

function openSignIn({ isOwned, person, done, show }: Desk): Outcome {
  if (!isOwned) return refused(NOT_THEIRS);
  if (done.includes('spotify')) return refused(`${firstName(person) ?? 'Someone'} is signed in to Spotify already.`);
  show('sign_in');
  return {
    text: 'Spotify’s window is opening. It needs their email first (ask_phone). You are told when it wants the code, and when they are in.'
  };
}

const newRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('');

async function askPhone({ isOwned, open, asked, ask }: Desk, kind: PhoneRequestKind): Promise<Outcome> {
  if (!isOwned) return refused(NOT_THEIRS);
  if (kind !== 'location' && !isSigningIn(open())) {
    return refused(
      'Spotify’s sign-in window is not open, so there is nowhere to put that. Open it first (open_spotify_sign_in).'
    );
  }
  // Asked for anew, it would take away what they have typed so far.
  if (asked === kind) {
    return { text: 'Their phone is being asked for it already. You are told when it has been given.' };
  }
  return (await ask({ id: newRequestId(), kind }))
    ? { text: 'Their phone is being asked for it now. You are told when it has been given.' }
    : refused('Their phone could not be asked: the server did not answer. Try again in a moment.');
}

function openNumberPad({ open, isCodeWanted, show }: Desk): Outcome {
  if (!isCodeWanted || !isSigningIn(open())) {
    return refused('Spotify is not asking for a code now, so the keys would type nowhere.');
  }
  show('number_pad');
  return { text: 'The number keys are on the tablet, beside Spotify’s window.' };
}

function getKey({ done, isReadingKey, readKey }: Desk): Outcome {
  if (!done.includes('spotify')) return refused(NO_SPOTIFY);
  if (done.includes('soloist_key')) return news('The tablet has its key already.');
  if (isReadingKey) {
    return { text: 'The tablet is getting it already. You are told when it has it, or when it needs them.' };
  }
  readKey();
  return { text: 'The tablet is getting it, with nothing shown. You are told when it has it, or when it needs them.' };
}

function showPick({ done, show }: Desk): Outcome {
  if (!done.includes('soloist_key')) {
    return refused(
      done.includes('spotify')
        ? 'The tablet has no key for its player yet, so Spotify does not list it. That comes first (get_soloist_key).'
        : NO_SPOTIFY
    );
  }
  if (done.includes('soloist_sign_in')) return news('They have picked the tablet in Spotify already.');
  show('pick');
  return {
    text: `A drawing of the list they pick from is on the tablet. To get to it they open Spotify on their phone, play a song and tap the devices icon at the bottom, a screen with a speaker. The tablet is called ${BRAND_NAME} there. You are told when they have picked it.`
  };
}

/** Roughly, as how far it is from several stops to the metre would say where they live. */
const roughly = (metres: number) => `about ${Math.max(Math.round(metres / 100), 1) * 100} m away`;

async function listStops({ done, stops }: Desk): Promise<Outcome> {
  if (!done.includes('location')) return refused('The tablet does not know where it is yet (ask_phone, location).');
  const near = await stopsNearby();
  if (!near) return news('The stops could not be looked up just now. They can choose them later in Settings too.');
  const found = [...near.stations, ...near.bus_stops];
  stops.clear();
  for (const [index, { value }] of found.entries()) stops.set(String(index + 1), value);
  const place = near.area === null ? near.postcode_area : `${near.area} (${near.postcode_area})`;
  const lines = found.map(
    ({ name, subtitle, distance }, index) => `${index + 1}: ${name}, ${subtitle}, ${roughly(distance)}`
  );
  return news(
    lines.length > 0
      ? [`Near ${place}:`, ...lines].join('\n')
      : `The setup has no list of stops for ${place}. They can look for theirs in Settings later. Leave it at that.`
  );
}

async function keepStops({ done, stops }: Desk, ids: readonly string[]): Promise<Outcome> {
  if (!done.includes('location')) return refused('The tablet does not know where it is yet (ask_phone, location).');
  const chosen = ids.flatMap(id => stops.get(id) ?? []);
  if (chosen.length === 0 || chosen.length !== ids.length) {
    return refused('Only stops from list_stops can be saved, by the numbers it gave them. Look at the list again.');
  }
  if (!(await saveStops(chosen))) {
    return news('The stops were not saved. Try again, or leave it: Settings has them too.');
  }
  void loadDeviceConfig();
  return { text: 'Saved. Their departures are on the dashboard.' };
}

function lookForPhone({ done, open, phoneSearch, show }: Desk): Outcome {
  if (!done.includes('spotify')) return refused(`${NO_SPOTIFY} A phone is linked to whoever is signed in.`);
  if (done.includes('presence')) return news('Their phone is paired already.');
  if (open() === 'phones') {
    return news(`The tablet is listening already. Heard so far: ${listPhones(phoneSearch?.phones ?? [])}.`);
  }
  show('phones');
  return { text: 'The tablet is listening for two minutes. You are told which phones it hears.' };
}

function pairPhone({ phoneSearch }: Desk, id: string): Outcome {
  if (!phoneSearch) return refused('The tablet is not listening for phones now. Start that first (look_for_phone).');
  const phone: HeardPhone | undefined = phoneSearch.phones.find(known => known.id === id);
  if (!phone) return refused(`The tablet hears no phone ${id}. It hears: ${listPhones(phoneSearch.phones)}.`);
  phoneSearch.pair(phone);
  return {
    text: `The tablet is asking ${phone.name}, which shows a number to confirm. You are told once it is paired, or that it is not.`
  };
}

/** The check: the server is asked again, the kiosk looks again at what it can see itself, and only then is it finished. */
async function finish({ isOwned, person, show, drop }: Desk): Promise<Outcome> {
  const unanswered = news('Not finished: the server could not be asked how the setup stands. Try again in a moment.');
  const status = await setupStatus(AbortSignal.timeout(SERVER_MS));
  if (status === null || status === 'unreported') return unanswered;
  const done = partsDone(status, isOwned, person);
  const problems: Partial<Record<SetupPart, Problem>> = person ? await lookAgain(done, person) : {};
  const gone = done.filter(part => problems[part]?.isGone);
  if (gone.length > 0) await drop(gone);
  let missing = missingParts(done);
  for (const part of done) {
    const problem = problems[part];
    if (problem) missing[part] = problem.why;
  }
  if (Object.keys(missing).length === 0) {
    const answer = await sendSetupReport({ finished: true, phone_request: null }, AbortSignal.timeout(SERVER_MS));
    if (answer === null) return unanswered;
    if (answer.step === 'done') {
      show('complete');
      // The place they gave, for the app to open with.
      void loadDeviceConfig();
      return news('The setup is finished. The button that opens the tablet is on the screen.');
    }
    missing = missingParts(partsDone(answer, isOwned, person));
  }
  return news(`Not finished. Still missing:\n${describeMissing(missing)}`);
}

/** Runs a tool she wants. */
export async function runTool(desk: Desk, call: ToolCall): Promise<Outcome> {
  if (desk.open() === 'complete') return { text: 'The setup is finished already.' };
  switch (call.name) {
    case 'show_setup_code': {
      return showSetupCode(desk);
    }
    case 'open_spotify_sign_in': {
      return openSignIn(desk);
    }
    case 'ask_phone': {
      return askPhone(desk, call.input.kind);
    }
    case 'open_number_pad': {
      return openNumberPad(desk);
    }
    case 'get_soloist_key': {
      return getKey(desk);
    }
    case 'show_pick_in_spotify': {
      return showPick(desk);
    }
    case 'list_stops': {
      return listStops(desk);
    }
    case 'save_stops': {
      return keepStops(desk, call.input.ids);
    }
    case 'look_for_phone': {
      return lookForPhone(desk);
    }
    case 'pair_phone': {
      return pairPhone(desk, call.input.id);
    }
    case 'finish_setup': {
      return finish(desk);
    }
  }
}
