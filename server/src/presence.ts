// Who is home: whether the Pi hears each phone "Pair my phone" saved (phones.json). An iPhone keeps sending short
// Bluetooth LE adverts, locked or not, from an address that changes every few minutes; the identity key it gave the Pi
// when it paired lets BlueZ tell those adverts are that phone's, and bluetooth-monitor.ts notes when each paired
// device was last heard. BlueZ only hears adverts while it scans, and only the person switcher needs to know, so the
// Pi scans LE only while the app watches (the switcher is open, POST /bluetooth/presence), for two minutes at most,
// and never with no phone saved. A phone is "here" when it is connected or was heard in the last two minutes.
// For the first 8 seconds of a watch a phone not heard yet may just not have advertised yet, so the status says so.
//
//
// Android phones do not keep advertising like that, so the Pi also pings each saved phone over classic Bluetooth
// (classic-ping.ts) all day, one phone at a time: every 30 seconds while it answers, and after three misses in a row
// less and less often (1, 2, 4, then every 5 minutes) until it answers again. A phone LE heard in the last 30 seconds
// is not pinged. A watch pings every phone not heard yet at once. A phone that answered in the last two minutes is here.
// While the kiosk looks for or connects a Bluetooth speaker (bluetooth.ts) no phone is pinged: both need the one radio.
//
// A phone is known by the fixed address it paired under (phone-pairing.ts) and keeps the name it was picked by: BlueZ's
// own name for it changes with whatever its adverts carry, so it is never read here.
import type { MessageBus } from 'dbus-native';
import type { PairedPhone } from './phone-pairing.ts';
import { ignoreFailure, untilConnected } from './system-bus.ts';
import { monotonicNow } from './watchdog.ts';

const ADAPTER = '/org/bluez/hci0';
const WATCH_MS = 2 * 60 * 1000;
const CHECKING_MS = 8000;
const AWAY_AFTER_MS = 2 * 60 * 1000;
const PING_MS = 30 * 1000;
const PING_MAX_MS = 5 * 60 * 1000;
const MISSES_BEFORE_BACKOFF = 3;

interface PhonePresence {
  address: string;
  name: string;
  isHere: boolean;
  /** When the Pi last heard it (ms since 1970), or null. */
  lastSeen: number | null;
}

export interface PresenceStatus {
  /** Whether a watch began so lately that a phone not heard yet may still be heard. */
  isChecking: boolean;
  phones: PhonePresence[];
}

/** A paired device as bluetooth-monitor.ts reports it. */
interface HeardDevice {
  address: string;
  connected: boolean;
  lastSeen: number | null;
}

export interface PresenceOptions {
  phones: () => Promise<PairedPhone[]>;
  devices: () => Promise<HeardDevice[]>;
  /** Scans until `signal` aborts. */
  scan: (signal: AbortSignal) => Promise<void>;
  /** Pings a phone over classic Bluetooth: whether it answered. Rejects when the ping could not be sent. */
  isAnswering: (address: string) => Promise<boolean>;
  /** A line for the Bluetooth log in the debug console. */
  log: (message: string) => void;
  /** The time (ms since 1970), which bluetooth-monitor.ts notes when a phone was heard by, and the app is told. */
  now?: () => number;
  /**
   * A clock that only moves forward (monotonicNow), for when pings are due and how long a watch has run: the time jumps
   * when NTP first syncs, and a jump back would hold off every ping until the time caught up.
   */
  clock?: () => number;
  watchMs?: number;
  checkingMs?: number;
  awayAfterMs?: number;
  pingMs?: number;
  pingMaxMs?: number;
}

/** Each saved phone's classic pings. */
interface PingState {
  misses: number;
  /** When it is next due a ping (on the clock). */
  nextAt: number;
  /** When it last answered one, or null. */
  answeredAt: number | null;
}

/** How long to wait after `misses` misses in a row: 30 s, then after three, 1, 2, 4 minutes and at most 5. */
export function pingInterval(misses: number, pingMs = PING_MS, pingMaxMs = PING_MAX_MS): number {
  return misses < MISSES_BEFORE_BACKOFF
    ? pingMs
    : Math.min(pingMs * 2 ** (misses - MISSES_BEFORE_BACKOFF + 1), pingMaxMs);
}

export class Presence {
  private readonly options: PresenceOptions;
  private readonly now: () => number;
  private readonly clock: () => number;
  private current: PhonePresence[] = [];
  private scanning: AbortController | null = null;
  private watchStartedAt: number | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | undefined;
  private hasScanFailed = false;
  private readonly pings = new Map<string, PingState>();
  private pingTimer: ReturnType<typeof setTimeout> | undefined;
  private isStarted = false;
  private isPinging = false;
  private isPingAgain = false;
  private hasPingFailed = false;
  private isPaused = false;

  constructor(options: PresenceOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.clock = options.clock ?? monotonicNow;
  }

  private async scan(controller: AbortController): Promise<void> {
    try {
      if ((await this.options.phones()).length === 0) return;
      // Asking first starts the monitor watching, so it hears what the scan finds.
      await this.options.devices();
      if (controller.signal.aborted) return;
      await this.options.scan(controller.signal);
      this.hasScanFailed = false;
    } catch (error) {
      // Logged once, not on every watch.
      if (!this.hasScanFailed) this.options.log(`Presence: scan failed: ${String(error)}`);
      this.hasScanFailed = true;
    } finally {
      if (this.scanning === controller) this.scanning = null;
    }
  }

  private update(phones: PairedPhone[], devices: HeardDevice[]): void {
    const awayAfterMs = this.options.awayAfterMs ?? AWAY_AFTER_MS;
    const before = new Map(this.current.map(phone => [phone.address, phone.isHere]));
    this.current = phones.map(phone => {
      const device = devices.find(known => known.address === phone.address);
      const heardAt = device?.lastSeen ?? null;
      const answeredAt = this.pings.get(phone.address)?.answeredAt ?? null;
      const lastSeen =
        heardAt === null || answeredAt === null ? (heardAt ?? answeredAt) : Math.max(heardAt, answeredAt);
      const isHere = Boolean(device?.connected) || (lastSeen !== null && this.now() - lastSeen < awayAfterMs);
      return { address: phone.address, name: phone.name, isHere, lastSeen };
    });
    for (const phone of this.current) {
      if (before.get(phone.address) !== phone.isHere) {
        this.options.log(`Presence: ${phone.name} is ${phone.isHere ? 'here' : 'away'}`);
      }
    }
  }

  /** Pings the phones that are due now, then (once started) again when the next one is due. One run at a time. */
  private pingSoon(): void {
    clearTimeout(this.pingTimer);
    if (this.isPinging) {
      this.isPingAgain = true;
      return;
    }
    this.isPinging = true;
    void this.pingRuns();
  }

  /** Whether a run was asked for during the last one; asking again starts from no. */
  private takePingAgain(): boolean {
    const isAgain = this.isPingAgain;
    this.isPingAgain = false;
    return isAgain;
  }

  private async pingRuns(): Promise<void> {
    do {
      // eslint-disable-next-line no-await-in-loop -- one run after another, on purpose
      await this.pingDue();
    } while (this.takePingAgain());
    this.isPinging = false;
    if (!this.isStarted) return;
    const next = Math.min(...Array.from(this.pings.values(), state => state.nextAt));
    const wait = Number.isFinite(next) ? Math.max(next - this.clock(), 1000) : (this.options.pingMs ?? PING_MS);
    this.pingTimer = setTimeout(() => {
      this.pingSoon();
    }, wait);
  }

  private async pingDue(): Promise<void> {
    const pingMs = this.options.pingMs ?? PING_MS;
    try {
      const saved = await this.options.phones();
      const devices = saved.length > 0 ? await this.options.devices() : [];
      for (const address of this.pings.keys()) {
        if (saved.every(phone => phone.address !== address)) this.pings.delete(address);
      }
      // One phone at a time: the radio pages one device at once anyway.
      for (const phone of saved) {
        const state = this.pings.get(phone.address) ?? { misses: 0, nextAt: 0, answeredAt: null };
        this.pings.set(phone.address, state);
        const device = devices.find(known => known.address === phone.address);
        const at = this.clock();
        const heardAt = device?.lastSeen ?? null;
        if (device?.connected || (heardAt !== null && this.now() - heardAt < pingMs)) {
          state.misses = 0;
          state.nextAt = at + pingMs;
          continue;
        }
        if (this.isPaused || at < state.nextAt) continue;
        // eslint-disable-next-line no-await-in-loop -- one phone at a time, on purpose
        const isAnswered = await this.pingOne(phone.address);
        if (isAnswered) {
          state.answeredAt = this.now();
          state.misses = 0;
        } else if (isAnswered === false) {
          state.misses += 1;
        }
        state.nextAt = at + pingInterval(state.misses, pingMs, this.options.pingMaxMs ?? PING_MAX_MS);
      }
      this.update(saved, devices);
    } catch (error) {
      this.options.log(`Presence: ${String(error)}`);
    }
  }

  /** Whether the phone answered; null when the ping could not be sent (logged once until one is sent). */
  private async pingOne(address: string): Promise<boolean | null> {
    try {
      const isAnswered = await this.options.isAnswering(address);
      this.hasPingFailed = false;
      return isAnswered;
    } catch (error) {
      if (!this.hasPingFailed) this.options.log(`Presence: ping failed: ${String(error)}`);
      this.hasPingFailed = true;
      return null;
    }
  }

  /** Starts pinging the saved phones over classic Bluetooth, for as long as the service runs. */
  start(): void {
    this.isStarted = true;
    this.pingSoon();
  }

  /** Stops pinging (the tests). */
  stop(): void {
    this.isStarted = false;
    clearTimeout(this.pingTimer);
    this.pingTimer = undefined;
  }

  /** Holds the pings back while something else needs the radio; a ping under way finishes. Those due go out after it. */
  pause(isPaused: boolean): void {
    this.isPaused = isPaused;
    if (!isPaused && this.isStarted) this.pingSoon();
  }

  /** Scans (when a phone is saved) for two minutes, or until `unwatch`. Asking again restarts the two minutes. */
  watch(): void {
    if (this.watchStartedAt === null) {
      // Someone is looking: ping every phone not heard lately now, not when its backoff says.
      for (const state of this.pings.values()) state.nextAt = 0;
      this.pingSoon();
    }
    this.watchStartedAt ??= this.clock();
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => {
      this.unwatch();
    }, this.options.watchMs ?? WATCH_MS);
    if (this.scanning) return;
    const controller = new AbortController();
    this.scanning = controller;
    void this.scan(controller);
  }

  unwatch(): void {
    clearTimeout(this.watchTimer);
    this.watchTimer = undefined;
    this.watchStartedAt = null;
    this.scanning?.abort();
    this.scanning = null;
  }

  /** Who is here now; when BlueZ cannot say, what was last known. */
  async status(): Promise<PresenceStatus> {
    try {
      const saved = await this.options.phones();
      this.update(saved, saved.length > 0 ? await this.options.devices() : []);
    } catch (error) {
      this.options.log(`Presence: ${String(error)}`);
    }
    const startedAt = this.watchStartedAt;
    const isChecking = startedAt !== null && this.clock() - startedAt < (this.options.checkingMs ?? CHECKING_MS);
    return { isChecking, phones: this.current };
  }
}

/** Scans for Bluetooth LE adverts on the system bus (`given` in the tests) until `signal` aborts, or fails. */
export async function scanLe(signal: AbortSignal, given?: MessageBus): Promise<void> {
  const dbus = await import('dbus-native');
  const bus = given ?? dbus.systemBus();
  const call = (member: string, args: { signature?: string; body?: unknown[] } = {}) =>
    bus.invoke({ destination: 'org.bluez', path: ADAPTER, interface: 'org.bluez.Adapter1', member, ...args });
  try {
    await untilConnected(bus);
    await call('SetDiscoveryFilter', {
      signature: 'a{sv}',
      body: [{ Transport: new dbus.Variant('s', 'le'), DuplicateData: new dbus.Variant('b', true) }]
    });
    await call('StartDiscovery');
    if (!signal.aborted) {
      await new Promise<void>(resolve => {
        signal.addEventListener(
          'abort',
          () => {
            resolve();
          },
          { once: true }
        );
      });
    }
    await call('StopDiscovery');
  } finally {
    // Closing also ends this client's discovery, if StopDiscovery did not run.
    await ignoreFailure(bus.close());
  }
}
