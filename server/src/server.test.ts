// @vitest-environment node
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOLOIST_KEY_PAGE } from '../../shared/src/soloist.ts';
import type { Action } from './actions.ts';
import { appHeaders } from './app-files.ts';
import { journalLog, parseAppLog } from './app-log.ts';
import type { AppLog } from './app-log.ts';
import { BluetoothError } from './bluetooth.ts';
import type { Viewer } from './camera.ts';
import { GuideError } from './claude/guide.ts';
import type { Turn } from './claude/guide.ts';
import type { Deps } from './deps.ts';
import { dump, exchange, silence } from './fixtures.ts';
import type { HealthReport, HealthTaken } from './health-report.ts';
import { HotspotError } from './hotspot.ts';
import { isFromApp, LOCAL_ORIGIN } from './http.ts';
import type { UpdateStatus } from './image-update.ts';
import type { LightsStatus, SetRequest } from './lights.ts';
import { ERRORS, ScanError } from './nmcli.ts';
import type { ConnectRequest } from './nmcli.ts';
import { PAIRING_ERRORS } from './phone-pairing.ts';
import { parseDump } from './pipewire.ts';
import type { Choice } from './pipewire.ts';
import type { RegistryIdentity } from './registry.ts';
import { handleRequest } from './requests.ts';
import { speakerNames, speakerVolumes } from './routes/audio.ts';
import { repeatAfter } from './server.ts';
import type { SoloistRequest } from './soloist.ts';
import type { SonosChange } from './sonos-events.ts';
import { SonosError } from './sonos.ts';
import type { SonosOperations, SonosRequest } from './sonos.ts';

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a made-up address of the Pi on a home network
const PI_ADDRESS = '192.168.1.42';

const ORIGIN = 'https://the-max-mix.countdown.build';
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const speaker = { address: 'AA:BB:CC:DD:EE:FF', name: 'Kitchen speaker', paired: true, connected: true };
const HOTSPOT_INFO = {
  ssid: 'THE MAX MIX setup',
  password: 'ABCD2345EF',
  // eslint-disable-next-line sonarjs/no-clear-text-protocols -- the setup page is plain http on the hotspot, by design
  url: 'http://10.42.0.1/',
  wifiQr: ['101'],
  urlQr: ['010']
};
const MONITOR = {
  adapter: null,
  devices: [],
  nearby: 3,
  verbose: false,
  log: [{ id: 1, time: 1, message: 'Scanning on' }]
};
const addressBody = (address: unknown) => ({ body: { address } });
const unavailable = () => Promise.reject(new BluetoothError('Bluetooth is not available on this device.'));
const otherFailure = () => Promise.reject(new Error('dbus: /private/path failed'));
const busy = () => Promise.reject(new BluetoothError('Bluetooth is busy. Wait a moment and try again.'));
const odd = () => Promise.reject(new Error('internal detail'));

/** A handover kept in memory, as handover.ts keeps it in a file. */
function memoryHandover(): Deps['handover'] {
  let kept: Record<string, string> | null = null;
  return {
    save: handover => {
      kept = handover;
      return Promise.resolve();
    },
    read: () => Promise.resolve(kept),
    remove: () => {
      kept = null;
      return Promise.resolve();
    }
  };
}

const LIGHTS: LightsStatus = {
  state: 'ready',
  lights: [
    {
      id: 'light.kitchen',
      name: 'Kitchen',
      on: true,
      brightness: 40,
      dimmable: true,
      colour: null,
      colourful: false,
      available: true
    }
  ]
};

const HEALTH_REPORT: HealthReport = {
  version: 'v1.0.0+aaa',
  update_failure: {
    at: '2026-12-05T04:31:02.000Z',
    version: 'v1.0.1+bbb',
    result: 'failed',
    logs: [
      {
        at: '2026-12-05T04:30:00.000Z',
        level: 'error',
        _msg: 'The download broke off.',
        unit: 'kiosk-update-nightly.service'
      }
    ]
  },
  vitals: {
    cpu_temp_c: 61.3,
    cpu_percent: 37.5,
    throttled: false,
    under_voltage: true,
    uptime_s: 432_010,
    disk_free_mb: 20_480,
    memory_available_mb: 5120,
    memory_total_mb: 8443,
    wifi_rssi_dbm: -58
  },
  errors: [],
  errors_cursor: null,
  tailscale: 'joined'
};

const HEALTH_STATE = { version: 'v1.0.0+aaa', under_voltage: true, tailscale: 'joined' } as const;

function fakes(overrides: Partial<Deps> = {}, hotspotError?: Error, isPairingFailing = false) {
  const verboseCalls: boolean[] = [];
  const pairingCalls: string[] = [];
  const presenceCalls: string[] = [];
  const hotspotCalls: string[] = [];
  const cameraViewers = new Set<Viewer>();
  const connected: string[] = [];
  const removed: string[] = [];
  const performed: Action[] = [];
  const brightnesses: (number | { percent: number; fade: boolean })[] = [];
  const zones: string[] = [];
  const finishes: (string | null)[] = [];
  const finishedDevices: string[] = [];
  const soloistRequests: SoloistRequest[] = [];
  const soloistStops: true[] = [];
  const soloistForgets: string[] = [];
  const claudeTurns: Turn[] = [];
  const popups: string[] = [];
  const codeKeys: string[] = [];
  const takenLogins: unknown[] = [];
  const savedKeys: [device: object, key: string][] = [];
  const claudeSetups: boolean[] = [];
  const testSetupCalls: unknown[] = [];
  const lightCalls: unknown[] = [];
  const lightListeners = new Set<(status: LightsStatus) => void>();
  const routed: Choice[][] = [];
  const volumes: [Choice, number][] = [];
  const played: SonosRequest[] = [];
  const logged: AppLog[] = [];
  const cspLogged: string[] = [];
  const taken: HealthTaken[] = [];
  const joined: ConnectRequest[] = [];
  const forgotten: string[] = [];
  const kept: RegistryIdentity[] = [];
  const listeners = new Set<(change: SonosChange) => void>();
  let beats = 0;
  let clock = 0;
  const deps: Deps = {
    graph: () => Promise.resolve(parseDump(dump())),
    route: choices => {
      routed.push(choices);
      return Promise.resolve();
    },
    setVolume: (target, volume) => {
      volumes.push([target, volume]);
      return Promise.resolve(target.name === 'Gone' || target.id === 'raop_sink.Gone' ? 0 : 1);
    },
    perform: action => {
      performed.push(action);
      return Promise.resolve();
    },
    sonos: request => {
      played.push(request);
      if (request.room === 'Attic') {
        return Promise.reject(new SonosError('Sonos: speaker name not found in topology: Attic'));
      }
      return request.room === 'Broken' ? Promise.reject(new Error('internal detail')) : Promise.resolve();
    },
    sonosCalls: sonosFake(true),
    sonosEvents: {
      add: client => {
        listeners.add(client);
        return () => listeners.delete(client);
      }
    },
    now: () => (clock += 1500),
    heartbeat: () => {
      beats += 1;
    },
    heartbeatAge: () => (beats === 0 ? null : 12_000),
    updates: { status: () => Promise.reject(new Error('no status expected')) },
    healthReport: {
      read: () => Promise.resolve(HEALTH_REPORT),
      state: () => Promise.resolve(HEALTH_STATE),
      ack: report => {
        taken.push(report);
        return Promise.resolve();
      }
    },
    log: entry => {
      logged.push(entry);
    },
    cspLog: entry => {
      cspLogged.push(entry.message);
    },
    wifi: {
      scan: () => Promise.resolve([{ ssid: 'Home', signal: 80, bars: 4, security: 'psk' }]),
      current: () => Promise.resolve('Home'),
      address: () => PI_ADDRESS,
      connect: request => {
        joined.push(request);
        return Promise.resolve(request.password === 'right-password' ? { ok: true } : { ok: false, error: 'Nope.' });
      },
      saved: () => Promise.resolve(['Home', 'Office']),
      forget: ssid => {
        forgotten.push(ssid);
        return Promise.resolve({ ok: true });
      }
    },
    handover: memoryHandover(),
    registry: {
      save: identity => {
        kept.push(identity);
        return Promise.resolve();
      }
    },
    oauth: {
      save: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      token: () => Promise.resolve(null)
    },
    tailscale: () => Promise.resolve('waiting'),
    serial: () => Promise.resolve(null),
    app: url =>
      Promise.resolve(
        url.split('?', 1)[0] === '/'
          ? {
              type: 'text/html; charset=utf-8',
              body: Buffer.from('<p>app</p>'),
              cache: 'no-cache',
              headers: appHeaders(['https://api.countdown.build'])
            }
          : null
      ),
    lyrics: query => {
      if (query.title === 'Down') return Promise.reject(new Error('unreachable'));
      return Promise.resolve(query.title === 'Known' ? { source: 'NetEase', lrc: '[00:01.00]Placeholder' } : null);
    },
    hotspot: {
      start: () => {
        hotspotCalls.push('start');
        return hotspotError ? Promise.reject(hotspotError) : Promise.resolve(HOTSPOT_INFO);
      },
      stop: () => {
        hotspotCalls.push('stop');
        return Promise.resolve();
      },
      status: () => ({ state: 'running' }),
      handlePortal: (_request, response) => {
        hotspotCalls.push('portal');
        response.writeHead(200).end('portal page');
        return Promise.resolve();
      }
    },
    camera: {
      available: () => Promise.resolve(true),
      watch: viewer => {
        cameraViewers.add(viewer);
        return () => cameraViewers.delete(viewer);
      }
    },
    screen: () => Promise.resolve({ width: 1280, height: 800, brightness_control: false }),
    setBrightness: (percent, isFaded) => {
      brightnesses.push(isFaded ? { percent, fade: isFaded } : percent);
      return Promise.resolve(1);
    },
    setTimezone: zone => {
      zones.push(zone);
      return Promise.resolve(zone === 'Mars/Olympus_Mons' ? 'unknown' : 'changed');
    },
    finishSetup: (zone, deviceId) => {
      finishes.push(zone);
      if (deviceId !== null) finishedDevices.push(deviceId);
      if (zone === null) return Promise.resolve('none');
      return Promise.resolve(zone === 'Mars/Olympus_Mons' ? 'unknown' : 'changed');
    },
    setupDone: () => Promise.resolve(finishedDevices.at(-1) ?? null),
    testSetup: {
      state: () => Promise.resolve({ on: true, restoring: false, joining: false, people: 'the people', devices: {} }),
      setOn: isOn => {
        testSetupCalls.push(isOn);
        return Promise.resolve();
      },
      save: request => {
        testSetupCalls.push(request);
        return Promise.resolve();
      },
      restore: () => {
        testSetupCalls.push('restore');
        return Promise.resolve(testSetupCalls.includes(true));
      },
      done: () => {
        testSetupCalls.push('done');
        return Promise.resolve();
      }
    },
    setClaudeSetup: isOn => {
      claudeSetups.push(isOn);
      return Promise.resolve();
    },
    soloist: request => {
      soloistRequests.push(request);
      return Promise.resolve(request.person === 'no-key-person' ? 'no-key' : 'playing');
    },
    stopSoloist: () => {
      soloistStops.push(true);
      return Promise.resolve();
    },
    forgetSoloist: person => {
      soloistForgets.push(person);
      return Promise.resolve();
    },
    claude: {
      turn: turn => {
        claudeTurns.push(turn);
        if (turn.said === 'too soon') return Promise.reject(new GuideError('unregistered', 'not yet'));
        if (turn.said === 'offline') return Promise.reject(new GuideError('failed', 'unreachable'));
        return Promise.resolve({ say: 'Scan the code.', chips: ['Done'], tools: [] });
      }
    },
    popup: {
      open: url => {
        popups.push(url);
        return Promise.resolve();
      },
      close: () => {
        popups.pop();
        return Promise.resolve();
      },
      status: () =>
        Promise.resolve(popups.length > 0 ? { url: 'https://accounts.spotify.com/login', title: 'Log in' } : null),
      soloistKey: () => Promise.resolve(popups.includes(SOLOIST_KEY_PAGE) ? 'spak_the-key' : null),
      soloistKeyInBackground: () => Promise.resolve(popups.length > 0 ? 'spak_the-key' : null),
      typeSpotifyLogin: async take => ({ box: 'code', typed: popups.length > 0 && (await take('code')) !== null }),
      pressSpotifyCodeKey: key => {
        if (popups.length > 0) codeKeys.push(key);
        return Promise.resolve(popups.length > 0);
      }
    },
    takeSpotifyLogin: (device, kind) => {
      takenLogins.push([device, kind]);
      return Promise.resolve('492057');
    },
    saveSoloistKey: (device, key) => {
      savedKeys.push([device, key]);
      return Promise.resolve(savedKeys.length > 1 ? 'saved' : 'failed');
    },
    lights: {
      configure: request => {
        lightCalls.push(request);
        return Promise.resolve(LIGHTS);
      },
      status: () => LIGHTS,
      add: listener => {
        lightListeners.add(listener);
        return () => lightListeners.delete(listener);
      },
      set: (request: SetRequest) => {
        lightCalls.push(request);
        if (request.id === 'light.bedroom') return Promise.resolve('not-allowed');
        return Promise.resolve(request.id === 'light.hall' ? 'failed' : 'done');
      },
      startSignIn: () => (lightCalls.length > 0 ? null : 'https://home.example/auth/authorize?state=s1'),
      finishSignIn: (state, code) => {
        lightCalls.push({ state, code });
        return Promise.resolve(state === 's1');
      },
      signOut: () => {
        lightCalls.push('sign-out');
        return Promise.resolve();
      }
    },
    bluetooth: {
      list: () => Promise.resolve([speaker]),
      scan: () => Promise.resolve([speaker, { ...speaker, address: '11:22:33:44:55:66', paired: false }]),
      connect: address => {
        connected.push(address);
        return Promise.resolve(address === '00:00:00:00:00:01' ? { ok: false, error: 'Nope.' } : { ok: true });
      },
      remove: address => {
        removed.push(address);
        return Promise.resolve();
      }
    },
    phonePairing: {
      start: () => {
        pairingCalls.push('start');
        return isPairingFailing ? Promise.reject(new Error(PAIRING_ERRORS.unavailable)) : Promise.resolve();
      },
      pick: address => {
        pairingCalls.push(`pick ${address}`);
        return address === '1C:3C:78:F2:61:1D' ? Promise.resolve() : Promise.reject(new Error(PAIRING_ERRORS.gone));
      },
      stop: () => {
        pairingCalls.push('stop');
        return Promise.resolve();
      },
      status: () => ({ state: 'scanning', secondsLeft: 90, nearby: [] }),
      forget: address => {
        pairingCalls.push(`forget ${address}`);
        return Promise.resolve();
      }
    },
    presence: {
      status: () =>
        Promise.resolve({
          isChecking: true,
          phones: [{ address: '4F:00:00:00:00:03', name: 'Nikolai’s iPhone', isHere: true, lastSeen: 5 }]
        }),
      watch: () => {
        presenceCalls.push('watch');
      },
      unwatch: () => {
        presenceCalls.push('unwatch');
      }
    },
    bluetoothMonitor: {
      snapshot: () => Promise.resolve(MONITOR),
      setVerbose: on => {
        verboseCalls.push(on);
      }
    },
    ...overrides
  };
  return {
    deps,
    verboseCalls,
    pairingCalls,
    presenceCalls,
    hotspotCalls,
    connected,
    removed,
    performed,
    brightnesses,
    zones,
    finishes,
    finishedDevices,
    soloistRequests,
    claudeTurns,
    popups,
    codeKeys,
    takenLogins,
    savedKeys,
    claudeSetups,
    testSetupCalls,
    soloistStops,
    soloistForgets,
    lightCalls,
    lightListeners,
    routed,
    volumes,
    played,
    logged,
    cspLogged,
    taken,
    kept,
    joined,
    forgotten,
    listeners,
    cameraViewers,
    beats: () => beats
  };
}

async function start(deps: Deps, origin = ORIGIN): Promise<string> {
  const handler = handleRequest(origin, deps);
  const server = createServer((request, response) => void handler(request, response));
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const NOW = { playing: true, positionMs: 1000, track: null, next: [], volume: 20, canSeek: true };

/** A fake Sonos: Kitchen when the speakers answer, else no answer at all. */
const fail = () => Promise.reject(new SonosError('Sonos: no speakers answered.'));
const resolved = () => Promise.resolve();

const getStreaming = async (base: string) =>
  (await fetch(`${base}/sonos/stream`, { headers: { Origin: ORIGIN } })).json() as Promise<unknown>;
// eslint-disable-next-line sonarjs/no-clear-text-protocols -- the speakers fetch the stream over plain http on the home network
const STREAM_URL = 'http://192.0.2.7:6330/tablet.flac';

function sonosFake(isAnswering: boolean): SonosOperations {
  if (!isAnswering) {
    return {
      groups: fail,
      play: resolved,
      stream: resolved,
      streaming: fail,
      upNext: fail,
      now: fail,
      control: resolved,
      volume: resolved,
      joinGroup: resolved,
      leaveGroup: resolved,
      move: resolved,
      art: fail
    };
  }
  return {
    groups: () => Promise.resolve([{ id: 'RINCON_K:1', rooms: [{ id: 'RINCON_K', name: 'Kitchen' }] }]),
    play: resolved,
    stream: resolved,
    streaming: url => Promise.resolve(url === STREAM_URL ? ['Kitchen', 'Bathroom'] : []),
    upNext: () => Promise.resolve([]),
    now: () => Promise.resolve(NOW),
    control: resolved,
    volume: resolved,
    joinGroup: resolved,
    leaveGroup: resolved,
    move: resolved,
    art: room => Promise.resolve(room === 'Kitchen' ? { type: 'image/jpeg', body: Buffer.from('jpeg') } : null)
  };
}

const post = (base: string, path: string, init: { origin?: string; body?: unknown } = {}) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { Origin: init.origin ?? ORIGIN, 'Content-Type': 'application/json' },
    ...(init.body !== undefined && { body: JSON.stringify(init.body) })
  });

describe('speakerNames', () => {
  it('lists the AirPlay sinks only, sorted', () => {
    const graph = parseDump(dump());
    expect(speakerNames(graph)).toEqual(['Kitchen', 'Lounge']);
  });

  it('gives the volume of each speaker that reports one, in percent', () => {
    const graph = parseDump(dump());
    expect(speakerVolumes(graph)).toEqual({ Kitchen: 40 });
  });
});

describe('GET /speakers', () => {
  it('answers the app with the speakers', async () => {
    const base = await start(fakes().deps);
    const response = await fetch(`${base}/speakers`);
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    await expect(response.json()).resolves.toEqual({
      speakers: ['Kitchen', 'Lounge'],
      volumes: { Kitchen: 40 },
      outputs: [
        { id: 'raop_sink.Kitchen.local.7000', name: 'Kitchen', kind: 'airplay', volume: 40, linked: false },
        { id: 'raop_sink.Lounge.local.7000', name: 'Lounge', kind: 'airplay', volume: null, linked: false }
      ]
    });
  });

  it('says when PipeWire cannot be read', async () => {
    const base = await start(fakes({ graph: () => Promise.reject(new Error('no PipeWire')) }).deps);
    expect((await fetch(`${base}/speakers`)).status).toBe(503);
  });
});

describe('the lights', () => {
  const config = { server: 'https://api.countdown.run/api', secret: 'device-secret' };

  it('reads the config from the server asked for, and answers where the lights stand', async () => {
    const { deps, lightCalls } = fakes();
    const base = await start(deps);
    const response = await post(base, '/lights/config', { body: config });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(LIGHTS);
    expect(lightCalls).toEqual([{ server: 'https://api.countdown.run', secret: 'device-secret' }]);
    const status = await fetch(`${base}/lights`, { headers: { Origin: ORIGIN } });
    expect(await status.json()).toEqual(LIGHTS);
  });

  it('switches a light, and says why it could not', async () => {
    const { deps, lightCalls } = fakes();
    const base = await start(deps);
    const kitchen = { id: 'light.kitchen', on: true, brightness: 60 };
    expect((await post(base, '/lights/set', { body: kitchen })).status).toBe(204);
    expect((await post(base, '/lights/set', { body: { id: 'light.bedroom', on: false } })).status).toBe(403);
    expect((await post(base, '/lights/set', { body: { id: 'light.hall', on: false } })).status).toBe(502);
    expect(lightCalls[0]).toEqual({ ...kitchen, colour: null });
    expect((await post(base, '/lights/sign-out')).status).toBe(204);
    expect(lightCalls.at(-1)).toBe('sign-out');
  });

  it('refuses a bad body, and another origin', async () => {
    const { deps, lightCalls } = fakes();
    const base = await start(deps);
    expect((await post(base, '/lights/set', { body: { id: 'lock.front_door', on: false } })).status).toBe(400);
    expect((await post(base, '/lights/set', { body: { id: 'switch.kettle', on: true, brightness: 50 } })).status).toBe(
      400
    );
    expect((await post(base, '/lights/config', { body: { ...config, secret: '' } })).status).toBe(400);
    const elsewhere = { origin: 'https://evil.example' };
    expect((await post(base, '/lights/config', { ...elsewhere, body: config })).status).toBe(403);
    expect((await post(base, '/lights/set', { ...elsewhere, body: { id: 'light.kitchen', on: false } })).status).toBe(
      403
    );
    expect((await fetch(`${base}/lights`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(`${base}/lights/events`)).status).toBe(403);
    expect(lightCalls).toEqual([]);
  });

  it('starts a sign-in for the app, and takes what the login comes back with from any page', async () => {
    const { deps, lightCalls } = fakes();
    const base = await start(deps);
    expect((await post(base, '/lights/sign-in', { origin: 'https://evil.example' })).status).toBe(403);
    const started = await post(base, '/lights/sign-in');
    expect(await started.json()).toEqual({ url: 'https://home.example/auth/authorize?state=s1' });
    // The browser comes back from Home Assistant's page: a navigation, with no Origin.
    const back = await fetch(`${base}/lights/callback?code=c1&state=s1`, { redirect: 'manual' });
    expect(back.status).toBe(303);
    // A plain address: ?kiosk=1 without the Pi's version would make the app forget it (web/src/utils/kiosk.ts).
    expect(back.headers.get('location')).toBe(`${ORIGIN}/`);
    expect(lightCalls).toEqual([{ state: 's1', code: 'c1' }]);
    // Without a code there is nothing to take, and the browser still goes back to the app.
    const cancelled = await fetch(`${base}/lights/callback?state=s1`, { redirect: 'manual' });
    expect(cancelled.status).toBe(303);
    expect(lightCalls).toHaveLength(1);
    // The fake has no lights once something was asked of it.
    expect((await post(base, '/lights/sign-in')).status).toBe(409);
  });

  it('streams where the lights stand to the app, now and after every change', async () => {
    const { deps, lightListeners } = fakes();
    const base = await start(deps);
    const controller = new AbortController();
    const stream = await fetch(`${base}/lights/events`, { headers: { Origin: ORIGIN }, signal: controller.signal });
    expect(stream.headers.get('content-type')).toBe('text/event-stream');
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const readEvent = async (text = ''): Promise<string> => {
      if (text.includes('\n\n')) return text;
      const { value } = await reader.read();
      return readEvent(text + decoder.decode(value, { stream: true }));
    };
    expect(await readEvent()).toBe(`data: ${JSON.stringify(LIGHTS)}\n\n`);
    const off: LightsStatus = { state: 'signed-out', lights: [] };
    for (const listener of lightListeners) listener(off);
    expect(await readEvent()).toBe(`data: ${JSON.stringify(off)}\n\n`);
    controller.abort();
    await vi.waitFor(() => {
      expect(lightListeners.size).toBe(0);
    });
  });
});

describe('POST /soloist/person', () => {
  const body = { person: 'nikolai', server: 'https://api.countdown.run/api', secret: 'device-secret' };

  it('runs Soloist for the person, with the server origin', async () => {
    const { deps, soloistRequests } = fakes();
    const base = await start(deps);
    const response = await post(base, '/soloist/person', { body });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: 'playing' });
    expect(soloistRequests).toEqual([
      { person: 'nikolai', server: 'https://api.countdown.run', secret: 'device-secret' }
    ]);
  });

  it('answers why Soloist is not playing', async () => {
    const base = await start(fakes().deps);
    const response = await post(base, '/soloist/person', { body: { ...body, person: 'no-key-person' } });
    expect(await response.json()).toEqual({ state: 'no-key' });
  });

  it('refuses a bad body, and another origin', async () => {
    const { deps, soloistRequests } = fakes();
    const base = await start(deps);
    expect((await post(base, '/soloist/person', { body: { ...body, person: '../x' } })).status).toBe(400);
    // eslint-disable-next-line sonarjs/no-clear-text-protocols, unicorn/prefer-https -- plain http is what it refuses
    const plain = await post(base, '/soloist/person', { body: { ...body, server: 'http://api.countdown.run' } });
    expect(plain.status).toBe(400);
    const elsewhere = await post(base, '/soloist/person', { origin: 'https://evil.example', body });
    expect(elsewhere.status).toBe(403);
    expect(soloistRequests).toEqual([]);
  });

  it('stops Soloist', async () => {
    const { deps, soloistStops } = fakes();
    const base = await start(deps);
    expect((await post(base, '/soloist/stop')).status).toBe(204);
    expect(soloistStops).toEqual([true]);
  });

  it("forgets a person's Spotify session, and refuses what is no Spotify ID, and another origin", async () => {
    const { deps, soloistForgets } = fakes();
    const base = await start(deps);
    expect((await post(base, '/soloist/forget', { body: { person: 'nikolai' } })).status).toBe(204);
    const bad = [{ person: '../x' }, { person: '' }, {}, null];
    const refused = await Promise.all(bad.map(wrong => post(base, '/soloist/forget', { body: wrong })));
    expect(refused.map(response => response.status)).toEqual([400, 400, 400, 400]);
    const elsewhere = await post(base, '/soloist/forget', { origin: 'https://evil.example', body: { person: 'ola' } });
    expect(elsewhere.status).toBe(403);
    expect(soloistForgets).toEqual(['nikolai']);
  });
});

describe('POST /claude/turn', () => {
  const device = { server: 'https://api.countdown.run', secret: 'ab'.repeat(32) };

  it('passes on what the app tells her, and answers what she says and wants done', async () => {
    const { deps, claudeTurns } = fakes();
    const base = await start(deps);
    const results = [{ id: 'call_1', text: 'It is open.', isRefused: false }];
    const news = {
      said: ' Hi ',
      saidTo: 'Well?',
      events: ['key_saved'],
      check: 'location',
      results,
      state: 'done: account'
    };
    const response = await post(base, '/claude/turn', { body: { ...device, start: true, ...news } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ say: 'Scan the code.', chips: ['Done'], tools: [] });
    expect((await post(base, '/claude/turn', { body: { ...device, state: 'x'.repeat(10_000) } })).status).toBe(200);
    expect(claudeTurns).toEqual([
      { device, start: true, ...news, said: 'Hi' },
      {
        device,
        start: false,
        said: null,
        saidTo: null,
        events: [],
        check: null,
        results: [],
        state: 'x'.repeat(10_000)
      }
    ]);
  });

  it('says when countdown-server does not know the kiosk yet and when Claude could not be reached', async () => {
    silence('warn');
    const base = await start(fakes().deps);
    const turn = { ...device, state: '' };
    expect((await post(base, '/claude/turn', { body: { ...turn, said: 'too soon' } })).status).toBe(409);
    expect((await post(base, '/claude/turn', { body: { ...turn, said: 'offline' } })).status).toBe(502);
  });

  it('refuses a bad body, a server the secret must not go to, and another origin', async () => {
    const { deps, claudeTurns } = fakes();
    const base = await start(deps);
    const turn = { ...device, state: '' };
    const bad = [
      { said: 5 },
      { state: undefined },
      { events: 'key_saved' },
      { events: [5] },
      { results: [{ id: 'call_1' }] },
      { results: [null] },
      { start: 'yes' },
      { server: 'https://evil.example' },
      { secret: 'short' }
    ];
    const answers = await Promise.all(bad.map(change => post(base, '/claude/turn', { body: { ...turn, ...change } })));
    expect(new Set(answers.map(answer => answer.status))).toEqual(new Set([400]));
    const elsewhere = await post(base, '/claude/turn', { origin: 'https://evil.example', body: turn });
    expect(elsewhere.status).toBe(403);
    expect(claudeTurns).toEqual([]);
  });
});

describe('POST /setup/claude', () => {
  it('keeps whether Claude guides the setup, and nothing else', async () => {
    const { deps, claudeSetups } = fakes();
    const base = await start(deps);
    expect((await post(base, '/setup/claude', { body: { on: true } })).status).toBe(204);
    expect((await post(base, '/setup/claude', { body: { on: false } })).status).toBe(204);
    expect((await post(base, '/setup/claude', { body: { on: 'yes' } })).status).toBe(400);
    expect(claudeSetups).toEqual([true, false]);
  });
});

describe('/test-setup', () => {
  const secret = 'a'.repeat(64);
  const devices = { 'https://api.countdown.build': { deviceId: 'd', secret, config: null } };
  const people = '{"people":[{"refreshToken":"r"}]}';

  it('keeps, restores and forgets the setup for the copy of the app it serves', async () => {
    const { deps, testSetupCalls } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const send = async (pathname: string, body: unknown = {}) =>
      (await post(base, pathname, { origin: LOCAL_ORIGIN, body })).status;
    expect(await send('/test-setup/restore')).toBe(404);
    expect(await send('/test-setup', { on: true })).toBe(204);
    expect(await send('/test-setup', { on: 'yes' })).toBe(400);
    expect(await send('/test-setup/save', { people, devices, wifi: 'not the app’s to say' })).toBe(204);
    expect(await send('/test-setup/restore')).toBe(204);
    expect(await send('/test-setup/done')).toBe(204);
    expect(await send('/test-setup/other')).toBe(404);
    expect(testSetupCalls).toEqual(['restore', true, { people, devices }, 'restore', 'done']);
    const state = await fetch(`${base}/test-setup`, { headers: { Origin: LOCAL_ORIGIN } });
    expect(await state.json()).toMatchObject({ on: true, people: 'the people' });
  });

  it('tells a hosted copy, or another site, nothing', async () => {
    const { deps, testSetupCalls } = fakes();
    const hosted = await start(deps);
    expect((await fetch(`${hosted}/test-setup`, { headers: { Origin: ORIGIN } })).status).toBe(403);
    expect((await post(hosted, '/test-setup/restore', { body: {} })).status).toBe(403);
    const local = await start(deps, LOCAL_ORIGIN);
    expect((await fetch(`${local}/test-setup`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(`${local}/test-setup`)).status).toBe(403);
    expect(testSetupCalls).toEqual([]);
  });
});

/** What GET /popup answers. */
async function popupStatus(base: string): Promise<unknown> {
  const response = await fetch(`${base}/popup`, { headers: { Origin: ORIGIN } });
  return response.json();
}

describe('/popup', () => {
  const url = `https://app.countdown.build/spotify/sign-in?id=${'a1'.repeat(16)}`;

  it('opens a Spotify sign-in, says where it stands, and closes it', async () => {
    const { deps, popups } = fakes();
    const base = await start(deps);
    expect(await popupStatus(base)).toBeNull();
    expect((await post(base, '/popup/open', { body: { url } })).status).toBe(204);
    expect(popups).toEqual([url]);
    expect(await popupStatus(base)).toEqual({ url: 'https://accounts.spotify.com/login', title: 'Log in' });
    expect((await post(base, '/popup/close')).status).toBe(204);
    expect(popups).toEqual([]);
  });

  it('saves the Soloist key its page shows, never answers it, and closes once it is saved', async () => {
    const { deps, popups, savedKeys } = fakes();
    const base = await start(deps);
    const device = { server: 'https://api.countdown.run', secret: 'ab'.repeat(32) };
    const take = async (): Promise<unknown> => (await post(base, '/popup/soloist-key', { body: device })).json();
    expect(await take()).toEqual({ key: 'none' });
    await post(base, '/popup/open', { body: { url: SOLOIST_KEY_PAGE } });
    expect(await take()).toEqual({ key: 'failed' });
    expect(popups).toEqual([SOLOIST_KEY_PAGE]);
    expect(await take()).toEqual({ key: 'saved' });
    expect(popups).toEqual([]);
    expect(savedKeys).toEqual([
      [device, 'spak_the-key'],
      [device, 'spak_the-key']
    ]);
    const elsewhere = { ...device, server: 'https://evil.example' };
    expect((await post(base, '/popup/soloist-key', { body: elsewhere })).status).toBe(400);
  });

  it('saves the key read in the background, and closes once it is saved', async () => {
    const { deps, popups, savedKeys } = fakes();
    const base = await start(deps);
    const device = { server: 'https://api.countdown.run', secret: 'ab'.repeat(32) };
    const take = async (): Promise<unknown> =>
      (await post(base, '/popup/soloist-key/background', { body: device })).json();
    expect(await take()).toEqual({ key: 'none' });
    await post(base, '/popup/open', { body: { url: SOLOIST_KEY_PAGE } });
    expect(await take()).toEqual({ key: 'failed' });
    expect(await take()).toEqual({ key: 'saved' });
    expect(popups).toEqual([]);
    expect(savedKeys).toEqual([
      [device, 'spak_the-key'],
      [device, 'spak_the-key']
    ]);
    expect((await post(base, '/popup/soloist-key/background', { body: { secret: 'x' } })).status).toBe(400);
  });

  it('types what the phone left for Spotify’s login page as the kiosk, and never answers what it was', async () => {
    const { deps, takenLogins } = fakes();
    const base = await start(deps);
    const device = { server: 'https://api.countdown.run', secret: 'ab'.repeat(32) };
    const type = () => post(base, '/popup/spotify-login', { body: device });
    expect(await (await type()).json()).toEqual({ box: 'code', typed: false });
    expect(takenLogins).toEqual([]);
    await post(base, '/popup/open', { body: { url } });
    const answer = await (await type()).text();
    expect(JSON.parse(answer)).toEqual({ box: 'code', typed: true });
    expect(answer).not.toContain('492057');
    expect(takenLogins).toEqual([[device, 'code']]);
    const elsewhere = { ...device, server: 'https://evil.example' };
    expect((await post(base, '/popup/spotify-login', { body: elsewhere })).status).toBe(400);
  });

  it('presses the number keys, and no other, in the box for the code', async () => {
    const { deps, codeKeys } = fakes();
    const base = await start(deps);
    const press = async (key: unknown) => (await post(base, '/popup/spotify-login/key', { body: { key } })).status;
    expect(await press('4')).toBe(409);
    await post(base, '/popup/open', { body: { url } });
    expect([await press('4'), await press('Backspace'), await press('Enter')]).toEqual([204, 204, 204]);
    expect([await press('a'), await press('42'), await press(4), await press(undefined)]).toEqual([400, 400, 400, 400]);
    expect(codeKeys).toEqual(['4', 'Backspace', 'Enter']);
  });

  it('opens nothing else, and answers no other page', async () => {
    const { deps, popups } = fakes();
    const base = await start(deps);
    expect((await post(base, '/popup/open', { body: { url: 'https://evil.example/' } })).status).toBe(400);
    expect((await post(base, '/popup/open', { origin: 'https://evil.example', body: { url } })).status).toBe(403);
    expect((await fetch(`${base}/popup`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect(popups).toEqual([]);
  });
});

describe('POST /display/brightness', () => {
  it("sets the screen's backlight", async () => {
    const { deps, brightnesses } = fakes();
    const base = await start(deps);
    expect((await post(base, '/display/brightness', { body: { percent: 40 } })).status).toBe(204);
    expect(brightnesses).toEqual([40]);
  });

  it('fades to it when asked', async () => {
    const { deps, brightnesses } = fakes();
    const base = await start(deps);
    expect((await post(base, '/display/brightness', { body: { percent: 24, fade: true } })).status).toBe(204);
    expect(brightnesses).toEqual([{ percent: 24, fade: true }]);
  });

  it('refuses a body that is not a percentage, and another origin', async () => {
    const { deps, brightnesses } = fakes();
    const base = await start(deps);
    expect((await post(base, '/display/brightness', { body: { percent: 0 } })).status).toBe(400);
    expect((await post(base, '/display/brightness', { body: {} })).status).toBe(400);
    const elsewhere = await post(base, '/display/brightness', {
      origin: 'https://evil.example',
      body: { percent: 40 }
    });
    expect(elsewhere.status).toBe(403);
    expect(brightnesses).toEqual([]);
  });

  it('says when the screen has no backlight', async () => {
    const base = await start(fakes({ setBrightness: () => Promise.resolve(0) }).deps);
    expect((await post(base, '/display/brightness', { body: { percent: 40 } })).status).toBe(404);
  });
});

describe('POST /clock/timezone', () => {
  it("sets the Pi's time zone to the one asked for", async () => {
    const { deps, zones } = fakes();
    const base = await start(deps);
    expect((await post(base, '/clock/timezone', { body: { timezone: 'America/New_York' } })).status).toBe(204);
    expect(zones).toEqual(['America/New_York']);
  });

  it("refuses a body that names no zone, one tzdata doesn't have, and another origin", async () => {
    const { deps, zones } = fakes();
    const base = await start(deps);
    expect((await post(base, '/clock/timezone', { body: { timezone: '../../etc/passwd' } })).status).toBe(400);
    expect((await post(base, '/clock/timezone', { body: {} })).status).toBe(400);
    expect((await post(base, '/clock/timezone', { body: { timezone: 'Mars/Olympus_Mons' } })).status).toBe(422);
    const elsewhere = await post(base, '/clock/timezone', {
      origin: 'https://evil.example',
      body: { timezone: 'America/New_York' }
    });
    expect(elsewhere.status).toBe(403);
    expect(zones).toEqual(['Mars/Olympus_Mons']);
  });
});

describe('POST /setup/finish', () => {
  it('finishes the setup with the time zone asked for, or none', async () => {
    const { deps, finishes } = fakes();
    const base = await start(deps);
    expect((await post(base, '/setup/finish', { body: { timezone: 'America/New_York' } })).status).toBe(204);
    expect((await post(base, '/setup/finish', { body: {} })).status).toBe(204);
    expect(finishes).toEqual(['America/New_York', null]);
  });

  it('keeps the device that finished, which GET /setup then names', async () => {
    const { deps, finishedDevices } = fakes();
    const base = await start(deps);
    await expect((await fetch(`${base}/setup`)).json()).resolves.toEqual({ deviceId: null });
    expect((await post(base, '/setup/finish', { body: { deviceId: 'device-1' } })).status).toBe(204);
    expect(finishedDevices).toEqual(['device-1']);
    await expect((await fetch(`${base}/setup`)).json()).resolves.toEqual({ deviceId: 'device-1' });
    expect((await post(base, '/setup/finish', { body: { deviceId: '../x' } })).status).toBe(400);
  });

  it("refuses a zone that is no zone's name, one tzdata doesn't have, and another origin", async () => {
    const { deps, finishes } = fakes();
    const base = await start(deps);
    expect((await post(base, '/setup/finish', { body: { timezone: '../../etc/passwd' } })).status).toBe(400);
    expect((await post(base, '/setup/finish', { body: { timezone: 'Mars/Olympus_Mons' } })).status).toBe(422);
    const elsewhere = await post(base, '/setup/finish', {
      origin: 'https://evil.example',
      body: { timezone: 'America/New_York' }
    });
    expect(elsewhere.status).toBe(403);
    expect(finishes).toEqual(['Mars/Olympus_Mons']);
  });
});

describe('GET /screen', () => {
  it('answers the app with the screen', async () => {
    const base = await start(fakes().deps);
    const response = await fetch(`${base}/screen`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ width: 1280, height: 800, brightness_control: false });
  });

  it('says which Pi it is to the app alone', async () => {
    const base = await start(fakes({ serial: () => Promise.resolve('10000000a1b2c3d4') }).deps);
    const toApp = await fetch(`${base}/screen`, { headers: { Origin: ORIGIN } });
    await expect(toApp.json()).resolves.toMatchObject({ width: 1280, serial: '10000000a1b2c3d4' });
    const toAnyone = await fetch(`${base}/screen`);
    await expect(toAnyone.json()).resolves.not.toHaveProperty('serial');
  });

  it('says when there is no screen', async () => {
    const base = await start(fakes({ screen: () => Promise.resolve(null) }).deps);
    expect((await fetch(`${base}/screen`)).status).toBe(503);
  });
});

describe('POST', () => {
  it('runs the named kiosk action', async () => {
    const { deps, performed } = fakes();
    const base = await start(deps);
    const paths = ['/power/restart', '/power/reboot', '/power/reset', '/display/wake'];
    const statuses = await Promise.all(paths.map(async path => (await post(base, path)).status));
    expect(statuses).toEqual([204, 204, 204, 204]);
    expect(new Set(performed)).toEqual(new Set(['restart', 'reboot', 'reset', 'wake']));
  });

  it('routes the sound to the outputs or speakers in the body, or to none', async () => {
    const { deps, routed } = fakes();
    const base = await start(deps);
    const id = 'raop_sink.Kitchen.local.7000';
    expect((await post(base, '/audio/route', { body: { outputs: [id] } })).status).toBe(204);
    expect((await post(base, '/audio/route', { body: { speakers: ['Kitchen', 'Kitchen'] } })).status).toBe(204);
    expect((await post(base, '/audio/route', { body: { speakers: [] } })).status).toBe(204);
    expect(routed).toEqual([[{ id }], [{ name: 'Kitchen' }], []]);
  });

  it('refuses a body that is not JSON with 400, and one that is too large with 413', async () => {
    const { deps, routed, logged } = fakes();
    const base = await start(deps);
    const raw = (path: string, body: string) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body
      });
    expect((await raw('/audio/route', '{"outputs": [')).status).toBe(400);
    expect((await raw('/log', 'not json')).status).toBe(400);
    expect((await raw('/lights/config', '')).status).toBe(400);
    const large = JSON.stringify({ outputs: ['x'.repeat(5000)] });
    expect((await raw('/audio/route', large)).status).toBe(413);
    expect(routed).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('refuses a bad speaker list', async () => {
    const { deps, routed } = fakes();
    const base = await start(deps);
    expect((await post(base, '/audio/route', { body: { speakers: 'Kitchen' } })).status).toBe(400);
    expect((await post(base, '/audio/route', { body: { speakers: [''] } })).status).toBe(400);
    expect(routed).toEqual([]);
  });

  it('sets one output’s volume, and says when it is not on the network', async () => {
    const { deps, volumes } = fakes();
    const base = await start(deps);
    const id = 'raop_sink.Kitchen.local.7000';
    expect((await post(base, '/audio/volume', { body: { output: id, volume: 50 } })).status).toBe(204);
    expect((await post(base, '/audio/volume', { body: { output: 'raop_sink.Gone', volume: 5 } })).status).toBe(404);
    expect((await post(base, '/audio/volume', { body: { speaker: 'Kitchen', volume: 55 } })).status).toBe(204);
    expect((await post(base, '/audio/volume', { body: { speaker: 'Gone', volume: 10 } })).status).toBe(404);
    expect(volumes).toEqual([
      [{ id }, 50],
      [{ id: 'raop_sink.Gone' }, 5],
      [{ name: 'Kitchen' }, 55],
      [{ name: 'Gone' }, 10]
    ]);
  });

  it('refuses a bad volume', async () => {
    const { deps, volumes } = fakes();
    const base = await start(deps);
    for (const body of [
      { speaker: 'Kitchen', volume: 101 },
      { speaker: 'Kitchen', volume: 0.5 },
      { volume: 5 },
      null
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await post(base, '/audio/volume', { body })).status).toBe(400);
    }
    expect(volumes).toEqual([]);
  });

  it('plays a Spotify song on a Sonos room, and says why when it could not', async () => {
    const { deps, played } = fakes();
    const base = await start(deps);
    const uri = 'spotify:track:1234567890123456789012';
    expect((await post(base, '/sonos/play', { body: { room: 'Kitchen', uri } })).status).toBe(204);
    const missing = await post(base, '/sonos/play', { body: { room: 'Attic', uri } });
    expect(missing.status).toBe(502);
    await expect(missing.json()).resolves.toEqual({ error: 'Sonos: speaker name not found in topology: Attic' });
    const broken = await post(base, '/sonos/play', { body: { room: 'Broken', uri } });
    await expect(broken.json()).resolves.toEqual({ error: 'Sonos did not do that.' });
    expect(played.map(request => request.room)).toEqual(['Kitchen', 'Attic', 'Broken']);
  });

  it("lists the rooms that play the tablet's stream, and starts one on it", async () => {
    const { deps, played } = fakes();
    await expect(getStreaming(await start({ ...deps, streamUrl: () => STREAM_URL }))).resolves.toEqual({
      rooms: ['Kitchen', 'Bathroom']
    });
    const offline = await start({ ...deps, streamUrl: () => null });
    await expect(getStreaming(offline)).resolves.toEqual({ rooms: [] });
    expect((await post(offline, '/sonos/stream', { body: { room: 'Kitchen' } })).status).toBe(204);
    expect(played).toEqual([{ kind: 'stream', room: 'Kitchen' }]);
  });

  it('says when the speakers do not answer, and refuses the old test calls', async () => {
    const { deps } = fakes();
    const base = await start({ ...deps, sonosCalls: sonosFake(false) });
    const failed = await fetch(`${base}/sonos/groups`, { headers: { Origin: ORIGIN } });
    expect(failed.status).toBe(502);
    await expect(failed.json()).resolves.toEqual({ error: 'Sonos: no speakers answered.' });
    expect((await fetch(`${base}/sonos/now?room=Kitchen`, { headers: { Origin: ORIGIN } })).status).toBe(502);
    expect((await post(base, '/sonos/test', { body: { room: 'Kitchen', test: 'library-queue' } })).status).toBe(404);
  });

  it('lists the Sonos groups, with how long it took, for the app only', async () => {
    const base = await start(fakes().deps);
    const get = (origin = ORIGIN) => fetch(`${base}/sonos/groups`, { headers: { Origin: origin } });
    const found = await get();
    expect(found.status).toBe(200);
    await expect(found.json()).resolves.toEqual({
      groups: [{ id: 'RINCON_K:1', rooms: [{ id: 'RINCON_K', name: 'Kitchen' }] }],
      ms: 1500
    });
    expect((await get('https://evil.example')).status).toBe(403);
  });

  it('streams Sonos changes to the app while it listens, and to the app only', async () => {
    const { deps, listeners } = fakes();
    const base = await start(deps);
    expect((await fetch(`${base}/sonos/events`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect(listeners.size).toBe(0);
    const controller = new AbortController();
    const stream = await fetch(`${base}/sonos/events`, { headers: { Origin: ORIGIN }, signal: controller.signal });
    expect(stream.headers.get('content-type')).toBe('text/event-stream');
    expect(listeners.size).toBe(1);
    for (const listener of listeners) listener('groups');
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const readEvent = async (text = ''): Promise<string> => {
      if (text.includes('data:')) return text;
      const { value } = await reader.read();
      return readEvent(text + decoder.decode(value, { stream: true }));
    };
    expect(await readEvent()).toContain('data: {"kind":"groups"}\n\n');
    controller.abort();
    await vi.waitFor(() => {
      expect(listeners.size).toBe(0);
    });
  });

  it('tells the app, and only the app, whether the screen has a camera', async () => {
    const base = await start(fakes().deps);
    const response = await fetch(`${base}/camera`, { headers: { Origin: ORIGIN } });
    await expect(response.json()).resolves.toEqual({ available: true });
    expect((await fetch(`${base}/camera`)).status).toBe(403);
    const none = { available: () => Promise.resolve(false), watch: vi.fn() };
    const without = await start(fakes({ camera: none }).deps);
    await expect((await fetch(`${without}/camera`, { headers: { Origin: ORIGIN } })).json()).resolves.toEqual({
      available: false
    });
    expect((await fetch(`${without}/camera/stream`, { headers: { Origin: ORIGIN } })).status).toBe(404);
    expect(none.watch).not.toHaveBeenCalled();
  });

  it('streams the camera to the app while it watches, and to the app only', async () => {
    const { deps, cameraViewers } = fakes();
    const base = await start(deps);
    expect((await fetch(`${base}/camera/stream`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect(cameraViewers.size).toBe(0);
    const controller = new AbortController();
    const stream = await fetch(`${base}/camera/stream`, { headers: { Origin: ORIGIN }, signal: controller.signal });
    expect(stream.headers.get('content-type')).toBe('multipart/x-mixed-replace; boundary=frame');
    expect(cameraViewers.size).toBe(1);
    for (const viewer of cameraViewers) viewer.frame(Buffer.from([0xff, 0xd8, 0x01, 0xff, 0xd9]));
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
    const { value } = await reader.read();
    expect(Buffer.from(value ?? []).toString('latin1')).toContain(
      '--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\n\r\n'
    );
    controller.abort();
    await vi.waitFor(() => {
      expect(cameraViewers.size).toBe(0);
    });
  });

  it('streams the small picture for a video message with ?mode=clip', async () => {
    const { deps } = fakes();
    const watch = vi.spyOn(deps.camera, 'watch');
    const base = await start(deps);
    const controller = new AbortController();
    const stream = await fetch(`${base}/camera/stream?mode=clip`, {
      headers: { Origin: ORIGIN },
      signal: controller.signal
    });
    expect(stream.status).toBe(200);
    expect(watch).toHaveBeenCalledWith(expect.anything(), 'clip');
    controller.abort();
  });

  it('ends the stream when the camera stops by itself', async () => {
    const { deps, cameraViewers } = fakes();
    const base = await start(deps);
    const stream = await fetch(`${base}/camera/stream`, { headers: { Origin: ORIGIN } });
    for (const viewer of cameraViewers) viewer.end();
    await expect(stream.arrayBuffer()).resolves.toHaveProperty('byteLength', 0);
  });

  it('sends nothing after the stream ended, so a late frame cannot stop the service', async () => {
    const { deps, cameraViewers } = fakes();
    const base = await start(deps);
    const stream = await fetch(`${base}/camera/stream`, { headers: { Origin: ORIGIN } });
    for (const viewer of cameraViewers) {
      viewer.end();
      // A write after the end would throw ERR_STREAM_WRITE_AFTER_END outside any request, which ends the process.
      viewer.frame(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    }
    await expect(stream.arrayBuffer()).resolves.toHaveProperty('byteLength', 0);
  });

  it('breaks the stream off when the camera fails after the answer began', async () => {
    const camera = {
      available: () => Promise.resolve(true),
      watch: () => {
        throw new Error('the camera went away');
      }
    };
    const handler = handleRequest(ORIGIN, fakes({ camera }).deps);
    const failures: unknown[] = [];
    // Like the service's own server, but keeping what escaped the handler instead of leaving it unhandled.
    const run = async (request: IncomingMessage, response: ServerResponse) => {
      try {
        await handler(request, response);
      } catch (error) {
        failures.push(error);
      }
    };
    const server = createServer((request, response) => void run(request, response));
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stream = await fetch(`${base}/camera/stream`, { headers: { Origin: ORIGIN } });
    expect(stream.status).toBe(200);
    await expect(stream.arrayBuffer()).rejects.toThrow('terminated');
    expect(failures).toEqual([]);
  });

  it('starts no camera when the app left while the camera was looked for', async () => {
    const found = Promise.withResolvers<boolean>();
    const camera = { available: () => found.promise, watch: vi.fn() };
    const handler = handleRequest(ORIGIN, fakes({ camera }).deps);
    const handled: Promise<void>[] = [];
    const server = createServer((request, response) => {
      response.once('close', () => {
        found.resolve(true);
      });
      handled.push(handler(request, response));
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const controller = new AbortController();
    const stream = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/camera/stream`, {
      headers: { Origin: ORIGIN },
      signal: controller.signal
    });
    await vi.waitFor(() => {
      expect(handled).toHaveLength(1);
    });
    controller.abort();
    await expect(stream).rejects.toThrow('aborted');
    await Promise.all(handled);
    expect(camera.watch).not.toHaveBeenCalled();
  });

  it('writes no Sonos change to an events stream that was broken off', async () => {
    const { deps, listeners } = fakes();
    const handler = handleRequest(ORIGIN, deps);
    const writes: number[] = [];
    const brokenOff = async (request: IncomingMessage, response: ServerResponse) => {
      await handler(request, response);
      let written = 0;
      vi.spyOn(response, 'write').mockImplementation(() => {
        written += 1;
        return true;
      });
      response.destroy();
      for (const listener of listeners) listener('groups');
      writes.push(written);
    };
    const server = createServer((request, response) => void brokenOff(request, response));
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stream = await fetch(`${base}/sonos/events`, { headers: { Origin: ORIGIN } });
    await expect(stream.text()).rejects.toThrow('terminated');
    await vi.waitFor(() => {
      expect(writes).toEqual([0]);
    });
  });

  it('says what a room plays, and gives its artwork', async () => {
    const base = await start(fakes().deps);
    const get = (path: string) => fetch(`${base}${path}`, { headers: { Origin: ORIGIN } });
    const now = await get('/sonos/now?room=Kitchen');
    await expect(now.json()).resolves.toEqual(NOW);
    expect((await get('/sonos/now')).status).toBe(400);
    const art = await get('/sonos/art?room=Kitchen');
    expect(art.headers.get('content-type')).toBe('image/jpeg');
    // The speaker's bytes are never taken for anything but the image they say they are, nor run as a page.
    expect(art.headers.get('x-content-type-options')).toBe('nosniff');
    expect(art.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(await art.text()).toBe('jpeg');
    expect((await get('/sonos/art?room=Attic')).status).toBe(404);
  });

  it('controls a room, its volume and its group', async () => {
    const { deps, played } = fakes();
    const base = await start(deps);
    expect(
      (await post(base, '/sonos/control', { body: { room: 'Kitchen', action: 'seek', positionMs: 5 } })).status
    ).toBe(204);
    expect((await post(base, '/sonos/volume', { body: { room: 'Kitchen', volume: 30 } })).status).toBe(204);
    expect((await post(base, '/sonos/join', { body: { room: 'Kitchen', to: 'Lounge' } })).status).toBe(204);
    expect((await post(base, '/sonos/leave', { body: { room: 'Kitchen' } })).status).toBe(204);
    expect((await post(base, '/sonos/move', { body: { room: 'Kitchen', from: 3, to: 0, name: 'Song' } })).status).toBe(
      204
    );
    expect((await post(base, '/sonos/volume', { body: { room: 'Kitchen', volume: 101 } })).status).toBe(400);
    expect(played.map(request => request.kind)).toEqual(['control', 'volume', 'join', 'leave', 'move']);
  });

  it('refuses a bad Sonos request, and one from another web page', async () => {
    const { deps, played } = fakes();
    const base = await start(deps);
    const uri = 'spotify:track:1234567890123456789012';
    expect((await post(base, '/sonos/play', { body: { room: 'Kitchen', uri: 'https://evil.example' } })).status).toBe(
      400
    );
    expect((await post(base, '/sonos/play', { body: { room: '--ip=10.0.0.1', uri } })).status).toBe(400);
    expect(
      (await post(base, '/sonos/play', { origin: 'https://evil.example', body: { room: 'Kitchen', uri } })).status
    ).toBe(403);
    expect(played).toEqual([]);
  });

  it('does nothing for another web page', async () => {
    const { deps, performed } = fakes();
    const base = await start(deps);
    expect((await post(base, '/power/reboot', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await fetch(`${base}/power/reboot`, { method: 'POST' })).status).toBe(403);
    expect(performed).toEqual([]);
  });

  it('knows no other path, and says when an action failed', async () => {
    const perform = vi.fn().mockRejectedValue(new Error('polkit said no'));
    const base = await start(fakes({ perform }).deps);
    expect((await post(base, '/power/halt')).status).toBe(404);
    // The update is a WebSocket now: a plain POST to its path starts nothing.
    expect((await post(base, '/power/update')).status).toBe(404);
    // The old Wi-Fi setup page and its requests are gone.
    expect((await post(base, '/wifi')).status).toBe(404);
    expect((await post(base, '/wifi/done')).status).toBe(404);
    expect((await fetch(`${base}/wifi-setup`)).status).toBe(404);
    expect((await post(base, '/power/reboot')).status).toBe(503);
  });
});

describe('POST /heartbeat and /log', () => {
  it('passes heartbeats and app errors on, from the app only', async () => {
    const { deps, logged, beats } = fakes();
    const base = await start(deps);
    expect((await post(base, '/heartbeat')).status).toBe(204);
    expect((await post(base, '/heartbeat', { origin: 'https://evil.example' })).status).toBe(403);
    // This service's own origin is not the app's here, so it is any other page.
    expect((await post(base, '/heartbeat', { origin: LOCAL_ORIGIN })).status).toBe(403);
    expect(beats()).toBe(1);
    const body = { level: 'error', source: 'page', message: 'TypeError: x is undefined' };
    expect((await post(base, '/log', { body })).status).toBe(204);
    expect((await post(base, '/log', { body: { level: 'debug', message: 'x' } })).status).toBe(400);
    expect(logged).toEqual([body]);
  });

  it('takes heartbeats from the app when this service serves it', async () => {
    const { deps, beats } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    expect((await post(base, '/heartbeat', { origin: LOCAL_ORIGIN })).status).toBe(204);
    expect((await post(base, '/heartbeat')).status).toBe(403);
    expect(beats()).toBe(1);
  });
});

/** POSTs a CSP report as Chromium does. */
const report = (base: string, type: string, body: unknown, origin?: string) =>
  fetch(`${base}/csp-report`, {
    method: 'POST',
    headers: { 'Content-Type': type, ...(origin !== undefined && { Origin: origin }) },
    body: JSON.stringify(body)
  });

describe('POST /csp-report', () => {
  it("writes one journal line per violation, from report-uri's and the Reporting API's reports", async () => {
    const { deps, cspLogged } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const legacy = {
      'csp-report': {
        'document-uri': 'http://127.0.0.1:7341/',
        'effective-directive': 'img-src',
        'blocked-uri': 'https://images.example/a/b.jpg?token=secret',
        'source-file': 'http://127.0.0.1:7341/assets/index-1a2b3c.js?v=1',
        'line-number': 12,
        disposition: 'report'
      }
    };
    expect((await report(base, 'application/csp-report', legacy, LOCAL_ORIGIN)).status).toBe(204);
    const batch = [
      {
        type: 'csp-violation',
        url: 'http://127.0.0.1:7341/',
        body: { effectiveDirective: 'style-src-elem', blockedURL: 'inline', disposition: 'enforce', lineNumber: 0 }
      },
      { type: 'deprecation', body: { id: 'x' } },
      {
        type: 'csp-violation',
        body: { effectiveDirective: 'img-src', blockedURL: 'data:image/png;base64,AAAA', disposition: 'report' }
      }
    ];
    // The Reporting API's uploads may come with no Origin, or "null".
    expect((await report(base, 'application/reports+json', batch)).status).toBe(204);
    expect((await report(base, 'application/reports+json', batch.slice(0, 1), 'null')).status).toBe(204);
    expect(cspLogged).toEqual([
      'report: img-src would block https://images.example at http://127.0.0.1:7341/assets/index-1a2b3c.js:12',
      'enforce: style-src-elem blocked inline',
      'report: img-src would block data',
      'enforce: style-src-elem blocked inline'
    ]);
  });

  it("refuses another page's origin, other media types and bodies that are too large", async () => {
    const { deps, cspLogged } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const body = { 'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'https://x.example/' } };
    expect((await report(base, 'application/csp-report', body, 'https://evil.example')).status).toBe(403);
    expect((await report(base, 'text/plain', body)).status).toBe(415);
    const huge = { 'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'x'.repeat(20_000) } };
    expect((await report(base, 'application/csp-report', huge)).status).toBe(413);
    expect((await report(base, 'application/csp-report', { nothing: true })).status).toBe(204);
    expect(cspLogged).toEqual([]);
  });

  it("takes reports from the app's origin when the app is hosted", async () => {
    const { deps, cspLogged } = fakes();
    const base = await start(deps);
    const body = { 'csp-report': { 'effective-directive': 'connect-src', 'blocked-uri': 'https://x.example/y' } };
    expect((await report(base, 'application/csp-report; charset=utf-8', body, ORIGIN)).status).toBe(204);
    expect(cspLogged).toEqual(['report: connect-src would block https://x.example']);
  });
});

describe('GET /health', () => {
  it('says how long ago the app last sent a heartbeat, to kiosk-health on this machine', async () => {
    const { deps } = fakes();
    const base = await start(deps);
    await expect((await fetch(`${base}/health`)).json()).resolves.toEqual({ heartbeatAgeMs: null });
    await post(base, '/heartbeat');
    await expect((await fetch(`${base}/health`)).json()).resolves.toEqual({ heartbeatAgeMs: 12_000 });
  });
});

describe('GET /health/report and POST /health/report/ack', () => {
  const at = '2026-12-05T04:31:02.000Z';
  const cursor = 's=a6d65bbdc4b4469dacdf64422a4cfa48;i=7;b=bbbb;m=7a1200;t=64685b8e6ebc0;x=491a06c428a77cc1';

  it('answers the health report to the app only, and keeps the failure the app says was taken', async () => {
    const { deps, taken } = fakes();
    const base = await start(deps);
    const answer = await fetch(`${base}/health/report`, { headers: { Origin: ORIGIN } });
    await expect(answer.json()).resolves.toEqual(HEALTH_REPORT);
    expect((await fetch(`${base}/health/report`)).status).toBe(403);
    expect((await fetch(`${base}/health/report`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await post(base, '/health/report/ack', { body: { at } })).status).toBe(204);
    expect((await post(base, '/health/report/ack', { body: { at: 7 } })).status).toBe(400);
    expect((await post(base, '/health/report/ack', { body: { at: 'yesterday' } })).status).toBe(400);
    expect((await post(base, '/health/report/ack', { body: { at }, origin: 'https://evil.example' })).status).toBe(403);
    expect(taken).toEqual([{ at }]);
  });

  it('answers what is reported at once to the app only', async () => {
    const { deps } = fakes();
    const base = await start(deps);
    const answer = await fetch(`${base}/health/state`, { headers: { Origin: ORIGIN } });
    await expect(answer.json()).resolves.toEqual(HEALTH_STATE);
    expect((await fetch(`${base}/health/state`)).status).toBe(403);
    expect((await fetch(`${base}/health/state`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('keeps how far the errors went, with a failure or without', async () => {
    const { deps, taken } = fakes();
    const base = await start(deps);
    const ack = async (body: unknown) => (await post(base, '/health/report/ack', { body })).status;
    await expect(ack({ errors_cursor: cursor })).resolves.toBe(204);
    await expect(ack({ at, errors_cursor: cursor })).resolves.toBe(204);
    expect(taken).toEqual([{ cursor }, { at, cursor }]);
    // Nothing taken, or half of it nonsense: nothing is kept.
    const nonsense = [{}, null, { errors_cursor: 7 }, { errors_cursor: '' }, { errors_cursor: 'two\nlines' }];
    await expect(Promise.all(nonsense.map(body => ack(body)))).resolves.toEqual([400, 400, 400, 400, 400]);
    await expect(ack({ at: 'yesterday', errors_cursor: cursor })).resolves.toBe(400);
    await expect(ack({ at, errors_cursor: 'x'.repeat(501) })).resolves.toBe(400);
    expect(taken).toHaveLength(2);
  });
});

describe('POST /registry', () => {
  const identity = { deviceId: 'a1b2c3', secret: 'ab'.repeat(32) };

  it("keeps the local app's identity on the production registry, and only that", async () => {
    const { deps, kept } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const handed = { api: 'https://api.countdown.run', ...identity };
    expect((await post(base, '/registry', { origin: LOCAL_ORIGIN, body: handed })).status).toBe(204);
    const dev = { ...handed, api: 'https://api.countdown.build' };
    expect((await post(base, '/registry', { origin: LOCAL_ORIGIN, body: dev })).status).toBe(409);
    const broken = { ...handed, secret: 'short' };
    expect((await post(base, '/registry', { origin: LOCAL_ORIGIN, body: broken })).status).toBe(400);
    expect(kept).toEqual([identity]);
  });

  it('starts the join of the tailnet once the identity is kept, and only then', async () => {
    const { deps, kept, performed } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const handed = { api: 'https://api.countdown.run', ...identity };
    const dev = { ...handed, api: 'https://api.countdown.build' };
    expect((await post(base, '/registry', { origin: LOCAL_ORIGIN, body: dev })).status).toBe(409);
    const broken = { ...handed, secret: 'short' };
    expect((await post(base, '/registry', { origin: LOCAL_ORIGIN, body: broken })).status).toBe(400);
    expect((await post(base, '/registry', { origin: 'https://evil.example', body: handed })).status).toBe(403);
    expect(performed).toEqual([]);
    expect((await post(base, '/registry', { origin: LOCAL_ORIGIN, body: handed })).status).toBe(204);
    expect(kept).toEqual([identity]);
    expect(performed).toEqual(['tailscale-join']);
  });

  it('keeps the identity and answers 204 when the join could not be started', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(vi.fn());
    const perform = vi
      .fn<Deps['perform']>()
      .mockRejectedValue(new Error('Unit kiosk-tailscale-join.service not found.'));
    const { deps, kept } = fakes({ perform });
    const base = await start(deps, LOCAL_ORIGIN);
    const handed = { api: 'https://api.countdown.run', ...identity };
    expect((await post(base, '/registry', { origin: LOCAL_ORIGIN, body: handed })).status).toBe(204);
    expect(kept).toEqual([identity]);
    expect(perform).toHaveBeenCalledExactlyOnceWith('tailscale-join');
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'registry: could not start kiosk-tailscale-join.service: Unit kiosk-tailscale-join.service not found.'
    );
    warn.mockRestore();
  });

  it('refuses other pages and a hosted app', async () => {
    const { deps, kept } = fakes();
    const handed = { api: 'https://api.countdown.run', ...identity };
    const base = await start(deps, LOCAL_ORIGIN);
    expect((await post(base, '/registry', { origin: 'https://evil.example', body: handed })).status).toBe(403);
    expect((await post(base, '/registry', { body: handed })).status).toBe(403);
    const hosted = await start(deps);
    expect((await post(hosted, '/registry', { body: handed })).status).toBe(403);
    expect(kept).toEqual([]);
  });
});

describe('GET /update/status', () => {
  const status: UpdateStatus = {
    channel: 'stable',
    current: 'v1.0.0+aaa',
    installed: 'v1.0.1+bbb',
    failed: null,
    busy: false,
    offeredAt: 1000
  };

  it('answers what the Pi runs and has installed, to the app only', async () => {
    const base = await start(fakes({ updates: { status: () => Promise.resolve(status) } }).deps);
    const response = await fetch(`${base}/update/status`, { headers: { Origin: ORIGIN } });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(status);
    expect((await fetch(`${base}/update/status`)).status).toBe(403);
    expect((await fetch(`${base}/update/status`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('answers the copy of the app this service serves, whose GETs carry no Origin', async () => {
    const base = await start(fakes({ updates: { status: () => Promise.resolve(status) } }).deps, LOCAL_ORIGIN);
    const response = await fetch(`${base}/update/status`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    expect(response.status).toBe(200);
  });
});

describe('parseAppLog', () => {
  it('keeps one line, a short message and a plain source', () => {
    const entry = parseAppLog({
      level: 'warn',
      source: 'a b\n',
      message: `Error: x\n    at f (app.js:1)\n${'y'.repeat(30)}`
    });
    expect(entry).toEqual({ level: 'warn', source: 'ab', message: `Error: x | at f (app.js:1) | ${'y'.repeat(30)}` });
    expect(parseAppLog({ level: 'error', message: 'z'.repeat(3000) })?.message).toHaveLength(2000);
    expect(parseAppLog(null)).toBeNull();
    expect(parseAppLog({ level: 'error' })).toBeNull();
  });
});

describe('journalLog', () => {
  it('writes at most 30 lines a minute, then says how many it dropped', () => {
    const lines: string[] = [];
    let now = 0;
    const log = journalLog(
      line => {
        lines.push(line);
      },
      () => now
    );
    for (let i = 0; i < 35; i++) log({ level: 'error', source: 'page', message: `e${i}` });
    expect(lines).toHaveLength(30);
    expect(lines[0]).toBe('app error (page): e0');
    now = 60_000;
    log({ level: 'warn', source: '', message: 'later' });
    expect(lines.slice(30)).toEqual(['app: 5 more log lines were dropped', 'app warn: later']);
  });

  it('starts each line with the name it is given', () => {
    const lines: string[] = [];
    const log = journalLog(
      line => {
        lines.push(line);
      },
      () => 0,
      'csp'
    );
    log({ level: 'warn', source: '', message: 'report: img-src would block https://x.example' });
    expect(lines).toEqual(['csp warn: report: img-src would block https://x.example']);
  });

  it('writes an app error as an error and an app warning as a warning', () => {
    const levels: string[] = [];
    const log = journalLog((line, level) => {
      levels.push(`${level} ${line}`);
    });
    log({ level: 'error', source: 'page', message: 'boom' });
    log({ level: 'warn', source: '', message: 'slow' });
    expect(levels).toEqual(['error app error (page): boom', 'warn app warn: slow']);
  });
});

describe('nosniff', () => {
  it('is on every answer, whatever its status', async () => {
    const base = await start(fakes().deps);
    const answers = await Promise.all([
      fetch(`${base}/audio/route`, { method: 'OPTIONS' }),
      fetch(`${base}/health`),
      fetch(`${base}/camera`),
      fetch(`${base}/nowhere`, { method: 'PUT' }),
      post(base, '/sonos/play', { body: {} })
    ]);
    expect(answers.map(answer => answer.status)).toEqual([204, 200, 403, 404, 400]);
    for (const answer of answers) expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('repeatAfter', () => {
  it('waits for a step to settle before the next wait begins, and goes on after one fails', async () => {
    vi.useFakeTimers();
    try {
      const settles: (() => void)[] = [];
      const step = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            settles.push(
              step.mock.calls.length === 1
                ? () => {
                    reject(new Error('slow and failed'));
                  }
                : resolve
            );
          })
      );
      const stop = repeatAfter(step, 1000);
      await vi.advanceTimersByTimeAsync(999);
      expect(step).toHaveBeenCalledTimes(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(step).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(step).toHaveBeenCalledTimes(1);
      settles[0]?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(step).toHaveBeenCalledTimes(2);
      settles[1]?.();
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(step).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the preflight', () => {
  it('allows the app’s POSTs', async () => {
    const base = await start(fakes().deps);
    const preflight = await fetch(`${base}/audio/route`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
  });
});

describe('Wi-Fi', () => {
  it('lists the networks in range, for the app only', async () => {
    const base = await start(fakes().deps);
    const response = await fetch(`${base}/wifi/networks`, { headers: { Origin: ORIGIN } });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      networks: [{ ssid: 'Home', signal: 80, bars: 4, security: 'psk' }]
    });
    expect((await fetch(`${base}/wifi/networks`)).status).toBe(403);
    expect((await fetch(`${base}/wifi/networks`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('tells the app, and only the app, which network the Wi-Fi is on', async () => {
    const base = await start(fakes().deps);
    const response = await fetch(`${base}/wifi/status`, { headers: { Origin: ORIGIN } });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ssid: 'Home', address: PI_ADDRESS });
    expect((await fetch(`${base}/wifi/status`)).status).toBe(403);
    expect((await fetch(`${base}/wifi/status`, { headers: { Origin: LOCAL_ORIGIN } })).status).toBe(403);
  });

  it('tells the app, and only the app, whether the Pi is on the tailnet', async () => {
    const base = await start(fakes().deps);
    const response = await fetch(`${base}/tailscale/status`, { headers: { Origin: ORIGIN } });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ state: 'waiting' });
    expect((await fetch(`${base}/tailscale/status`)).status).toBe(403);
    const unknown = await start(fakes({ tailscale: () => Promise.resolve('unknown') }).deps);
    const unread = await fetch(`${unknown}/tailscale/status`, { headers: { Origin: ORIGIN } });
    await expect(unread.json()).resolves.toEqual({ state: 'unknown' });
  });

  it('says why a scan failed', async () => {
    const wifi = {
      scan: () => Promise.reject(new ScanError(ERRORS.disabled)),
      current: vi.fn(),
      address: vi.fn(),
      connect: vi.fn(),
      saved: vi.fn(),
      forget: vi.fn()
    };
    const base = await start(fakes({ wifi }).deps);
    const response = await fetch(`${base}/wifi/networks`, { headers: { Origin: ORIGIN } });
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: ERRORS.disabled });
  });

  it('joins a network for the app this service serves, and says when it could not', async () => {
    const { deps, joined } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const request = { ssid: 'Home', password: 'right-password', hidden: false, security: 'psk' };
    const joinedHome = await post(base, '/wifi/connect', { origin: LOCAL_ORIGIN, body: request });
    await expect(joinedHome.json()).resolves.toEqual({ ok: true });
    const failed = await post(base, '/wifi/connect', {
      origin: LOCAL_ORIGIN,
      body: { ...request, password: 'wrong-one' }
    });
    await expect(failed.json()).resolves.toEqual({ ok: false, error: 'Nope.' });
    expect(joined.map(entry => entry.password)).toEqual(['right-password', 'wrong-one']);
  });

  it('refuses other pages, a hosted app, and a bad request', async () => {
    const { deps, joined } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const request = { ssid: 'Home', password: 'right-password', hidden: false, security: 'psk' };
    expect((await post(base, '/wifi/connect', { origin: 'https://evil.example', body: request })).status).toBe(403);
    expect((await post(base, '/wifi/connect', { body: request })).status).toBe(403);
    expect((await post(base, '/wifi/connect', { origin: LOCAL_ORIGIN, body: { ssid: 'Home' } })).status).toBe(400);
    const hosted = await start(deps);
    expect((await post(hosted, '/wifi/connect', { body: request })).status).toBe(403);
    expect(joined).toEqual([]);
  });
});

describe('saved Wi-Fi networks', () => {
  it('lists them for the app only', async () => {
    const base = await start(fakes().deps);
    const response = await fetch(`${base}/wifi/saved`, { headers: { Origin: ORIGIN } });
    await expect(response.json()).resolves.toEqual({ networks: ['Home', 'Office'] });
    expect((await fetch(`${base}/wifi/saved`)).status).toBe(403);
  });

  it('forgets one for the app this service serves, and nothing for anyone else', async () => {
    const { deps, forgotten } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    const forgot = await post(base, '/wifi/forget', { origin: LOCAL_ORIGIN, body: { ssid: 'Home' } });
    await expect(forgot.json()).resolves.toEqual({ ok: true });
    expect(
      (await post(base, '/wifi/forget', { origin: 'https://evil.example', body: { ssid: 'Office' } })).status
    ).toBe(403);
    expect((await post(base, '/wifi/forget', { origin: LOCAL_ORIGIN, body: {} })).status).toBe(400);
    expect(forgotten).toEqual(['Home']);
  });
});

describe('the setup hotspot', () => {
  it('starts for the app only, and says why it could not start', async () => {
    const { deps, hotspotCalls } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    expect((await post(base, '/wifi/hotspot', { origin: 'https://evil.example' })).status).toBe(403);
    expect(hotspotCalls).toEqual([]);
    const started = await post(base, '/wifi/hotspot', { origin: LOCAL_ORIGIN });
    expect(started.status).toBe(200);
    await expect(started.json()).resolves.toEqual(HOTSPOT_INFO);

    vi.spyOn(console, 'warn').mockReturnValue();
    const failing = await start(
      fakes({}, new HotspotError('There is no Wi-Fi adapter to make a hotspot with.')).deps,
      LOCAL_ORIGIN
    );
    const refused = await post(failing, '/wifi/hotspot', { origin: LOCAL_ORIGIN });
    expect(refused.status).toBe(503);
    await expect(refused.json()).resolves.toEqual({ error: 'There is no Wi-Fi adapter to make a hotspot with.' });
    const other = await start(fakes({}, new Error('internal detail')).deps, LOCAL_ORIGIN);
    await expect((await post(other, '/wifi/hotspot', { origin: LOCAL_ORIGIN })).json()).resolves.toEqual({
      error: 'The hotspot could not be started.'
    });
  });

  it('stops for the app only, and reports where it is', async () => {
    const { deps, hotspotCalls } = fakes();
    const base = await start(deps, LOCAL_ORIGIN);
    expect((await post(base, '/wifi/hotspot/stop', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(base, '/wifi/hotspot/stop', { origin: LOCAL_ORIGIN })).status).toBe(204);
    expect(hotspotCalls).toEqual(['stop']);
    await expect((await fetch(`${base}/wifi/hotspot`)).json()).resolves.toEqual({ state: 'running' });
  });

  it('gives a request that came over the hotspot the hotspot’s page and nothing of the kiosk’s own', async () => {
    const { deps, hotspotCalls, performed, beats } = fakes();
    const handle = handleRequest(ORIGIN, deps);
    for (const [method, url] of [
      ['POST', '/heartbeat'],
      ['POST', '/power/reboot'],
      ['POST', '/power/restart'],
      ['POST', '/wifi/connect'],
      ['GET', '/speakers']
    ] as const) {
      // Whatever Origin it claims: a client on the hotspot can send any.

      const { request, response, sent } = exchange(method, url, { origin: ORIGIN, body: {} });
      // eslint-disable-next-line no-await-in-loop
      await handle(request, response);
      expect(sent.body).toBe('portal page');
    }
    expect(hotspotCalls).toEqual(['portal', 'portal', 'portal', 'portal', 'portal']);
    expect(performed).toEqual([]);
    expect(beats()).toBe(0);
  });

  it('still serves the kiosk’s own requests from this machine', async () => {
    const { deps, beats, hotspotCalls } = fakes();
    const { request, response } = exchange('POST', '/heartbeat', { origin: ORIGIN, localAddress: '127.0.0.1' });
    await handleRequest(ORIGIN, deps)(request, response);
    expect(beats()).toBe(1);
    expect(hotspotCalls).toEqual([]);
  });
});

const ask = (base: string, query: string, origin: string | null = ORIGIN) =>
  fetch(`${base}/lyrics?${query}`, origin ? { headers: { Origin: origin } } : {});

describe('GET /lyrics', () => {
  it('answers with the lyrics and where they came from', async () => {
    const base = await start(fakes().deps);
    const response = await ask(base, 'title=Known&artist=Someone&duration=200000');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ source: 'NetEase', lrc: '[00:01.00]Placeholder' });
  });

  it('says when there are none, when the sources are down, and when the request is wrong', async () => {
    const base = await start(fakes().deps);
    expect((await ask(base, 'title=Unknown&artist=Someone')).status).toBe(404);
    expect((await ask(base, 'title=Down&artist=Someone')).status).toBe(502);
    expect((await ask(base, 'title=Known')).status).toBe(400);
  });

  it('stops the lookup when the app hangs up', async () => {
    let asked: AbortSignal | undefined;
    const lyrics = vi.fn<Deps['lyrics']>((_query, signal) => {
      asked = signal;
      // A lookup that never ends, for the app to hang up on.
      return Promise.race([]);
    });
    const base = await start(fakes({ lyrics }).deps);
    const app = new AbortController();
    const request = fetch(`${base}/lyrics?title=Known&artist=Someone`, {
      headers: { Origin: ORIGIN },
      signal: app.signal
    });
    await vi.waitFor(() => {
      expect(asked).toBeDefined();
    });
    expect(asked?.aborted).toBe(false);
    app.abort();
    await expect(request).rejects.toThrow('This operation was aborted');
    await vi.waitFor(() => {
      expect(asked?.aborted).toBe(true);
    });
  });

  it('answers the app only', async () => {
    const lyrics = vi.fn<Deps['lyrics']>();
    const base = await start(fakes({ lyrics }).deps);
    expect((await ask(base, 'title=Known&artist=Someone', null)).status).toBe(403);
    expect((await ask(base, 'title=Known&artist=Someone', 'https://example.com')).status).toBe(403);
    expect(lyrics).not.toHaveBeenCalled();
  });
});

describe('Bluetooth speakers', () => {
  it('lists what BlueZ knows, and scans, for the app only', async () => {
    const base = await start(fakes().deps);
    const listed = await fetch(`${base}/bluetooth/devices`, { headers: { Origin: ORIGIN } });
    await expect(listed.json()).resolves.toEqual({ devices: [speaker] });
    expect((await fetch(`${base}/bluetooth/devices`)).status).toBe(403);
    const scanned = await post(base, '/bluetooth/scan');
    expect(((await scanned.json()) as { devices: unknown[] }).devices).toHaveLength(2);
    expect((await post(base, '/bluetooth/scan', { origin: 'https://example.com' })).status).toBe(403);
  });

  it('says why Bluetooth failed, in words that are safe to show', async () => {
    const base = await start(
      fakes({ bluetooth: { ...fakes().deps.bluetooth, list: unavailable, scan: otherFailure } }).deps
    );
    const listed = await fetch(`${base}/bluetooth/devices`, { headers: { Origin: ORIGIN } });
    expect(listed.status).toBe(503);
    await expect(listed.json()).resolves.toEqual({ error: 'Bluetooth is not available on this device.' });
    const scanned = await post(base, '/bluetooth/scan');
    await expect(scanned.json()).resolves.toEqual({ error: 'Bluetooth failed.' });
  });

  it('connects and forgets a speaker or phone by a checked address', async () => {
    const { deps, connected, removed, pairingCalls } = fakes();
    const base = await start(deps);
    const ok = await post(base, '/bluetooth/connect', addressBody('aa:bb:cc:dd:ee:ff'));
    await expect(ok.json()).resolves.toEqual({ ok: true });
    const refused = await post(base, '/bluetooth/connect', addressBody('00:00:00:00:00:01'));
    await expect(refused.json()).resolves.toEqual({ ok: false, error: 'Nope.' });
    expect(connected).toEqual(['AA:BB:CC:DD:EE:FF', '00:00:00:00:00:01']);
    expect((await post(base, '/bluetooth/remove', addressBody('AA:BB:CC:DD:EE:FF'))).status).toBe(204);
    expect(removed).toEqual(['AA:BB:CC:DD:EE:FF']);
    expect(pairingCalls).toEqual(['forget AA:BB:CC:DD:EE:FF']);
    const refusals = await Promise.all(
      ['/bluetooth/connect', '/bluetooth/remove'].flatMap(path =>
        ['not an address; rm -rf /', 7].map(address => post(base, path, addressBody(address)))
      )
    );
    expect(refusals.map(refusal => refusal.status)).toEqual([400, 400, 400, 400]);
    expect(connected).toHaveLength(2);
    expect(removed).toHaveLength(1);
  });

  it('answers a connect that throws with the message, not an error status', async () => {
    const base = await start(fakes({ bluetooth: { ...fakes().deps.bluetooth, connect: busy } }).deps);
    const first = await post(base, '/bluetooth/connect', addressBody('AA:BB:CC:DD:EE:FF'));
    await expect(first.json()).resolves.toEqual({
      ok: false,
      error: 'Bluetooth is busy. Wait a moment and try again.'
    });
    const other = await start(fakes({ bluetooth: { ...fakes().deps.bluetooth, connect: odd } }).deps);
    const second = await post(other, '/bluetooth/connect', addressBody('AA:BB:CC:DD:EE:FF'));
    await expect(second.json()).resolves.toEqual({ ok: false, error: 'Bluetooth failed.' });
  });
});

describe('Bluetooth monitor', () => {
  it('reports what BlueZ says, for the app only', async () => {
    const base = await start(fakes().deps);
    const answer = await fetch(`${base}/bluetooth/monitor`, { headers: { Origin: ORIGIN } });
    await expect(answer.json()).resolves.toEqual({
      ...MONITOR,
      pairing: { state: 'scanning', secondsLeft: 90, nearby: [] },
      phones: [{ address: '4F:00:00:00:00:03', name: 'Nikolai’s iPhone', isHere: true, lastSeen: 5 }],
      presenceChecking: true
    });
    expect((await fetch(`${base}/bluetooth/monitor`)).status).toBe(403);
  });

  it('says Bluetooth is not available when BlueZ is not there', async () => {
    const base = await start(fakes({ bluetoothMonitor: { snapshot: otherFailure, setVerbose: vi.fn() } }).deps);
    const answer = await fetch(`${base}/bluetooth/monitor`, { headers: { Origin: ORIGIN } });
    expect(answer.status).toBe(503);
    await expect(answer.json()).resolves.toEqual({ error: 'Bluetooth is not available on this device.' });
  });

  it('logs unpaired devices too when the app asks', async () => {
    const { deps, verboseCalls } = fakes();
    const base = await start(deps);
    expect((await post(base, '/bluetooth/monitor', { body: { verbose: true } })).status).toBe(204);
    expect((await post(base, '/bluetooth/monitor', { body: { verbose: 'yes' } })).status).toBe(400);
    expect(
      (await post(base, '/bluetooth/monitor', { body: { verbose: false }, origin: 'https://example.com' })).status
    ).toBe(403);
    expect(verboseCalls).toEqual([true]);
  });

  it('listens for the saved phones while the app watches, for the app only', async () => {
    const { deps, presenceCalls } = fakes();
    const base = await start(deps);
    expect((await post(base, '/bluetooth/presence', { body: { watch: true } })).status).toBe(204);
    expect((await post(base, '/bluetooth/presence', { body: { watch: false } })).status).toBe(204);
    expect((await post(base, '/bluetooth/presence', { body: { watch: 'yes' } })).status).toBe(400);
    expect(
      (await post(base, '/bluetooth/presence', { body: { watch: true }, origin: 'https://example.com' })).status
    ).toBe(403);
    expect(presenceCalls).toEqual(['watch', 'unwatch']);
  });
});

describe('Pair my phone', () => {
  it('starts looking for phones, pairs with the one picked and stops, for the app only', async () => {
    const { deps, pairingCalls } = fakes();
    const base = await start(deps);
    expect((await post(base, '/bluetooth/pair-phone')).status).toBe(204);
    expect((await post(base, '/bluetooth/pair-phone/pick', addressBody('1C:3C:78:F2:61:1D'))).status).toBe(204);
    expect((await post(base, '/bluetooth/pair-phone/stop')).status).toBe(204);
    expect((await post(base, '/bluetooth/pair-phone', { origin: 'https://example.com' })).status).toBe(403);
    expect(pairingCalls).toEqual(['start', 'pick 1C:3C:78:F2:61:1D', 'stop']);
  });

  it('says why a pick is refused, and turns down one that is not an address', async () => {
    const base = await start(fakes().deps);
    const gone = await post(base, '/bluetooth/pair-phone/pick', addressBody('AA:BB:CC:DD:EE:FF'));
    expect(gone.status).toBe(409);
    await expect(gone.json()).resolves.toEqual({ error: PAIRING_ERRORS.gone });
    expect((await post(base, '/bluetooth/pair-phone/pick', { body: { address: 'nope' } })).status).toBe(400);
  });

  it('says why when Bluetooth would not start pairing', async () => {
    const base = await start(fakes({}, undefined, true).deps);
    const answer = await post(base, '/bluetooth/pair-phone');
    expect(answer.status).toBe(503);
    await expect(answer.json()).resolves.toEqual({ error: PAIRING_ERRORS.unavailable });
  });
});

describe('the app installed on the Pi', () => {
  it('serves its files with the site headers, and nothing for a file it does not have', async () => {
    const base = await start(fakes().deps, LOCAL_ORIGIN);
    const page = await fetch(`${base}/?kiosk=1`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('cache-control')).toBe('no-cache');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(page.headers.get('content-security-policy-report-only')).toContain('report-to csp');
    expect(page.headers.get('reporting-endpoints')).toBe('csp="http://127.0.0.1:7341/csp-report"');
    await expect(page.text()).resolves.toBe('<p>app</p>');
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
  });

  it('answers its same-origin GETs, which carry no Origin', async () => {
    const lyrics = vi.fn<Deps['lyrics']>().mockResolvedValue(null);
    const base = await start(fakes({ lyrics }).deps, LOCAL_ORIGIN);
    const sameOrigin = { headers: { 'Sec-Fetch-Site': 'same-origin' } };
    expect((await fetch(`${base}/lyrics?title=Known&artist=Someone`, sameOrigin)).status).toBe(404);
    expect(lyrics).toHaveBeenCalledOnce();
    expect((await fetch(`${base}/wifi/status`, sameOrigin)).status).toBe(200);
    expect((await fetch(`${base}/wifi/status`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
  });
});

describe('the requests about OAuth clients', () => {
  const api = 'https://api.countdown.run';
  const client = { deviceId: 'a1b2c3', clientId: 'screen-a1b2c3', secret: 'ab'.repeat(32) };
  const tokenPath = `/oauth/token?api=${encodeURIComponent(api)}`;
  const sameOrigin = { headers: { 'Sec-Fetch-Site': 'same-origin' } };

  it("keep the local app's client, answer its token and forget it", async () => {
    const oauth = {
      save: vi.fn<Deps['oauth']['save']>().mockResolvedValue(),
      remove: vi.fn<Deps['oauth']['remove']>().mockResolvedValue(),
      token: vi.fn<Deps['oauth']['token']>().mockResolvedValue({ accessToken: 'a.b.c', expiresInMs: 60_000 })
    };
    const base = await start(fakes({ oauth }).deps, LOCAL_ORIGIN);
    expect((await post(base, '/oauth/client', { origin: LOCAL_ORIGIN, body: { api, ...client } })).status).toBe(204);
    expect(oauth.save).toHaveBeenCalledExactlyOnceWith(api, client);
    const answer = await fetch(`${base}${tokenPath}`, sameOrigin);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    await expect(answer.json()).resolves.toMatchObject({ accessToken: 'a.b.c' });
    expect((await post(base, '/oauth/reset', { origin: LOCAL_ORIGIN, body: { api } })).status).toBe(204);
    expect(oauth.remove).toHaveBeenCalledExactlyOnceWith(api);
  });

  it('are answered 404 with no client, 400 for a body that is not JSON and 413 for one too large', async () => {
    const base = await start(fakes().deps, LOCAL_ORIGIN);
    expect((await fetch(`${base}${tokenPath}`, sameOrigin)).status).toBe(404);
    const headers = { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' };
    const send = (body: string) => fetch(`${base}/oauth/client`, { method: 'POST', headers, body });
    expect((await send('{"api":')).status).toBe(400);
    const tooLarge = 'x'.repeat(5000);
    expect((await send(JSON.stringify(tooLarge))).status).toBe(413);
  });

  it('are refused to other pages and to a hosted app', async () => {
    const token = vi.fn<Deps['oauth']['token']>();
    const { deps } = fakes({ oauth: { ...fakes().deps.oauth, token } });
    const local = await start(deps, LOCAL_ORIGIN);
    expect((await fetch(`${local}${tokenPath}`)).status).toBe(403);
    expect((await fetch(`${local}${tokenPath}`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    const hosted = await start(deps);
    expect((await fetch(`${hosted}${tokenPath}`, { headers: { Origin: ORIGIN } })).status).toBe(403);
    expect(token).not.toHaveBeenCalled();
  });
});

const request = (headers: Record<string, string>) => ({ headers }) as unknown as Parameters<typeof isFromApp>[0];

describe('isFromApp', () => {
  it('goes by the Origin a request names', () => {
    expect(isFromApp(request({ origin: ORIGIN }), ORIGIN)).toBe(true);
    expect(isFromApp(request({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }), LOCAL_ORIGIN)).toBe(
      false
    );
  });

  it('takes a same-origin request without one only when the app is the local copy', () => {
    const host = '127.0.0.1:7341';
    expect(isFromApp(request({ host, 'sec-fetch-site': 'same-origin' }), LOCAL_ORIGIN)).toBe(true);
    expect(isFromApp(request({ host, 'sec-fetch-site': 'same-origin' }), ORIGIN)).toBe(false);
    expect(isFromApp(request({ host }), LOCAL_ORIGIN)).toBe(false);
  });

  it('refuses a same-origin request to another name that resolves to this machine', () => {
    for (const host of ['rebound.example:7341', '127.0.0.1.rebound.example', 'localhost:7341', '']) {
      expect(isFromApp(request({ host, 'sec-fetch-site': 'same-origin' }), LOCAL_ORIGIN)).toBe(false);
    }
    expect(isFromApp(request({ 'sec-fetch-site': 'same-origin' }), LOCAL_ORIGIN)).toBe(false);
  });
});

describe('the handover from the hosted app to the local copy', () => {
  const items = { 'maxmix.people': '[{"id":"nikolai"}]', 'maxmix.deviceId': 'abc' };

  it("takes the hosted app's items, and gives them to the local copy only", async () => {
    const handover = memoryHandover();
    const hosted = await start(fakes({ handover }).deps);
    expect((await post(hosted, '/handover', { origin: 'https://evil.example', body: { items } })).status).toBe(403);
    expect((await post(hosted, '/handover', { body: { items: { 'other.key': 'x' } } })).status).toBe(400);
    expect((await post(hosted, '/handover', { body: { items } })).status).toBe(204);
    expect((await fetch(`${hosted}/handover`, { headers: { Origin: ORIGIN } })).status).toBe(403);

    const local = await start(fakes({ handover }).deps, LOCAL_ORIGIN);
    const sameOrigin = { headers: { 'Sec-Fetch-Site': 'same-origin' } };
    expect((await fetch(`${local}/handover`)).status).toBe(403);
    const taken = await fetch(`${local}/handover`, sameOrigin);
    await expect(taken.json()).resolves.toEqual({ items });
    expect((await post(local, '/handover', { origin: LOCAL_ORIGIN, body: { items } })).status).toBe(403);
    expect((await post(local, '/handover/done', { origin: LOCAL_ORIGIN })).status).toBe(204);
    expect((await fetch(`${local}/handover`, sameOrigin)).status).toBe(404);
  });
});
