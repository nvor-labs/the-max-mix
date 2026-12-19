// Home Assistant, as this service talks to it for the lights (lights.ts). The service is signed in as an ordinary Home
// Assistant user through Home Assistant's own login for apps (its auth API): a one-time code is exchanged for a refresh
// token, which is kept in a file only the kiosk user can read and never reaches the app, and each 30-minute access token
// is made from it when needed. Lights are switched over the REST API and followed over the WebSocket API
// (subscribe_entities, which takes the entities to follow; state_changed cannot be filtered by entity).
import { mkdir, readFile, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { writeAtomic } from './atomic-file.ts';
import { monotonicNow } from './watchdog.ts';

const FETCH_TIMEOUT_MS = 15_000;
/** An access token this close to its end is replaced before it is used. */
const EXPIRY_MARGIN_MS = 60_000;
const MAX_TOKEN = 4096;
const FULL_BRIGHTNESS = 255;
/** How Home Assistant answers a code or a refresh token it does not take (invalid_grant, invalid_request). */
const REFUSALS = new Set([400, 401, 403]);

/** The sign-in this service holds: where Home Assistant is, the client ID it signed in as, and the refresh token. */
export interface Session {
  /** Home Assistant's origin. */
  url: string;
  /** The client ID the code was issued to, which every refresh has to name again. */
  clientId: string;
  refreshToken: string;
}

/** Where the session is kept between starts. */
export interface SessionStore {
  save: (session: Session) => Promise<void>;
  /** The session kept, or null when there is none. */
  read: () => Promise<Session | null>;
  remove: () => Promise<void>;
}

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TOKEN;

/** The origin of a web address with one of `protocols`, or null when it is not one. */
function originOf(value: unknown, protocols: readonly string[]): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

/** An https address's origin, or null when it is not one: what goes there never goes over plain HTTP. */
export const httpsOrigin = (value: unknown): string | null => originOf(value, ['https:']);

/** An IPv4 address's four numbers, or null when it is not one. */
function ipv4Of(host: string): number[] | null {
  return isIP(host) === 4 ? host.split('.').map(Number) : null;
}

/**
 * Whether `host` (as a URL gives it: lower case, IPv4 in dotted form, IPv6 in brackets) is the Pi itself or a
 * link-local address: loopback, "this host" (0.0.0.0), `localhost` and its subdomains, 169.254.0.0/16 and fe80::/10,
 * also as IPv4-mapped IPv6 addresses.
 */
function isOwnOrLinkLocal(host: string): boolean {
  const name = host.replace(/\.$/, '');
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  let ip = name.startsWith('[') ? name.slice(1, -1) : name;
  // The URL parser writes an IPv4-mapped address in hex (::ffff:7f00:1); its last 32 bits are the IPv4 address.
  const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(ip);
  if (mapped) {
    const [high, low] = [Number.parseInt(mapped[1] ?? '', 16), Number.parseInt(mapped[2] ?? '', 16)];
    ip = [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }
  const ipv4 = ipv4Of(ip);
  if (ipv4) return ipv4[0] === 127 || ipv4[0] === 0 || (ipv4[0] === 169 && ipv4[1] === 254);
  if (isIP(ip) !== 6) return false;
  return ip === '::1' || ip === '::' || /^fe[89ab][\da-f]?:/.test(ip);
}

/**
 * Home Assistant's origin from its address, or null when it is not a web address. Plain http is taken too: many are
 * reached that way at home (homeassistant.local:8123, or its address on the home network), as Home Assistant's own
 * apps reach them. The Pi itself and link-local addresses are not: Home Assistant does not run on the kiosk, and
 * there the address would only reach the kiosk's own services (this one, Soloist, Chromium's DevTools) or a cloud's
 * metadata service, with the token sent along.
 */
export function homeAssistantOrigin(value: unknown): string | null {
  const origin = originOf(value, ['https:', 'http:']);
  return origin === null || isOwnOrLinkLocal(new URL(origin).hostname) ? null : origin;
}

function parseSession(value: unknown): Session | null {
  if (typeof value !== 'object' || value === null) return null;
  const { url, clientId, refreshToken } = value as Record<string, unknown>;
  const origin = homeAssistantOrigin(url);
  return origin !== null && isText(clientId) && isText(refreshToken) ? { url: origin, clientId, refreshToken } : null;
}

/** The session kept in `file`, which only the kiosk user can read. */
export function sessionFile(file: string): SessionStore {
  return {
    save: async session => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeAtomic(file, JSON.stringify(session), { mode: 0o600 });
    },
    read: async () => {
      try {
        return parseSession(JSON.parse(await readFile(file, 'utf8')));
      } catch {
        return null;
      }
    },
    remove: async () => {
      await rm(file, { force: true });
    }
  };
}

/**
 * What asking Home Assistant for a token gave: the tokens; `refused` when Home Assistant no longer takes the code or
 * the refresh token (so the sign-in is over); `failed` when it could not be reached or answered something else.
 */
export type TokenResult =
  { accessToken: string; expiresInMs: number; refreshToken: string | null } | { error: 'refused' | 'failed' };

type Fetch = typeof fetch;

async function requestToken(url: string, form: Record<string, string>, fetchIt: Fetch): Promise<TokenResult> {
  try {
    const response = await fetchIt(new URL('/auth/token', url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (REFUSALS.has(response.status)) return { error: 'refused' };
    if (!response.ok) return { error: 'failed' };
    const body = (await response.json()) as Record<string, unknown> | null;
    const accessToken = body?.['access_token'];
    const expiresIn = body?.['expires_in'];
    if (typeof expiresIn !== 'number' || expiresIn <= 0 || !isText(accessToken)) return { error: 'failed' };
    const refreshToken = body?.['refresh_token'];
    return { accessToken, expiresInMs: expiresIn * 1000, refreshToken: isText(refreshToken) ? refreshToken : null };
  } catch {
    return { error: 'failed' };
  }
}

/** Exchanges the one-time code of a finished login for tokens. */
export const exchangeCode = (url: string, clientId: string, code: string, fetchIt: Fetch = fetch) =>
  requestToken(url, { grant_type: 'authorization_code', code, client_id: clientId }, fetchIt);

/** Makes a new access token from the session's refresh token. */
export const refreshAccess = (session: Session, fetchIt: Fetch = fetch) =>
  requestToken(
    session.url,
    { grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: session.clientId },
    fetchIt
  );

/** A light as the app shows it. */
/** A light's colour: a hue (0 to 360) and saturation (0 to 100), or a white by its temperature in kelvin. */
export type LightColour = { hue: number; saturation: number } | { kelvin: number };

/** The colour modes Home Assistant can set a colour in (`hs_color` or `color_temp_kelvin`, which it converts). */
const COLOUR_MODES = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww', 'color_temp' /* cspell:disable-line */]);

export interface LightState {
  /** Whether it is on. */
  on: boolean;
  /** Its brightness in percent (1 to 100), or null when it is off or cannot be dimmed. */
  brightness: number | null;
  /** Whether its brightness can be set. */
  dimmable: boolean;
  /** Its colour while it is on, or null when it is off or has none. */
  colour: LightColour | null;
  /** Whether its colour can be set. */
  colourful: boolean;
  /** Whether Home Assistant can reach it. */
  available: boolean;
  /** Home Assistant's own name for it, or null when it has none. */
  name: string | null;
}

/** An entity as subscribe_entities sends it: `s` its state and `a` its attributes. */
export interface Entity {
  s: string;
  a: Record<string, unknown>;
}

/** The colour Home Assistant reports for a light that is on: a white in kelvin in color_temp mode, else its hue. */
function colourOf(attributes: Record<string, unknown>): LightColour | null {
  const { color_mode: mode, color_temp_kelvin: kelvin, hs_color: hs } = attributes;
  if (mode === 'color_temp' && typeof kelvin === 'number') return { kelvin: Math.round(kelvin) };
  if (!Array.isArray(hs) || hs.length !== 2) return null;
  const [hue, saturation] = hs as unknown[];
  return typeof hue === 'number' && typeof saturation === 'number'
    ? { hue: Math.round(hue), saturation: Math.round(saturation) }
    : null;
}

/** What the app shows for an entity. */
export function lightState(entity: Entity): LightState {
  const { brightness, friendly_name: name, supported_color_modes: modes } = entity.a;
  const isOn = entity.s === 'on';
  const supported: unknown[] = Array.isArray(modes) ? modes : [];
  return {
    on: isOn,
    brightness:
      isOn && typeof brightness === 'number'
        ? Math.min(100, Math.max(1, Math.round((brightness / FULL_BRIGHTNESS) * 100)))
        : null,
    dimmable: supported.some(mode => mode !== 'onoff'),
    colour: isOn ? colourOf(entity.a) : null,
    colourful: supported.some(mode => typeof mode === 'string' && COLOUR_MODES.has(mode)),
    available: entity.s !== 'unavailable' && entity.s !== 'unknown',
    name: typeof name === 'string' && name ? name : null
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function addEntities(entities: Map<string, Entity>, added: Record<string, unknown>): void {
  for (const [id, value] of Object.entries(added)) {
    if (!isRecord(value) || typeof value['s'] !== 'string') continue;
    entities.set(id, { s: value['s'], a: isRecord(value['a']) ? { ...value['a'] } : {} });
  }
}

/** One entity as changed: what changed is under `+`, and the names of the attributes it lost under `-`. */
function changedEntity(entity: Entity, change: Record<string, unknown>): Entity {
  const plus = isRecord(change['+']) ? change['+'] : {};
  const minus = isRecord(change['-']) ? change['-'] : {};
  const lost = new Set<unknown>(Array.isArray(minus['a']) ? minus['a'] : []);
  const kept = Object.entries(entity.a).filter(([name]) => !lost.has(name));
  return {
    s: typeof plus['s'] === 'string' ? plus['s'] : entity.s,
    a: { ...Object.fromEntries(kept), ...(isRecord(plus['a']) && plus['a']) }
  };
}

/**
 * Brings `entities` up to date with one subscribe_entities event: `a` adds entities whole, `c` changes the ones it
 * names and `r` names the ones that are gone.
 */
export function applyEntityEvent(entities: Map<string, Entity>, event: unknown): void {
  if (!isRecord(event)) return;
  const { a: added, c: changed, r: removed } = event;
  if (isRecord(added)) addEntities(entities, added);
  if (isRecord(changed)) {
    for (const [id, change] of Object.entries(changed)) {
      const entity = entities.get(id);
      if (entity && isRecord(change)) entities.set(id, changedEntity(entity, change));
    }
  }
  if (Array.isArray(removed)) {
    for (const id of removed as unknown[]) if (typeof id === 'string') entities.delete(id);
  }
}

/** A WebSocket message's text, whichever form `ws` handed it over in. */
function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return (Buffer.isBuffer(data) ? data : Buffer.from(new Uint8Array(data))).toString('utf8');
}

/** Why following ended: Home Assistant did not take the token, or the connection went away. */
export type FollowEnd = 'auth-invalid' | 'closed';

export interface FollowHandlers {
  /** Home Assistant took the token, and the entities' states follow. */
  onOpen: () => void;
  /** One subscribe_entities event, for applyEntityEvent. */
  onEvent: (event: unknown) => void;
  /** Called once, when the connection is over. */
  onEnd: (why: FollowEnd) => void;
}

export type Connect = (url: string) => WebSocket;
/** Follows entities over Home Assistant's WebSocket API; returns how to stop (after which nothing more is called). */
export type Follow = (url: string, accessToken: string, entityIds: string[], handlers: FollowHandlers) => () => void;

const SUBSCRIPTION_ID = 1;
/**
 * How often the connection is checked: a WebSocket ping, which Home Assistant answers. A connection that gave no sign of
 * life between two checks is dropped, so a half-open one (the network lost it without a close, as a router's NAT can)
 * is made again instead of leaving the lights as they were when it went quiet. So is one still connecting at a check.
 */
export const PING_MS = 30_000;

/**
 * The most one message may hold. Only the lights asked for are followed, so even the first message, with all their
 * states, takes a few kilobytes.
 */
const MAX_MESSAGE_BYTES = 1024 * 1024;

/** Follows the entities' states until stopped or the connection ends. */
export function followEntities(
  connect: Connect = url => new WebSocket(url, { maxPayload: MAX_MESSAGE_BYTES })
): Follow {
  return (url, accessToken, entityIds, handlers) => {
    const address = new URL('/api/websocket', url);
    // An http origin becomes ws, an https one wss.
    address.protocol = address.protocol === 'http:' ? 'ws:' : 'wss:';
    const socket = connect(address.href);
    let isOver = false;
    let isAlive = true;
    const check = setInterval(() => {
      // A socket that is still connecting a whole check later is as dead as a quiet one; and `ws` throws on a ping
      // before the socket is open, which inside a timer would take the whole server down.
      if (!isAlive || socket.readyState !== WebSocket.OPEN) {
        socket.terminate();
        end('closed');
        return;
      }
      isAlive = false;
      socket.ping();
    }, PING_MS);
    const end = (why: FollowEnd) => {
      clearInterval(check);
      if (isOver) return;
      isOver = true;
      handlers.onEnd(why);
    };
    socket.on('pong', () => {
      isAlive = true;
    });
    socket.on('message', data => {
      isAlive = true;
      let message: unknown;
      try {
        message = JSON.parse(textOf(data));
      } catch {
        return;
      }
      if (isOver || !isRecord(message)) return;
      switch (message['type']) {
        case 'auth_required': {
          socket.send(JSON.stringify({ type: 'auth', access_token: accessToken }));
          break;
        }
        case 'auth_ok': {
          socket.send(JSON.stringify({ id: SUBSCRIPTION_ID, type: 'subscribe_entities', entity_ids: entityIds }));
          handlers.onOpen();
          break;
        }
        case 'auth_invalid': {
          end('auth-invalid');
          socket.close();
          break;
        }
        case 'event': {
          if (message['id'] === SUBSCRIPTION_ID) handlers.onEvent(message['event']);
          break;
        }
        default:
      }
    });
    socket.on('error', () => {
      // A close follows, which ends it.
    });
    socket.on('close', () => {
      end('closed');
    });
    return () => {
      isOver = true;
      clearInterval(check);
      socket.close();
    };
  };
}

/** What switching a light came to: done; `unauthorized` when the token was not taken; `failed` otherwise. */
export type CallResult = 'done' | 'unauthorized' | 'failed';
export type CallService = (
  url: string,
  accessToken: string,
  service: string,
  data: Record<string, unknown>
) => Promise<CallResult>;

/** Calls one of Home Assistant's services (`domain/service`) over its REST API. */
export const callService =
  (fetchIt: Fetch = fetch): CallService =>
  async (url, accessToken, service, data) => {
    try {
      const response = await fetchIt(new URL(`/api/services/${service}`, url), {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
      if (response.status === 401) return 'unauthorized';
      return response.ok ? 'done' : 'failed';
    } catch {
      return 'failed';
    }
  };

/** An access token to use now; `refused` when the sign-in is over, `failed` when Home Assistant can't be reached. */
export type Access = { token: string } | { error: 'refused' | 'failed' };

/** A session's access tokens: one is kept until shortly before it ends, and a new one made when asked for after. */
export class AccessTokens {
  readonly #session: Session;
  readonly #refresh: (session: Session) => Promise<TokenResult>;
  readonly #now: () => number;
  #token: string | null = null;
  #expiresAt = 0;
  /** A refresh under way, which everyone asking meanwhile waits for. */
  #refreshing: Promise<Access> | null = null;

  constructor(
    session: Session,
    refresh: (session: Session) => Promise<TokenResult> = refreshAccess,
    /** A monotonic clock (monotonicNow), which times the access token. */
    now: () => number = monotonicNow
  ) {
    this.#session = session;
    this.#refresh = refresh;
    this.#now = now;
  }

  async #renew(): Promise<Access> {
    try {
      const result = await this.#refresh(this.#session);
      if ('error' in result) return result;
      this.keep(result.accessToken, result.expiresInMs);
      return { token: result.accessToken };
    } finally {
      this.#refreshing = null;
    }
  }

  /** Takes an access token and how long it lasts; the first one comes with the sign-in. */
  keep(accessToken: string, expiresInMs: number): void {
    this.#token = accessToken;
    this.#expiresAt = this.#now() + expiresInMs;
  }

  /** Forgets the access token held, which Home Assistant did not take. */
  drop(): void {
    this.#token = null;
  }

  /** An access token to use now, from a refresh unless the one held still lasts. */
  async get(): Promise<Access> {
    if (this.#token !== null && this.#now() < this.#expiresAt - EXPIRY_MARGIN_MS) return { token: this.#token };
    this.#refreshing ??= this.#renew();
    return this.#refreshing;
  }
}
