// Wi-Fi setup from an iPhone, with AirDrop: while the setup wizard waits, the kiosk is in the phone's AirDrop sheet, and
// its owner sends it a screenshot of the network's QR code. This is kiosk-server's half. It connects to
// kiosk-airdrop.socket, which starts the receiver (kiosk-airdrop-receiver.ts) and, for as long as that runs, the radio it
// needs (kiosk-airdrop.service). The receiver writes what happens, one JSON object a line, and the picture last. Closing
// the connection ends both.
//
// The Pi has one Wi-Fi radio. While AirDrop has it there is no Wi-Fi, and no setup hotspot (hotspot.ts), and the normal
// driver takes about ten seconds to come back (radioIsFree). The radio's firmware crashes now and then, which closes the
// connection: this connects again for as long as the window lasts.
//
// The picture holds a Wi-Fi password: it is kept in memory only, for five minutes, and never logged.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { release as kernelRelease } from 'node:os';
import { MAX_PICTURE_BYTES, pictureType } from './airdrop-archive.ts';
import type { PictureType } from './airdrop-archive.ts';
import { HotspotError } from './hotspot.ts';
import type { HotspotInfo, HotspotStatus } from './hotspot.ts';
import { ERRORS } from './nmcli.ts';
import type { ConnectRequest, ConnectResult } from './nmcli.ts';

const SOCKET = '/run/kiosk-airdrop.sock';
const DRIVERS = '/usr/local/lib/the-max-mix/airdrop';
const MACHINE_ID = '/etc/machine-id';
/** How long a phone has, from the first start. */
const WINDOW_MS = 5 * 60 * 1000;
const KEEP_PICTURE_MS = 5 * 60 * 1000;
const RETRY_MS = 1000;
/** How many receivers in a row may end before they listened. */
const MAX_FAILURES = 3;
/** How long the normal Wi-Fi driver has to come back. */
const WIFI_BACK_MS = 30_000;
const POLL_MS = 1000;
/** The longest line of the receiver's: the largest picture in base64, and some JSON. */
const MAX_LINE_BYTES = Math.ceil(MAX_PICTURE_BYTES / 3) * 4 + 1024;

export interface AirdropStatus {
  available: boolean;
  state: 'idle' | 'starting' | 'waiting' | 'received' | 'failed';
  /** What the kiosk is called in the phone's AirDrop sheet. */
  name?: string;
  /** Why it failed: the radio did not start, or nothing came in time. */
  reason?: 'radio' | 'timeout';
}

export interface AirdropPicture {
  type: PictureType;
  bytes: Buffer;
}

export interface ReceiverHandlers {
  onLine: (line: string) => void;
  /** The receiver has gone, or there was none. Called once. */
  onClose: () => void;
}

export interface ReceiverConnection {
  send: (line: string) => void;
  /** Tells the receiver to end; onClose says when it has. */
  end: () => void;
}

export interface AirdropOptions {
  name: string;
  /** Ends the setup hotspot, before AirDrop takes the radio from it. */
  takeRadio: () => Promise<void>;
  /** Whether NetworkManager has a Wi-Fi device it can use (nmcli.ts). */
  isWifiReady: () => Promise<boolean>;
  connect?: (handlers: ReceiverHandlers) => ReceiverConnection;
  exists?: (path: string) => boolean;
  /** The kernel's release: the AirDrop driver is made for one. */
  release?: string;
  /** The Pi's machine ID; throws when it has none. */
  machineId?: () => string;
}

/** Thrown by start() on a kiosk that has no AirDrop. */
export class AirdropUnavailable extends Error {
  override name = 'AirdropUnavailable';
}

const wait = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms);
  });

/** The kiosk's AirDrop ID: the same at every start, and it says nothing of the machine ID it is made from. */
export function airdropId(machineId: string): string {
  return createHash('sha256').update(`airdrop:${machineId.trim()}`).digest('hex').slice(0, 12);
}

/** Connects to the socket that starts a receiver. */
export function connectReceiver(path: string, { onLine, onClose }: ReceiverHandlers): ReceiverConnection {
  const socket = connect(path);
  let parts: Buffer[] = [];
  let size = 0;
  socket.on('data', (chunk: Buffer) => {
    let rest = chunk;
    for (let end = rest.indexOf('\n'); end !== -1; end = rest.indexOf('\n')) {
      const line = Buffer.concat([...parts, rest.subarray(0, end)]).toString('utf8');
      parts = [];
      size = 0;
      rest = rest.subarray(end + 1);
      onLine(line);
    }
    parts.push(rest);
    size += rest.length;
    if (size > MAX_LINE_BYTES) socket.destroy(new Error('the receiver sent a line that is too long'));
  });
  socket.on('error', error => {
    console.warn(`AirDrop: ${error.message}`);
  });
  socket.once('close', onClose);
  return {
    send: line => {
      socket.write(`${line}\n`);
    },
    end: () => {
      socket.end();
    }
  };
}

/** What a line of the receiver's says; null when it is no event. */
function parseEvent(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The picture in an event, checked again here; null when it is none or over the limit. */
function pictureIn(data: unknown): AirdropPicture | null {
  if (typeof data !== 'string') return null;
  const bytes = Buffer.from(data, 'base64');
  const type = pictureType(bytes);
  return type && bytes.length <= MAX_PICTURE_BYTES ? { type, bytes } : null;
}

export class Airdrop {
  private readonly options: AirdropOptions;
  private readonly connect: (handlers: ReceiverHandlers) => ReceiverConnection;
  private id: string | null = null;
  private isAvailable = false;
  private state: AirdropStatus['state'] = 'idle';
  private reason: AirdropStatus['reason'];
  private kept: AirdropPicture | null = null;
  /** Counts the starts, so what waited through one knows that another came. */
  private starts = 0;
  private connection: ReceiverConnection | undefined;
  /** Settles once the last receiver has gone: there is only ever one, and the radio stays until then. */
  private gone: Promise<unknown> = Promise.resolve();
  private failures = 0;
  /** Ends the window, or forgets the picture. */
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** Whether a receiver has run since NetworkManager was last seen to have the Wi-Fi. */
  private hasTakenRadio = false;

  constructor(options: AirdropOptions) {
    this.options = options;
    this.connect = options.connect ?? (handlers => connectReceiver(SOCKET, handlers));
    this.lookForAirdrop();
  }

  /** Looks whether the image has the units and the driver. status() must not: the app asks for it every second. */
  private lookForAirdrop(): void {
    const { exists = existsSync, release = kernelRelease(), machineId } = this.options;
    try {
      this.id ??= airdropId(machineId ? machineId() : readFileSync(MACHINE_ID, 'utf8'));
    } catch {
      this.isAvailable = false;
      return;
    }
    this.isAvailable = exists(SOCKET) && exists(`${DRIVERS}/${release}/brcmfmac.ko`);
  }

  private isOpen(): boolean {
    return this.state === 'starting' || this.state === 'waiting';
  }

  /** Goes to `state`, with no receiver, no picture and nothing left to happen. */
  private settle(state: AirdropStatus['state'], reason?: AirdropStatus['reason']): void {
    clearTimeout(this.deadline);
    clearTimeout(this.retry);
    this.connection?.end();
    this.connection = undefined;
    this.kept = null;
    this.state = state;
    this.reason = reason;
  }

  private async begin(start: number): Promise<void> {
    try {
      await this.options.takeRadio();
    } catch (error) {
      console.warn(`AirDrop: the hotspot did not end: ${String(error)}`);
    }
    // The socket takes one connection at a time, and the last receiver may still have a phone to answer.
    await this.gone;
    if (this.starts === start && this.isOpen()) this.openConnection();
  }

  private openConnection(): void {
    const gone = Promise.withResolvers<null>();
    this.gone = gone.promise;
    this.hasTakenRadio = true;
    let hasListened = false;
    const connection = this.connect({
      onLine: line => {
        if (this.connection !== connection) return;
        const event = parseEvent(line);
        if (event?.['event'] === 'listening') {
          hasListened = true;
          this.failures = 0;
          this.state = 'waiting';
        } else if (event) {
          this.take(event);
        }
      },
      onClose: () => {
        gone.resolve(null);
        if (this.connection !== connection) return;
        this.connection = undefined;
        this.lost(hasListened);
      }
    });
    this.connection = connection;
    connection.send(JSON.stringify({ name: this.options.name, id: this.id }));
  }

  /** The receiver ended by itself: another one follows, unless none of the last ones got to listen. */
  private lost(hasListened: boolean): void {
    if (!hasListened) this.failures += 1;
    if (this.failures >= MAX_FAILURES) {
      console.warn(`AirDrop: the radio did not start ${MAX_FAILURES} times in a row`);
      this.settle('failed', 'radio');
      return;
    }
    console.info('AirDrop: the receiver ended, starting it again');
    this.state = 'starting';
    this.retry = setTimeout(() => {
      this.openConnection();
    }, RETRY_MS);
  }

  private take(event: Record<string, unknown>): void {
    switch (event['event']) {
      case 'receiving': {
        console.info('AirDrop: receiving');
        break;
      }
      case 'declined': {
        console.info(`AirDrop: declined (${String(event['reason'])})`);
        break;
      }
      case 'error': {
        console.warn(`AirDrop: the receiver failed: ${String(event['message'])}`);
        break;
      }
      case 'picture': {
        this.keep(pictureIn(event['data']));
        break;
      }
      default:
    }
  }

  private keep(picture: AirdropPicture | null): void {
    if (!picture) {
      // The receiver takes nothing more after its picture, so it takes another one: its end starts that.
      console.warn('AirDrop: the receiver gave no picture');
      this.connection?.end();
      return;
    }
    console.info(`AirDrop: received a ${picture.type}`);
    this.settle('received');
    this.kept = picture;
    this.deadline = setTimeout(() => {
      this.settle('idle');
    }, KEEP_PICTURE_MS);
  }

  status(): AirdropStatus {
    return {
      available: this.isAvailable,
      state: this.state,
      ...(this.isAvailable && { name: this.options.name }),
      ...(this.state === 'failed' && this.reason && { reason: this.reason })
    };
  }

  picture(): AirdropPicture | null {
    return this.kept;
  }

  /** Opens the window, or returns the status of the one that is open. Throws AirdropUnavailable. */
  start(): AirdropStatus {
    if (this.isOpen()) return this.status();
    this.lookForAirdrop();
    if (!this.isAvailable) throw new AirdropUnavailable('This kiosk has no AirDrop');
    this.settle('starting');
    this.starts += 1;
    this.failures = 0;
    this.deadline = setTimeout(() => {
      console.info('AirDrop: nothing came in time');
      this.settle('failed', 'timeout');
    }, WINDOW_MS);
    void this.begin(this.starts);
    return this.status();
  }

  /** Closes the window, and forgets the picture. */
  stop(): AirdropStatus {
    this.settle('idle');
    return this.status();
  }

  /**
   * For whoever needs the Wi-Fi: closes an open window and waits until NetworkManager has the Wi-Fi again, 30 seconds at
   * most. `untouched` when AirDrop did not have it, `returned` after the wait (whether or not it came back: what needs it
   * then says so itself), and `taken` when a new window opened meanwhile.
   */
  async radioIsFree(): Promise<'untouched' | 'returned' | 'taken'> {
    if (this.isOpen()) this.stop();
    if (!this.hasTakenRadio) return 'untouched';
    const { starts } = this;
    const until = Date.now() + WIFI_BACK_MS;
    // The receiver goes first, then the radio's unit, and then the normal driver comes back.
    await Promise.race([this.gone, wait(WIFI_BACK_MS)]);
    /* eslint-disable no-await-in-loop -- a wait */
    while (this.starts === starts && Date.now() < until) {
      const isReady = await this.options.isWifiReady();
      if (isReady && this.starts === starts) {
        this.hasTakenRadio = false;
        break;
      }
      await wait(POLL_MS);
    }
    /* eslint-enable no-await-in-loop */
    return this.starts === starts ? 'returned' : 'taken';
  }

  /**
   * For whoever only looks at the Wi-Fi: waits until NetworkManager has it again, 30 seconds at most. Unlike radioIsFree
   * it leaves an open window open, and waits for that to be closed: the app may ask just before it closes one.
   */
  async wifiIsBack(): Promise<void> {
    const until = Date.now() + WIFI_BACK_MS;
    /* eslint-disable no-await-in-loop -- a wait */
    while ((this.isOpen() || this.hasTakenRadio) && Date.now() < until) {
      const { starts } = this;
      if (!this.isOpen()) {
        await Promise.race([this.gone, wait(until - Date.now())]);
        const isReady = await this.options.isWifiReady();
        if (isReady && this.starts === starts) {
          this.hasTakenRadio = false;
          return;
        }
      }
      await wait(POLL_MS);
    }
    /* eslint-enable no-await-in-loop */
  }
}

/** Ends the setup hotspot for AirDrop. One that is joining the network a phone chose does so first. */
export async function endHotspot(hotspot: { stop: () => Promise<void>; status: () => HotspotStatus }): Promise<void> {
  await hotspot.stop();
  // eslint-disable-next-line no-await-in-loop -- a wait
  while (hotspot.status().state === 'joining') await wait(POLL_MS / 2);
}

interface RadioUsers<Found> {
  radioIsFree: Airdrop['radioIsFree'];
  wifiIsBack: Airdrop['wifiIsBack'];
  startHotspot: () => Promise<HotspotInfo>;
  scan: () => Promise<Found>;
  connect: (request: ConnectRequest) => Promise<ConnectResult>;
}

/** Scanning, joining a network and starting the setup hotspot, once AirDrop has let go of the radio. */
export function shareRadio<Found>({
  radioIsFree,
  wifiIsBack,
  startHotspot,
  scan,
  connect: join
}: RadioUsers<Found>): Pick<RadioUsers<Found>, 'startHotspot' | 'scan' | 'connect'> {
  return {
    scan: async () => {
      await wifiIsBack();
      return scan();
    },
    connect: async request => {
      const radio = await radioIsFree();
      if (radio === 'taken') return { ok: false, error: ERRORS.generic };
      if (radio === 'returned') {
        try {
          // NetworkManager has only just got the device back, and joins no network it has not seen.
          await scan();
        } catch {
          // The join says what is wrong.
        }
      }
      return join(request);
    },
    startHotspot: async () => {
      if ((await radioIsFree()) === 'taken') throw new HotspotError('AirDrop is using the Wi-Fi.');
      return startHotspot();
    }
  };
}
