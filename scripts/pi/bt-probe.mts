// A throwaway probe for the Pi, run over SSH: `sudo node bt-probe.mts pick` or `sudo node bt-probe.mts watch`.
// It records what BlueZ really does, so pairing and presence changes can be checked on the Pi before any PR.
//
// pick:  scans Classic and LE, lists devices nearby with their names as they come in, and on a number + Enter freezes
//        that device's name and address, pairs with it (this probe's agent says yes and prints any code to compare),
//        then reports what BlueZ ends up with: the address after pairing, and which keys the bond holds.
// watch: scans LE for 8 s every 30 s, like presence.ts, and prints when each paired device was last heard.
//
// Every BlueZ change goes to ~/bt-probe-<time>.jsonl, and every name a device takes to ~/bt-probe-<time>-names.tsv
// (appended, never rewritten: time, seconds since first heard, address, Classic or LE, old and new name). dbus-native comes from the installed kiosk-server
// (KIOSK_SERVER_DIR, default /opt/the-max-mix/server). Stop kiosk-server pairing first; presence can keep running.
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const kioskServer = process.env['KIOSK_SERVER_DIR'] ?? '/opt/the-max-mix/server';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dbus: any = createRequire(path.join(kioskServer, 'package.json'))('dbus-native');

const ADAPTER = '/org/bluez/hci0';
const AGENT = '/org/themaxmix/probe_agent';
const DEVICE = 'org.bluez.Device1';
const mode = process.argv[2] ?? 'pick';
const started = new Date().toISOString().replaceAll(/[:.]/g, '-');
const home = process.env['SUDO_USER'] ? `/home/${process.env['SUDO_USER']}` : homedir();
const logFile = path.join(home, `bt-probe-${started}.jsonl`);
/** One line per name a device takes, appended and never rewritten: when, how long after first heard, which device. */
const namesFile = path.join(home, `bt-probe-${started}-names.tsv`);

type Properties = Record<string, unknown>;
/** A property's value as the names file shows it: a string as it is, anything else as JSON. */
const show = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

appendFileSync(namesFile, 'time\tseconds_since_first_heard\taddress\taddress_type\tbearer\tfield\told\tnew\tpath\n');
const firstHeard = new Map<string, number>();
const names = new Map<string, Record<string, string>>();
/** Logged beside the names, so the file shows when the full name arrives relative to pairing. */
const FIELDS = ['Name', 'Alias', 'Paired', 'Bonded', 'Connected', 'ServicesResolved', 'Address'] as const;
/** Notes each change of a device's name, address or pairing state in the names file. */
function noteNames(objectPath: string, changed: Properties): void {
  const now = Date.now();
  if (!firstHeard.has(objectPath)) firstHeard.set(objectPath, now);
  const known = names.get(objectPath) ?? {};
  const props = view.get(objectPath)?.[DEVICE] ?? changed;
  for (const field of FIELDS) {
    if (!Object.hasOwn(changed, field)) continue;
    const value = changed[field] === undefined ? '' : show(changed[field]);
    if (value === (known[field] ?? '')) continue;
    const seconds = ((now - (firstHeard.get(objectPath) ?? now)) / 1000).toFixed(1);
    const bearer = 'Class' in props ? 'classic' : 'le';
    appendFileSync(
      namesFile,
      `${new Date(now).toISOString()}\t${seconds}\t${String(props.Address ?? '')}\t${String(props.AddressType ?? 'public')}\t${bearer}\t${field}\t${known[field] ?? ''}\t${value}\t${objectPath}\n`
    );
    known[field] = value;
  }
  names.set(objectPath, known);
}

const record = (event: string, data: Record<string, unknown>): void => {
  appendFileSync(logFile, `${JSON.stringify({ time: new Date().toISOString(), event, ...data })}\n`);
};
const say = (line: string): void => {
  console.log(line);
  record('note', { line });
};
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const bus = dbus.systemBus();
while (!bus.name) await sleep(10);

const call = (
  objectPath: string,
  iface: string,
  member: string,
  args: { signature?: string; body?: unknown[] } = {},
  timeout?: number
) =>
  bus.invoke(
    { destination: 'org.bluez', path: objectPath, interface: iface, member, ...args },
    timeout ? { timeout } : undefined
  );
const quietly = async (work: PromiseLike<unknown>) => {
  try {
    await work;
  } catch {
    // Nothing to undo.
  }
};

const view = await bus.objects('org.bluez', '/');
const lastHeard = new Map<string, number>();
const devices = (): Record<string, Properties> => view.filter(DEVICE);
const adapterAddress = text(view.get(ADAPTER)?.['org.bluez.Adapter1']?.Address);

record('start', { mode, adapterAddress, devices: devices(), adapter: view.get(ADAPTER) });
view.on('added', (objectPath: string, interfaces: Record<string, Properties>) => {
  const properties = interfaces[DEVICE];
  if (!properties) return;
  lastHeard.set(objectPath, Date.now());
  record('added', { path: objectPath, properties });
  noteNames(objectPath, properties);
});
view.on('removed', (objectPath: string, removed: string[]) => {
  record('removed', { path: objectPath, interfaces: removed });
});
view.on('changed', (objectPath: string, iface: string, changed: Properties, invalidated: string[]) => {
  if (iface !== DEVICE && iface !== 'org.bluez.Adapter1') return;
  if ('RSSI' in changed || 'ManufacturerData' in changed) lastHeard.set(objectPath, Date.now());
  if (iface === DEVICE) noteNames(objectPath, changed);
  // Signal strength alone is noisy: keep it out of the log unless something else changed too.
  const keys = Object.keys(changed).filter(key => key !== 'RSSI');
  if (mode === 'watch' || keys.length > 0) record('changed', { path: objectPath, iface, changed, invalidated });
  const isWorthPrinting = ['Name', 'Alias', 'Address', 'Paired', 'Bonded'].some(key => Object.hasOwn(changed, key));
  if (!isWorthPrinting) return;
  const shown = Object.fromEntries(keys.map(key => [key, changed[key]]));
  console.log(`  ${objectPath}: ${JSON.stringify(shown)}`);
});

/** Whether a folder in /var/lib/bluetooth/<adapter> is named for a device's address (AA:BB:CC:DD:EE:FF). */
const isAddress = (name: string) => {
  const parts = name.split(':');
  return parts.length === 6 && parts.every(part => /^[\dA-F]{2}$/.test(part));
};

/** The section names (never the keys) of each bond BlueZ stored for this adapter. Needs root. */
function bonds(): Record<string, string[]> {
  const dir = `/var/lib/bluetooth/${adapterAddress}`;
  const found: Record<string, string[]> = {};
  try {
    for (const entry of readdirSync(dir)) {
      if (!isAddress(entry)) continue;
      try {
        const info = readFileSync(path.join(dir, entry, 'info'), 'utf8');
        const name = /^Name=(.*)$/m.exec(info)?.[1] ?? '';
        found[entry] = [`Name=${name}`, ...Array.from(info.matchAll(/^\[(.+)\]$/gm), match => match[1] ?? '')];
      } catch {
        // No info file: not bonded.
      }
    }
  } catch (error) {
    found['error'] = [`${String(error)} (run with sudo to read bonds)`];
  }
  return found;
}

async function scan(transport: string): Promise<void> {
  await call(ADAPTER, 'org.bluez.Adapter1', 'SetDiscoveryFilter', {
    signature: 'a{sv}',
    body: [{ Transport: new dbus.Variant('s', transport), DuplicateData: new dbus.Variant('b', true) }]
  });
  await call(ADAPTER, 'org.bluez.Adapter1', 'StartDiscovery');
}
const stopScan = () => quietly(call(ADAPTER, 'org.bluez.Adapter1', 'StopDiscovery'));

const nothing = (): null => null;

async function registerAgent(): Promise<void> {
  const agent = dbus.defineInterface({
    name: 'org.bluez.Agent1',
    methods: {
      Release: nothing,
      RequestConfirmation: {
        in: { device: 'o', passkey: 'u' },
        handler: (...args: unknown[]) => {
          say(`Agent: confirming code for ${JSON.stringify(args)} (check it matches the phone)`);
          return null;
        }
      },
      RequestAuthorization: {
        in: { device: 'o' },
        handler: (device: string) => (say(`Agent: authorising ${device}`), null)
      },
      AuthorizeService: {
        in: { device: 'o', uuid: 's' },
        handler: (device: string, uuid: string) => (say(`Agent: service ${uuid} for ${device}`), null)
      },
      RequestPinCode: {
        in: { device: 'o' },
        out: { pinCode: 's' },
        handler: () => (say('Agent: PIN asked, answering 0000'), '0000')
      },
      RequestPasskey: {
        in: { device: 'o' },
        out: { passkey: 'u' },
        handler: () => (say('Agent: passkey asked, answering 0'), 0)
      },
      DisplayPinCode: {
        in: { device: 'o', pinCode: 's' },
        handler: (_device: string, pin: string) => (say(`Agent: PIN ${pin}`), null)
      },
      DisplayPasskey: {
        in: { device: 'o', passkey: 'u', entered: 'q' },
        handler: (_device: string, passkey: number) => (say(`Agent: passkey ${passkey}`), null)
      },
      Cancel: () => (say('Agent: cancelled'), null)
    }
  });
  await bus.export(AGENT, agent);
  await call('/org/bluez', 'org.bluez.AgentManager1', 'RegisterAgent', {
    signature: 'os',
    body: [AGENT, 'KeyboardDisplay']
  });
  await call('/org/bluez', 'org.bluez.AgentManager1', 'RequestDefaultAgent', { signature: 'o', body: [AGENT] });
}

const finish = async (code = 0): Promise<never> => {
  await stopScan();
  await quietly(call('/org/bluez', 'org.bluez.AgentManager1', 'UnregisterAgent', { signature: 'o', body: [AGENT] }));
  say(`Log: ${logFile}`);
  say(`Names: ${namesFile}`);
  await quietly(view.close());
  await quietly(bus.close());
  process.exit(code);
};
process.on('SIGINT', () => void finish());

const row = (props: Properties) => {
  const rssi = typeof props['RSSI'] === 'number' ? `${props['RSSI']} dBm` : '';
  return (
    `${text(props['Name']) || '-'} | alias ${text(props['Alias'])} | ${text(props['Address'])} (${text(props['AddressType']) || 'public'})` +
    ` | ${'Class' in props ? 'classic' : 'le'} | ${text(props['Icon']) || '-'} | ${rssi}`
  );
};

async function pick(): Promise<void> {
  await registerAgent();
  await scan('auto');
  say(
    'Scanning Classic and LE. Open Settings > Bluetooth on the phone. Type a number and Enter to pair; Ctrl+C quits.'
  );
  let shown: [string, Properties][] = [];
  const draw = () => {
    const now = Date.now();
    shown = Object.entries(devices())
      .filter(([objectPath, props]) => !props['Paired'] && now - (lastHeard.get(objectPath) ?? 0) < 30_000)
      .toSorted(([, a], [, b]) => Number(b['RSSI'] ?? -999) - Number(a['RSSI'] ?? -999))
      .slice(0, 25);
    console.log(`\n--- ${new Date().toLocaleTimeString()} ---`);
    for (const [index, [, props]] of shown.entries()) console.log(`${String(index + 1).padStart(2)}. ${row(props)}`);
  };
  const timer = setInterval(draw, 3000);
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const choice = shown[Number(line.trim()) - 1];
    if (!choice) continue;
    clearInterval(timer);
    lines.close();
    const [objectPath, props] = choice;
    const frozen = {
      path: objectPath,
      name: text(props['Name']),
      alias: text(props['Alias']),
      address: text(props['Address']),
      addressType: text(props['AddressType'])
    };
    record('picked', frozen);
    say(`Picked and froze: ${row(props)}`);
    const before = bonds();
    await stopScan();
    say('Pairing… accept on the phone.');
    try {
      await call(objectPath, DEVICE, 'Pair', {}, 90_000);
      say('Pair() returned OK.');
    } catch (error) {
      say(`Pair() failed: ${String((error as { dbusName?: string }).dbusName ?? error)}`);
    }
    say('Waiting 15 s for keys and names to settle…');
    await sleep(15_000);
    const after = view.get(objectPath)?.[DEVICE] ?? {};
    const result = {
      frozenName: frozen.name || frozen.alias,
      addressAtTap: `${frozen.address} (${frozen.addressType})`,
      addressNow: `${text(after.Address)} (${text(after.AddressType)})`,
      nameNow: text(after.Name),
      paired: after.Paired,
      bonded: after.Bonded,
      connected: after.Connected,
      bondsBefore: before,
      bondsAfter: bonds()
    };
    record('result', result);
    console.log(JSON.stringify(result, null, 2));
    say(
      'An [IdentityResolvingKey] in bondsAfter means presence can recognise this phone later. Next: `sudo node bt-probe.mts watch`.'
    );
    await quietly(call(objectPath, DEVICE, 'Disconnect'));
    await finish();
  }
}

/** Prints and logs when each paired device was last heard. */
function reportPresence(): void {
  const now = Date.now();
  console.log(`\n--- ${new Date().toLocaleTimeString()} ---`);
  for (const [objectPath, props] of Object.entries(devices())) {
    if (!props['Paired'] && !props['Bonded']) continue;
    const heard = lastHeard.get(objectPath);
    const ago = heard ? `heard ${Math.round((now - heard) / 1000)} s ago` : 'not heard';
    console.log(`${row(props)} | ${props['Connected'] ? 'connected | ' : ''}${ago}`);
    record('presence', {
      path: objectPath,
      address: props['Address'],
      name: props['Name'],
      heardAgoMs: heard ? now - heard : null
    });
  }
}

async function watch(): Promise<void> {
  say('Every 30 s: LE scan for 8 s, then when each paired device was last heard. Ctrl+C quits.');
  for (;;) {
    await quietly(scan('le'));
    await sleep(8000);
    await stopScan();
    reportPresence();
    await sleep(22_000);
  }
}

for (const [objectPath, props] of Object.entries(devices())) noteNames(objectPath, props);
say(`bt-probe ${mode}, adapter ${adapterAddress}, logging to ${logFile}, names to ${namesFile}`);
if (mode === 'watch') await watch();
else if (mode === 'pick') await pick();
else {
  console.error('usage: sudo node bt-probe.mts pick|watch');
  await finish(2);
}
