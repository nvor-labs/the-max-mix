// Wi-Fi through NetworkManager's nmcli, for the app's Settings > Wi-Fi and the phone setups.
// The Pi keeps only the network it is on: once a new one is joined, the saved connections to every other network are
// deleted (a failed join changes nothing it kept).
// Every command is an argument list, never a shell. The password reaches nmcli on stdin (`--ask`), never in argv, so
// `ps` does not show it, and it is never logged. The service runs as the kiosk user, which polkit lets manage
// NetworkManager (50-kiosk-networkmanager.rules).
import { KIOSK_LABEL } from './kiosk-name.ts';
import { runCommand } from './run-command.ts';
import type { Result, Run } from './run-command.ts';

const WIFI_TYPE = '802-11-wireless';
const CONNECT_WAIT_SECONDS = 45;
const SCAN_TIMEOUT_MS = 30_000;

export type Security = 'open' | 'psk' | 'unsupported';

export interface Network {
  ssid: string;
  /** nmcli's signal, 0 to 100. */
  signal: number;
  /** 0 to 4, for the signal icon. */
  bars: number;
  security: Security;
}

export const ERRORS = {
  wrongPassword: 'Wrong password. Check it and try again.',
  notFound: 'Network not found. Move closer to the router and refresh.',
  timeout: 'Timed out. The password may be wrong or the signal too weak.',
  disabled: 'Wi-Fi is turned off.',
  denied: 'Not allowed to change the network settings.',
  passwordLength: 'The password must be 8 to 63 characters, or 64 hexadecimal digits.',
  noNmcli: 'NetworkManager is not available.',
  generic: 'Could not connect.',
  busy: 'Already connecting. Wait for it to finish.',
  scan: 'Could not scan for networks.',
  forget: 'Could not forget the network.'
} as const;

/** Splits one line of `nmcli -t` output on unescaped colons; `\:` and `\\` are unescaped. */
export function splitTerse(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (char === '\\' && index + 1 < line.length) {
      index += 1;
      current += line.charAt(index);
    } else if (char === ':') {
      fields.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

/** The name of the kiosk's own setup hotspot (hotspot.ts). */
export const HOTSPOT_SSID = `${KIOSK_LABEL} setup`;

/** nmcli's 0 to 100 signal as 0 to 4 bars. */
export function signalBars(signal: number): number {
  if (signal >= 75) return 4;
  if (signal >= 55) return 3;
  if (signal >= 35) return 2;
  return signal > 0 ? 1 : 0;
}

/** open, psk (WPA/WPA2/WPA3 Personal) or unsupported (enterprise, WEP, anything else). */
export function classifySecurity(text: string): Security {
  const value = text.trim();
  if (value === '' || value === '--') return 'open';
  if (value.includes('802.1X') || value.includes('WEP')) return 'unsupported';
  return value.includes('WPA') ? 'psk' : 'unsupported';
}

/**
 * The visible networks in `nmcli -t -f SSID,SIGNAL,SECURITY device wifi list` output: hidden (empty) names skipped,
 * duplicates collapsed to the strongest, strongest first.
 */
export function parseScan(output: string): Network[] {
  const best = new Map<string, Network>();
  for (const line of output.split('\n')) {
    const fields = splitTerse(line);
    const [ssid = '', signalText = '', security = ''] = fields;
    if (fields.length !== 3 || ssid.trim() === '') continue;
    const parsed = Math.trunc(Number(signalText));
    const signal = Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(100, parsed));
    const known = best.get(ssid);
    if (!known || signal > known.signal) {
      best.set(ssid, { ssid, signal, bars: signalBars(signal), security: classifySecurity(security) });
    }
  }
  // eslint-disable-next-line unicorn/prefer-iterator-to-array -- TypeScript's ES2024 lib has no Iterator#toArray yet.
  return [...best.values()].toSorted(
    (a, b) => b.signal - a.signal || a.ssid.toLowerCase().localeCompare(b.ssid.toLowerCase())
  );
}

/** A WPA passphrase: 8 to 63 characters, or 64 hexadecimal digits. */
export const isValidPsk = (password: string): boolean =>
  password.length === 64 ? /^[\da-f]{64}$/i.test(password) : password.length >= 8 && password.length <= 63;

/**
 * Whether nmcli could take `value`, in the place of a network's name, for one of its options or a request for help:
 * it reads --ask and --show-secrets wherever they stand, and help (or any start of it) as asking for help, which prints
 * the usage and exits 0 as if it had joined. Nothing marks an argument as not an option, so a network named so cannot be
 * joined with nmcli.
 */
function isNmcliOption(value: string): boolean {
  return value.startsWith('-') || 'help'.startsWith(value);
}

/**
 * The name of the network the Wi-Fi is on, from `nmcli -t -f ACTIVE,SSID device wifi list` output, or null when it is
 * on none. While the setup hotspot is up, NetworkManager lists it as the active network, but the kiosk is on no network
 * then: counting it would make the app think it is online (and reload, closing the hotspot's dialog).
 */
export function parseActiveSsid(output: string): string | null {
  for (const line of output.split('\n')) {
    const [active, ssid = ''] = splitTerse(line);
    if (active === 'yes' && ssid !== '' && ssid !== HOTSPOT_SSID) return ssid;
  }
  return null;
}

/** A short message for the user from a failed nmcli call. Never echoes nmcli's text, which may name the network. */
export function friendlyError(code: number, stderr: string): string {
  const text = stderr.toLowerCase();
  if (code === 124 || text.includes('timeout expired') || text.includes('timed out')) return ERRORS.timeout;
  if (code === 127) return ERRORS.noNmcli;
  if (text.includes('secrets were required') || text.includes('no secrets')) return ERRORS.wrongPassword;
  if (text.includes('psk') && text.includes('invalid')) return ERRORS.passwordLength;
  if (text.includes('no network with ssid') || text.includes('could not be found')) return ERRORS.notFound;
  if (text.includes('disabled')) return ERRORS.disabled;
  if (text.includes('not authorized') || text.includes('insufficient privileges')) return ERRORS.denied;
  return ERRORS.generic;
}

export class ScanError extends Error {}

export interface ConnectRequest {
  ssid: string;
  password: string;
  /** A network that does not broadcast its name, joined by name; an empty password means it is open. */
  hidden: boolean;
  security: Security;
}

/** The outcome of a connect: the message is safe to show. */
export type ConnectResult = { ok: true } | { ok: false; error: string };

/** Why a join cannot be tried with this name, password and security (a message that is safe to show), or null. */
function refusal(ssid: string, password: string, security: Security): string | null {
  if (security === 'unsupported') return ERRORS.generic;
  // A line break would end the password nmcli reads on stdin, and the rest would answer its next question.
  if (security === 'psk' && (!isValidPsk(password) || /\p{Cc}/u.test(password))) return ERRORS.passwordLength;
  // An argument cannot hold a NUL, and nmcli would read an option-like name as its option (and then the password on
  // stdin as the network's name).
  if (ssid.includes('\0') || isNmcliOption(ssid)) return ERRORS.generic;
  return null;
}

export class Nmcli {
  private readonly run: Run;
  // One scan at a time: a second caller shares it. One change at a time: no join or forget while one is running.
  private scanning: Promise<Network[]> | undefined;
  private isChanging = false;

  constructor(run: Run = runCommand) {
    this.run = run;
  }

  private async call(argv: string[], stdin?: string, timeoutMs?: number): Promise<Result> {
    const result = await this.run(argv, stdin, timeoutMs);
    if (result.code !== 0) {
      // The argv holds no secret, and neither does nmcli's stderr: the password only ever travels on stdin.
      console.info(`${argv.slice(0, 4).join(' ')} exited ${result.code}: ${result.stderr.trim().slice(0, 160)}`);
    }
    return result;
  }

  /**
   * Turns the radio on and has NetworkManager scan, then lists the networks it found. Scanning leaves the network the
   * Wi-Fi is on alone. Rejects with a ScanError whose message is safe to show.
   */
  private async rescan(): Promise<Network[]> {
    await this.call(['nmcli', 'radio', 'wifi', 'on']);
    const { code, stdout, stderr } = await this.call(
      ['nmcli', '-t', '-f', 'SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', 'yes'],
      undefined,
      SCAN_TIMEOUT_MS
    );
    if (code !== 0) {
      const isKnown = code === 124 || code === 127 || stderr.toLowerCase().includes('disabled');
      throw new ScanError(isKnown ? friendlyError(code, stderr) : ERRORS.scan);
    }
    return parseScan(stdout);
  }

  private async wifiUuids(isActive: boolean): Promise<string[]> {
    const argv = ['nmcli', '-t', '-f', 'UUID,TYPE', 'connection', 'show'];
    if (isActive) argv.push('--active');
    const { code, stdout } = await this.call(argv);
    const lines = code === 0 ? stdout.split('\n') : [];
    return lines
      .map(line => splitTerse(line))
      .filter(row => row.length === 2 && row[1] === WIFI_TYPE)
      .map(([uuid = '']) => uuid);
  }

  private async connectOnce({ ssid, password, hidden, security: given }: ConnectRequest): Promise<ConnectResult> {
    let security = given;
    if (hidden) security = password ? 'psk' : 'open';
    const refused = refusal(ssid, password, security);
    if (refused) return { ok: false, error: refused };
    const [activeBefore, savedBefore] = await Promise.all([this.wifiUuids(true), this.wifiUuids(false)]);

    const argv = ['nmcli', '--wait', String(CONNECT_WAIT_SECONDS)];
    if (security === 'psk') argv.push('--ask');
    argv.push('device', 'wifi', 'connect', ssid);
    if (hidden) argv.push('hidden', 'yes');
    const stdin = security === 'psk' ? `${password}\n` : '';
    const { code, stderr } = await this.call(argv, stdin, (CONNECT_WAIT_SECONDS + 15) * 1000);
    if (code === 0) {
      await this.forgetAllBut(ssid);
      return { ok: true };
    }

    const saved = new Set(savedBefore);
    const savedNow = await this.wifiUuids(false);
    for (const uuid of savedNow) {
      // One at a time: NetworkManager handles these in order anyway.
      // eslint-disable-next-line no-await-in-loop -- see above
      if (!saved.has(uuid)) await this.call(['nmcli', 'connection', 'delete', 'uuid', uuid]);
    }
    const [previous] = activeBefore;
    const activeNow = new Set(await this.wifiUuids(true));
    if (previous !== undefined && activeBefore.every(uuid => !activeNow.has(uuid))) {
      await this.call(['nmcli', 'connection', 'up', 'uuid', previous], undefined, CONNECT_WAIT_SECONDS * 1000);
    }
    return { ok: false, error: friendlyError(code, stderr) };
  }

  /** The saved Wi-Fi connections, each with its network's name; the setup hotspot (an access point) is not one. */
  private async savedConnections(): Promise<{ uuid: string; ssid: string }[]> {
    const rows = await Promise.all(
      (await this.wifiUuids(false)).map(async uuid => {
        const { code, stdout } = await this.call([
          'nmcli',
          '-g',
          '802-11-wireless.ssid,802-11-wireless.mode',
          'connection',
          'show',
          'uuid',
          uuid
        ]);
        // One value a line, with nmcli's terse escapes.
        const [ssid = '', mode = ''] = stdout.split('\n').map(line => splitTerse(line).join(':'));
        return code === 0 && ssid !== '' && mode !== 'ap' ? { uuid, ssid } : null;
      })
    );
    return rows.filter(row => row !== null);
  }

  /** Deletes the saved connections to every network but this one (and never the setup hotspot), so only it is kept. */
  private async forgetAllBut(ssid: string): Promise<void> {
    const connections = await this.savedConnections();
    for (const row of connections) {
      if (row.ssid === ssid) continue;
      // One at a time: NetworkManager handles these in order anyway. A failure is logged by call() and otherwise
      // ignored: the join itself worked.
      // eslint-disable-next-line no-await-in-loop -- see above
      await this.call(['nmcli', 'connection', 'delete', 'uuid', row.uuid]);
    }
  }

  /** Runs `change` unless a join or forget is still running, which it would undo or be undone by. */
  private async oneAtATime(change: () => Promise<ConnectResult>): Promise<ConnectResult> {
    if (this.isChanging) return { ok: false, error: ERRORS.busy };
    this.isChanging = true;
    try {
      return await change();
    } finally {
      this.isChanging = false;
    }
  }

  private async forgetNow(ssid: string): Promise<ConnectResult> {
    let isForgotten = true;
    const connections = await this.savedConnections();
    for (const row of connections) {
      if (row.ssid !== ssid) continue;
      // One at a time: NetworkManager handles these in order anyway.
      // eslint-disable-next-line no-await-in-loop -- see above
      const { code } = await this.call(['nmcli', 'connection', 'delete', 'uuid', row.uuid]);
      if (code !== 0) isForgotten = false;
    }
    return isForgotten ? { ok: true } : { ok: false, error: ERRORS.forget };
  }

  /** The names of the networks the Pi keeps, to join again by itself: once each, in name order. */
  async saved(): Promise<string[]> {
    const names = new Set((await this.savedConnections()).map(({ ssid }) => ssid));
    return [...names].toSorted((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }

  /**
   * Deletes every saved connection to a network, password and all, so the Pi never joins it again by itself. When it is
   * the one the Wi-Fi is on, the Pi leaves it.
   */
  async forget(ssid: string): Promise<ConnectResult> {
    return this.oneAtATime(() => this.forgetNow(ssid));
  }

  /** The name of the network the Wi-Fi is on now, or null when it is on none or NetworkManager cannot say. */
  async current(): Promise<string | null> {
    // What NetworkManager already knows: a scan would take seconds, and this is asked each time the settings open.
    const { code, stdout } = await this.call([
      'nmcli',
      '-t',
      '-f',
      'ACTIVE,SSID',
      'device',
      'wifi',
      'list',
      '--rescan',
      'no'
    ]);
    return code === 0 ? parseActiveSsid(stdout) : null;
  }

  /**
   * The network the Wi-Fi is on, with its password, as `connect` would join it (test-setup.ts); null when it is on none,
   * or on one `connect` does not join (a company's, with a name and a password of one's own).
   */
  async joined(): Promise<ConnectRequest | null> {
    const [uuid] = await this.wifiUuids(true);
    if (uuid === undefined) return null;
    // --show-secrets, as the password is not shown otherwise. The security comes last: an open network has none, and
    // nmcli then prints no line for it.
    const { code, stdout } = await this.call([
      'nmcli',
      '--show-secrets',
      '-g',
      '802-11-wireless.ssid,802-11-wireless.hidden,802-11-wireless.mode,802-11-wireless-security.key-mgmt,802-11-wireless-security.psk',
      'connection',
      'show',
      'uuid',
      uuid
    ]);
    if (code !== 0) return null;
    const [ssid = '', hiddenAnswer = '', mode = '', keys = '', password = ''] = stdout
      .split('\n')
      .map(line => splitTerse(line).join(':'));
    if (ssid === '' || mode === 'ap') return null;
    const isHidden = hiddenAnswer === 'yes';
    if (keys === '') return { ssid, password: '', hidden: isHidden, security: 'open' };
    return password !== '' && (keys === 'wpa-psk' || keys === 'sae')
      ? { ssid, password, hidden: isHidden, security: 'psk' }
      : null;
  }

  /** Turns the radio on, then lists the networks in range. Rejects with a ScanError whose message is safe to show. */
  async scan(): Promise<Network[]> {
    const pending = (this.scanning ??= this.rescan());
    try {
      return await pending;
    } finally {
      if (this.scanning === pending) this.scanning = undefined;
    }
  }

  /**
   * Joins a network. Once joined, the saved connections to every other network are deleted, so the Pi keeps only this
   * one. A failed attempt deletes only the profile it created and brings the Wi-Fi that was on back.
   */
  async connect(request: ConnectRequest): Promise<ConnectResult> {
    return this.oneAtATime(() => this.connectOnce(request));
  }
}

/** The network named in the body of POST /wifi/forget, or null when there is none. */
export function parseForgetRequest(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const { ssid } = value as Record<string, unknown>;
  return typeof ssid === 'string' && ssid !== '' && ssid.length <= 32 ? ssid : null;
}

/** The body of POST /wifi/connect as a request, or null when it is not one. */
export function parseConnectRequest(value: unknown): ConnectRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const { ssid, password, hidden, security } = value as Record<string, unknown>;
  if (security !== 'open' && security !== 'psk') return null;
  if (typeof ssid !== 'string' || typeof password !== 'string') return null;
  // A network name is at most 32 bytes; a passphrase at most 64 characters.
  return ssid === '' || ssid.length > 32 || password.length > 64
    ? null
    : { ssid, password, hidden: hidden === true, security };
}
