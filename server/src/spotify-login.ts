// Spotify's sign-in by email and code, typed into its page in the window over the app (popup.ts), so nobody has to type
// on the kiosk's screen: the owner gives their email, and then the code Spotify sends them, on their phone, which leaves
// each on countdown-server for the kiosk to fetch once. Only Spotify's own login page is ever typed into, and only its box
// for that one thing: whatever else it shows (a wrong code, a human check, a password) is left to the person. Neither
// reaches the app's page or Claude, or is logged. The app's number keys type a code there one key at a time (didPressKey).
import { deviceAuth } from './device-auth.ts';
import type { SendAsDevice } from './device-auth.ts';
import { connect, openPage } from './devtools.ts';
import type { Connection } from './devtools.ts';

const LOGIN_ORIGIN = 'https://accounts.spotify.com';
const FETCH_TIMEOUT_MS = 5000;
/** Between keys, as when someone types fast: a page that moves on from box to box has to keep up. */
const KEY_MS = 40;

/** What Spotify's page has a box for. */
export type LoginKind = 'email' | 'code';

/** What each can be (countdown-api's SpotifyLoginEmail and SpotifyLoginCode): nothing else is typed. */
const SHAPES: Record<LoginKind, RegExp> = {
  email: /^(?=.{3,254}$)[!-?A-~]+@[!-?A-~]+$/,
  code: /^\d{6}$/
};

/** What came of looking for something to type. */
export interface LoginTyped {
  /** What the page has a box for, or null when it has none. */
  box: LoginKind | null;
  /** Whether it was typed into the box and entered; false while the phone has left nothing for it. */
  typed: boolean;
}

/** A key of the app's number keys. */
export type CodeKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'Backspace' | 'Enter';
export const isCodeKey = (value: unknown): value is CodeKey =>
  typeof value === 'string' && /^(?:\d|Backspace|Enter)$/.test(value);

/** Run in the window's page: `then` with its `box` and that box's `kind`, or null when it is not Spotify's or has none. */
const withBox = (then: string) => String.raw`(() => {
  if (location.origin !== ${JSON.stringify(LOGIN_ORIGIN)}) return null;
  const inputs = [...document.querySelectorAll('input')].filter(
    input => !input.disabled && !input.readOnly && input.checkVisibility()
  );
  const isFor = (input, uses) =>
    (input.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/).some(use => uses.includes(use));
  const code = inputs.find(input => isFor(input, ['one-time-code']));
  const email = inputs.some(input => input.type === 'password')
    ? undefined
    : inputs.find(input => input.type === 'email' || isFor(input, ['email', 'username']));
  const box = code ?? email;
  const kind = code ? 'code' : 'email';
  if (!box) return null;
  ${then}
})()`;

const FIND = withBox('return kind;');
/** Focuses the box with all that is in it selected, so what is typed takes its place. */
const FOCUS = withBox('box.focus(); box.select(); return kind;');
/** The same unless one is being typed in already, which may be the next of six boxes for a digit each. */
const FOCUS_CODE = withBox(
  `if (kind === 'code' && !inputs.includes(document.activeElement)) { box.focus(); box.select(); } return kind;`
);
/** Whether keys still go into a box of Spotify's page: it may have gone on to another while it was typed in. */
const KEYS_GO_IN = `location.origin === ${JSON.stringify(LOGIN_ORIGIN)} &&
  document.activeElement?.tagName === 'INPUT' && document.activeElement.type !== 'password'`;

const isLoginPage = (url: string) => URL.canParse(url) && new URL(url).origin === LOGIN_ORIGIN;

async function evaluate(connection: Connection, expression: string): Promise<unknown> {
  const { result } = (await connection.send('Runtime.evaluate', { expression, returnByValue: true })) as {
    result?: { value?: unknown };
  };
  return result?.value ?? null;
}

/** A key as Chromium takes it: with the text it types, if any, and its place on a keyboard where it has one. */
function describeKey(key: string): object {
  if (key === 'Enter') return { key, code: key, windowsVirtualKeyCode: 13, text: '\r' };
  if (key === 'Backspace') return { key, code: key, windowsVirtualKeyCode: 8 };
  if (/\d/.test(key)) return { key, code: `Digit${key}`, windowsVirtualKeyCode: key.codePointAt(0), text: key };
  if (!/[a-z]/i.test(key)) return { key, text: key };
  const upper = key.toUpperCase();
  return { key, code: `Key${upper}`, windowsVirtualKeyCode: upper.codePointAt(0), text: key };
}

async function press(connection: Connection, key: string): Promise<void> {
  const described = describeKey(key);
  await connection.send('Input.dispatchKeyEvent', {
    type: 'text' in described ? 'keyDown' : 'rawKeyDown',
    ...described
  });
  await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', ...described, text: undefined });
}

/** Types `keys` in order for as long as they go into a box of Spotify's page; whether all of them did. */
async function didTypeAll(connection: Connection, keys: Iterable<string>): Promise<boolean> {
  for (const key of keys) {
    // One key after another, each only once the page has had the last.
    // eslint-disable-next-line no-await-in-loop
    if ((await evaluate(connection, KEYS_GO_IN)) !== true) return false;
    // eslint-disable-next-line no-await-in-loop
    await press(connection, key);
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => setTimeout(resolve, KEY_MS));
  }
  return true;
}

/** Runs `use` on Spotify's login page in this browser; null when it is on another page. */
async function onLoginPage<T>(devtools: string, use: (connection: Connection) => Promise<T>): Promise<T | null> {
  const page = await openPage(devtools, isLoginPage);
  if (!page) return null;
  const connection = await connect(page.address);
  try {
    return await use(connection);
  } finally {
    connection.close();
  }
}

/**
 * Types what the page has a box for, once `take` has it, and presses Enter. `take` is asked only when there is a box,
 * as what it answers is gone from countdown-server then.
 */
export async function typeLogin(
  devtools: string,
  take: (kind: LoginKind) => Promise<string | null>
): Promise<LoginTyped> {
  const typed = await onLoginPage(devtools, async connection => {
    const box = (await evaluate(connection, FIND)) as LoginKind | null;
    const value = box && (await take(box));
    if (!value || (await evaluate(connection, FOCUS)) !== box) return { box, typed: false };
    const isTyped = await didTypeAll(connection, value);
    // A page that goes on by itself at the last digit has no box left to press Enter in.
    if (isTyped) await didTypeAll(connection, ['Enter']);
    return { box, typed: isTyped };
  });
  return typed ?? { box: null, typed: false };
}

/** Presses a key in the page's box for the code; false when it has none. */
export async function didPressKey(devtools: string, key: CodeKey): Promise<boolean> {
  const isPressed = await onLoginPage(
    devtools,
    async connection => (await evaluate(connection, FOCUS_CODE)) === 'code' && didTypeAll(connection, [key])
  );
  return isPressed ?? false;
}

/** The kiosk on countdown-server: the API's origin (oauth-client.ts's knownApi) and the device secret there. */
interface Device {
  server: string;
  secret: string;
}

/** Takes the email or the code the owner's phone left on countdown-server, or null while there is none. */
export async function takeLogin(
  { server, secret }: Device,
  kind: LoginKind,
  sendAsDevice: SendAsDevice = deviceAuth()
): Promise<string | null> {
  try {
    const response = await sendAsDevice(server, secret, bearer =>
      fetch(new URL(`/api/devices/spotify/login-${kind}`, server), {
        headers: { Authorization: `Bearer ${bearer}` },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      })
    );
    if (!response.ok) {
      if (response.status !== 404) console.warn(`No Spotify ${kind}: countdown-server answered ${response.status}`);
      return null;
    }
    const value = ((await response.json()) as Partial<Record<LoginKind, unknown>>)[kind];
    return typeof value === 'string' && SHAPES[kind].test(value) ? value : null;
  } catch {
    // Not reached; the app has it asked again.
    return null;
  }
}
