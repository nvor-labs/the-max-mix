// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  afterBoot,
  APP_RELEASE_ENV,
  apply,
  check,
  exitStatus,
  giveUp,
  history,
  cmdlineWithRoot,
  configWithOwn,
  installedBootDevice,
  installedRootLabel,
  isNewerRelease,
  keep,
  parseEnv,
  parseManifest,
  parsePointer,
  pointerUrl,
  releaseOrder,
  RELEASE_ENV,
  restart,
  rollback,
  run,
  status,
  STATE_FILE,
  UNREACHABLE_STATUS
} from './image-update.ts';
import type { UpdateIO, UpdateState } from './image-update.ts';
import type { Progress, Rauc, Slot } from './rauc.ts';
import type { RegistryChannel } from './registry.ts';

const RELEASES = 'https://github.com/nvor-labs/the-max-mix/releases';
const STABLE_POINTER = `${RELEASES}/latest/download/bundle.txt`;
const BETA_POINTER = `${RELEASES}/download/beta/bundle.txt`;
/** The bundle of v1.0.1, the release after the one the Pi runs. */
const BUNDLE = `${RELEASES}/download/v1.0.1/the-max-mix-v1.0.1.raucb`;

/**
 * A Pi on slot a running v1.0.0+aaa, with RAUC, GitHub and the registry faked: the test sets what the channel has. The
 * registry says nothing until a test makes it, so the Pi is on stable.
 */
function pi(options: { state?: Partial<UpdateState>; trial?: boolean; booted?: string } = {}) {
  const booted = options.booted ?? 'a';
  const other = booted === 'a' ? 'b' : 'a';
  const state: UpdateState = {
    pending: null,
    failed: [],
    seen: null,
    offeredAt: null,
    nightly: null,
    channel: null,
    ...options.state
  };
  const world = {
    files: {
      [RELEASE_ENV]: 'KIOSK_RELEASE_REF=v1.0.0\nKIOSK_RELEASE_COMMIT=aaa\n'
    } as Record<string, string>,
    state,
    remote: {
      pointer: `${BUNDLE}\n` as string | null,
      version: 'v1.0.1+bbb',
      isOffline: false,
      /** The app on its own beside the bundle: its manifest, when the release has one. */
      manifest: null as string | null
    },
    /** The production registry (registry.ts): the Pi's channel there, and how often it was asked. */
    registry: { channel: null as RegistryChannel | null, isOffline: false, asked: 0 },
    /** The apps on /data: each one's `over`, the links, and what was asked of the store. */
    apps: {
      over: {} as Record<string, string>,
      inUse: null as string | null,
      previous: null as string | null,
      isTrial: false,
      isSigned: true,
      /** Another updater holds the lock. */
      isLocked: false,
      /** This one holds it. */
      isHeld: false,
      /** How long each lock() was willing to wait. */
      waits: [] as number[],
      fetched: [] as string[],
      pruned: [] as string[][]
    },
    /** What the health check finds after a change-over: null is healthy. */
    wrong: null as string | null,
    fetched: [] as string[],
    inspected: [] as string[],
    installed: [] as string[],
    marks: [] as string[],
    ran: [] as string[][],
    log: [] as string[],
    /** The lines logged at warning priority. */
    warnings: [] as string[],
    /** The states written without the lock. */
    unlockedWrites: [] as UpdateState[],
    operation: 'idle',
    slots: [
      { name: 'rootfs.0', class: 'rootfs', bootname: 'a', state: 'booted', bundleVersion: null },
      { name: 'rootfs.1', class: 'rootfs', bootname: 'b', state: 'inactive', bundleVersion: 'v0.9.0+old' },
      { name: 'boot.0', class: 'boot', bootname: null, state: 'booted', bundleVersion: null }
    ] as Slot[],
    now: 1_000_000_000,
    isTrybootBroken: false
  };
  const rauc: Rauc = {
    bootSlot: () => Promise.resolve(booted),
    operation: () => Promise.resolve(world.operation),
    slots: () => Promise.resolve(world.slots),
    inspect: url => {
      world.inspected.push(url);
      return Promise.resolve(world.remote.version);
    },
    install: (url, onProgress: (progress: Progress) => void) => {
      world.installed.push(url);
      onProgress({ percent: 0, message: 'Installing' });
      onProgress({ percent: 0, message: 'Installing' });
      onProgress({ percent: 100, message: '' });
      world.slots = world.slots.map(slot =>
        slot.bootname === other ? { ...slot, bundleVersion: world.remote.version } : slot
      );
      return Promise.resolve();
    },
    mark: (mark, slot) => {
      world.marks.push(`${mark} ${slot}`);
      return Promise.resolve();
    },
    close: () => Promise.resolve()
  };
  const io: UpdateIO = {
    rauc,
    readText: file => Promise.resolve(file === STATE_FILE ? JSON.stringify(world.state) : (world.files[file] ?? null)),
    writeState: next => {
      if (!world.apps.isHeld) world.unlockedWrites.push(next);
      world.state = next;
      return Promise.resolve();
    },
    registry: () => {
      world.registry.asked += 1;
      return world.registry.isOffline ? Promise.reject(new Error('offline')) : Promise.resolve(world.registry.channel);
    },
    fetchText: url => {
      world.fetched.push(url);
      if (world.remote.isOffline) return Promise.reject(new Error('offline'));
      return Promise.resolve(url.endsWith('.app.json') ? world.remote.manifest : world.remote.pointer);
    },
    fetchBytes: url => {
      world.fetched.push(url);
      return Promise.resolve(world.remote.manifest === null ? null : Buffer.from('signature'));
    },
    apps: {
      folder: version => `/apps/${version}`,
      inUse: () => Promise.resolve(world.apps.inUse),
      previous: () => Promise.resolve(world.apps.previous),
      over: version => Promise.resolve(world.apps.over[version] ?? null),
      isTrial: () => Promise.resolve(world.apps.isTrial),
      setTrial: isTrial => {
        world.apps.isTrial = isTrial;
        return Promise.resolve();
      },
      isSigned: () => Promise.resolve(world.apps.isSigned),
      fetch: (url, _expected, version, over) => {
        world.apps.fetched.push(url);
        world.apps.over[version] = over;
        return Promise.resolve();
      },
      use: (version, previous) => {
        world.apps.inUse = version;
        world.apps.previous = previous;
        const [ref = '', commit = ''] = (version ?? '').split('+', 2);
        world.files[APP_RELEASE_ENV] =
          version === null ? '' : `KIOSK_RELEASE_REF=${ref}\nKIOSK_RELEASE_COMMIT=${commit}\n`;
        return Promise.resolve();
      },
      prune: kept => {
        world.apps.pruned.push(kept);
        return Promise.resolve();
      },
      lock: (waitMs = 0) => {
        world.apps.waits.push(waitMs);
        if (world.apps.isHeld) return Promise.reject(new Error('The lock was taken twice.'));
        if (world.apps.isLocked) return Promise.resolve(false);
        world.apps.isHeld = true;
        return Promise.resolve(true);
      },
      unlock: () => {
        world.apps.isHeld = false;
        return Promise.resolve();
      }
    },
    health: () => Promise.resolve(world.wrong),
    run: argv => {
      world.ran.push(argv);
      return Promise.resolve();
    },
    tryboot: () => {
      if (world.isTrybootBroken) return Promise.reject(new Error('reboot failed'));
      world.ran.push(['tryboot']);
      return Promise.resolve();
    },
    isTrialBoot: () => Promise.resolve(options.trial ?? false),
    now: () => world.now,
    log: line => {
      world.log.push(line);
    },
    warn: line => {
      world.warnings.push(line);
    }
  };
  return { io, world };
}

describe('settings', () => {
  it('reads KEY=value files as systemd does', () => {
    expect(parseEnv('# note\nA=1\n B = "two words" \nC=\'x\'\nnot a line\n#D=4')).toEqual({
      A: '1',
      B: 'two words',
      C: 'x'
    });
  });

  it('reads the latest release’s bundle.txt for stable, and the beta pre-release’s for beta', () => {
    expect(pointerUrl('stable')).toBe(STABLE_POINTER);
    expect(pointerUrl('beta')).toBe(BETA_POINTER);
  });

  it('follows bundle.txt only to a bundle on one of the repository’s releases', () => {
    expect(parsePointer(`${BUNDLE}\n`)).toBe(BUNDLE);
    expect(parsePointer(`${RELEASES}/download/v2.53.0-beta/the-max-mix-v2.53.0-beta.raucb`)).toBe(
      `${RELEASES}/download/v2.53.0-beta/the-max-mix-v2.53.0-beta.raucb`
    );
    expect(parsePointer('https://example.test/download/v1.0.1/the-max-mix.raucb')).toBeNull();
    expect(parsePointer(`${RELEASES}/download/v1.0.1/../x/the-max-mix.raucb`)).toBeNull();
    expect(parsePointer(`${RELEASES}/download/../the-max-mix.raucb`)).toBeNull();
    expect(parsePointer(`${RELEASES}/download/v1.0.1/notes.txt`)).toBeNull();
    expect(parsePointer('')).toBeNull();
  });
});

describe('the channel', () => {
  it('follows the registry, and keeps its answer for the status', async () => {
    const { io, world } = pi();
    world.registry.channel = 'beta';
    await expect(check(io, true)).resolves.toMatchObject({ channel: 'beta' });
    expect(world.fetched).toEqual([BETA_POINTER]);
    expect(world.state.channel).toBe('beta');
    await expect(status(io)).resolves.toMatchObject({ channel: 'beta' });
    expect(world.registry.asked).toBe(1);
  });

  it('keeps nothing when it may not write (kiosk-server)', async () => {
    const { io, world } = pi();
    world.registry.channel = 'beta';
    await expect(check(io)).resolves.toMatchObject({ channel: 'beta' });
    expect(world.state.channel).toBeNull();
  });

  it('stays on the last answer when the registry is out of reach or says nothing, and is stable before any', async () => {
    const { io, world } = pi({ state: { channel: 'beta' } });
    world.registry.isOffline = true;
    await expect(check(io, true)).resolves.toMatchObject({ channel: 'beta' });
    world.registry.isOffline = false;
    await expect(check(io, true)).resolves.toMatchObject({ channel: 'beta' });
    expect(world.state.channel).toBe('beta');

    const fresh = pi();
    fresh.world.registry.isOffline = true;
    await expect(check(fresh.io, true)).resolves.toMatchObject({ channel: 'stable' });
    expect(fresh.world.fetched).toEqual([STABLE_POINTER]);
  });

  it('moves back to stable when the registry says so', async () => {
    const { io, world } = pi({ state: { channel: 'beta' } });
    world.registry.channel = 'stable';
    await expect(check(io, true)).resolves.toMatchObject({ channel: 'stable' });
    expect(world.state.channel).toBe('stable');
  });

  it('keeps the answer through a nightly run', async () => {
    const { io, world } = pi();
    world.registry.channel = 'beta';
    world.remote.pointer = `${RELEASES}/download/v1.1.0-beta/the-max-mix-v1.1.0-beta.raucb`;
    world.remote.version = 'v1.1.0-beta+bbb';
    await run(io, 'nightly');
    expect(world.fetched[0]).toBe(BETA_POINTER);
    expect(world.state.channel).toBe('beta');
    await expect(status(io)).resolves.toMatchObject({ channel: 'beta' });
  });
});

/** Check for updates, then the countdown's end. */
async function update(io: UpdateIO) {
  const done = await run(io, 'manual');
  await apply(io);
  return done;
}

describe('check', () => {
  it('offers a newer version, and reads an unchanged bundle only once', async () => {
    const { io, world } = pi();
    await expect(check(io, true)).resolves.toEqual({
      channel: 'stable',
      current: 'v1.0.0+aaa',
      installed: null,
      failed: null,
      busy: false,
      offeredAt: null,
      result: 'available',
      latest: 'v1.0.1+bbb'
    });
    await check(io, true);
    expect(world.inspected).toEqual([BUNDLE]);
    expect(world.fetched).toEqual([STABLE_POINTER, STABLE_POINTER]);
    world.remote.pointer = `${RELEASES}/download/v1.0.2/the-max-mix-v1.0.2.raucb`;
    await check(io, true);
    expect(world.inspected).toHaveLength(2);
  });

  it('keeps nothing when the screen asks (it may not write)', async () => {
    const { io, world } = pi();
    await check(io);
    expect(world.state.seen).toBeNull();
  });

  it('tells up to date, installed, failed, nothing published and offline apart', async () => {
    const { io, world } = pi();
    world.remote.version = 'v1.0.0+aaa';
    expect((await check(io)).result).toBe('up-to-date');
    world.remote.version = 'v1.0.1+bbb';
    world.state.pending = { version: 'v1.0.1+bbb', slot: 'b', tried: false };
    expect((await check(io)).result).toBe('installed');
    world.state = { ...world.state, pending: null, failed: ['v1.0.1+bbb'] };
    expect(await check(io)).toMatchObject({ result: 'failed', failed: 'v1.0.1+bbb' });
    world.remote.pointer = null;
    expect((await check(io)).result).toBe('none');
    world.remote.isOffline = true;
    expect(await check(io)).toMatchObject({ result: 'unreachable', latest: null });
  });
});

describe('release order', () => {
  it('puts a stable release after its own betas, and betas in their number order', () => {
    expect(releaseOrder('v1.4.0+abc')).toEqual([1, 4, 0, Infinity]);
    expect(releaseOrder('v1.4.0-beta+abc')).toEqual([1, 4, 0, 1]);
    expect(releaseOrder('v1.4.0-beta.3')).toEqual([1, 4, 0, 3]);
    expect(releaseOrder('check+abc')).toBeNull();
    expect(releaseOrder('1.4.0+abc')).toBeNull();
    expect(releaseOrder('v1.4-beta')).toBeNull();
    expect(releaseOrder('v1.4.0.2')).toBeNull();
  });

  it('tells which of two releases is newer', () => {
    expect(isNewerRelease('v1.4.0+a', 'v1.4.0-beta.9+b')).toBe(true);
    expect(isNewerRelease('v1.4.0-beta.2+a', 'v1.4.0+b')).toBe(false);
    expect(isNewerRelease('v1.4.0-beta+a', 'v1.4.0+b')).toBe(false);
    expect(isNewerRelease('v1.4.0+a', 'v1.4.0+b')).toBe(false);
    expect(isNewerRelease('v1.3.9-beta.2+a', 'v1.4.0+b')).toBe(false);
    expect(isNewerRelease('v1.5.0-beta+a', 'v1.4.0+b')).toBe(true);
    expect(isNewerRelease('v1.4.1-beta.1+a', 'v1.4.0+b')).toBe(true);
    expect(isNewerRelease('v2.0.0-beta+a', 'v1.10.0+b')).toBe(true);
    expect(isNewerRelease('v1.10.0+a', 'v1.9.0+b')).toBe(true);
    expect(isNewerRelease('v1.4.0-beta.2+a', 'v1.4.0-beta+b')).toBe(true);
    expect(isNewerRelease('v1.4.0-beta.10+a', 'v1.4.0-beta.9+b')).toBe(true);
    expect(isNewerRelease('check+a', 'v1.4.0+b')).toBeNull();
  });
});

/** A Pi running stable `running`, which the registry has moved to beta, where the beta channel has `beta`. */
function stableOnBeta(running: string, beta: string) {
  const { io, world } = pi();
  const [ref = '', commit = ''] = running.split('+', 2);
  world.files[RELEASE_ENV] = `KIOSK_RELEASE_REF=${ref}\nKIOSK_RELEASE_COMMIT=${commit}\n`;
  world.registry.channel = 'beta';
  world.remote.pointer = `${RELEASES}/download/${beta.split('+', 1)[0] ?? ''}/the-max-mix-${commit}.raucb\n`;
  world.remote.version = beta;
  return { io, world };
}

describe('a stable Pi moved to beta', () => {
  it.each(['v1.4.0-beta+aaa', 'v1.4.0-beta.2+aaa', 'v1.3.0-beta.4+bbb'])(
    'stays on stable v1.4.0 while the beta is %s, and installs nothing',
    async beta => {
      const { io, world } = stableOnBeta('v1.4.0+aaa', beta);
      await expect(check(io)).resolves.toMatchObject({ channel: 'beta', result: 'up-to-date', latest: beta });
      await expect(run(io, 'manual')).resolves.toMatchObject({ result: 'up-to-date' });
      expect(world.installed).toEqual([]);
    }
  );

  it('moves to a beta that is newer than the stable release', async () => {
    const { io, world } = stableOnBeta('v1.4.0+aaa', 'v1.5.0-beta+ccc');
    await expect(check(io)).resolves.toMatchObject({ result: 'available', latest: 'v1.5.0-beta+ccc' });
    await run(io, 'manual');
    expect(world.installed).toHaveLength(1);
  });

  it('still follows the beta channel back to an older beta when it runs a beta', async () => {
    const { io } = stableOnBeta('v1.5.0-beta.2+ccc', 'v1.5.0-beta+ddd');
    await expect(check(io)).resolves.toMatchObject({ result: 'available' });
  });
});

describe('run', () => {
  it('installs a newer version in the background with its progress, and offers the restart into it', async () => {
    const { io, world } = pi();
    const done = await run(io, 'manual');
    expect(done).toMatchObject({ result: 'installed', installed: 'v1.0.1+bbb' });
    expect(world.installed).toEqual([BUNDLE]);
    expect(world.log).toEqual([
      'Installing v1.0.1+bbb.',
      'Update progress: 0% Installing',
      'Update progress: 100%',
      'Installed v1.0.1+bbb. It starts with the next restart.',
      'Offered the restart into v1.0.1+bbb.'
    ]);
    expect(world.state).toMatchObject({
      pending: { version: 'v1.0.1+bbb', slot: 'b', tried: false },
      offeredAt: world.now
    });
    expect(world.ran).toEqual([]);
    await expect(status(io)).resolves.toMatchObject({ installed: 'v1.0.1+bbb', offeredAt: world.now });
  });

  it('offers a waiting update again when someone checks', async () => {
    const { io, world } = pi();
    await run(io, 'manual');
    world.now += 60 * 1000;
    await run(io, 'manual');
    expect(world.installed).toEqual([BUNDLE]);
    expect(world.state.offeredAt).toBe(world.now);
  });

  it('at night offers a waiting update, or else restarts the kiosk', async () => {
    const { io, world } = pi();
    world.remote.pointer = `${RELEASES}/download/v1.0.0/the-max-mix-v1.0.0.raucb`;
    world.remote.version = 'v1.0.0+aaa';
    await run(io, 'nightly');
    expect(world.ran).toEqual([['/usr/bin/systemctl', 'restart', 'kiosk.service']]);

    world.remote.pointer = `${RELEASES}/download/v1.1.0/the-max-mix-v1.1.0.raucb`;
    world.remote.version = 'v1.1.0+bbb';
    await run(io, 'nightly');
    expect(world.state).toMatchObject({ pending: { version: 'v1.1.0+bbb', tried: false }, offeredAt: world.now });
    // After "Not now", the next night offers it again, offline too.
    world.now += 24 * 60 * 60 * 1000;
    world.remote.isOffline = true;
    await run(io, 'nightly');
    expect(world.state.offeredAt).toBe(world.now);
    expect(world.ran).toHaveLength(1);
  });

  it('logs a failed nightly install as a warning, and still restarts the kiosk', async () => {
    const { io, world } = pi();
    io.rauc.install = () => Promise.reject(new Error('The download broke off.'));
    await run(io, 'nightly');
    expect(world.warnings).toEqual(['Could not update: The download broke off.']);
    expect(world.ran).toEqual([['/usr/bin/systemctl', 'restart', 'kiosk.service']]);
  });

  it('says why it could not check, and ends with a status of its own when nothing waits either', async () => {
    const { io, world } = pi({ state: { channel: 'beta' } });
    const timedOut = Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
    const unreachable = () => Promise.reject(new TypeError('fetch failed', { cause: timedOut }));
    io.registry = unreachable;
    io.fetchText = unreachable;
    const checked = await run(io, 'manual');
    expect(checked?.result).toBe('unreachable');
    expect(world.warnings).toEqual([
      'Could not ask the registry for the channel, so it stays beta: fetch failed (UND_ERR_CONNECT_TIMEOUT)',
      'Could not check for updates: fetch failed (UND_ERR_CONNECT_TIMEOUT)'
    ]);
    expect(exitStatus(checked)).toBe(UNREACHABLE_STATUS);

    // An update installed earlier is offered all the same, so that run did something.
    world.state.pending = { version: 'v1.0.1+bbb', slot: 'b', tried: false };
    expect(exitStatus(await run(io, 'manual'))).toBe(0);
    expect(world.state.offeredAt).toBe(world.now);

    const online = pi();
    online.world.remote.version = 'v1.0.0+aaa';
    expect(exitStatus(await run(online.io, 'manual'))).toBe(0);
    expect(online.world.warnings).toEqual([]);
    expect(exitStatus(null)).toBe(0);
  });

  it('installs nothing until a new slot’s first boot is settled: the other slot is the way back', async () => {
    const { world, io } = pi({
      trial: true,
      booted: 'b',
      state: { pending: { version: 'v1.0.0+aaa', slot: 'b', tried: true } }
    });
    expect(await run(io, 'manual')).toBeNull();
    expect(await run(io, 'nightly')).toBeNull();
    expect(world.installed).toEqual([]);
    expect(world.ran).toEqual([]);
    expect(world.apps.isHeld).toBe(false);
    await keep(io, await afterBoot(io));
    expect((await run(io, 'manual'))?.result).toBe('installed');
  });

  it('does not install a version that failed here, or while RAUC is busy', async () => {
    const { io, world } = pi({ state: { failed: ['v1.0.1+bbb'] } });
    await run(io, 'manual');
    expect(world.installed).toEqual([]);
    expect(world.log).toEqual(['v1.0.1+bbb failed on this Pi before, so it is not installed again.']);
    world.operation = 'installing';
    await expect(run(io, 'manual')).resolves.toBeNull();
  });
});

const at = (world: { now: number }) => world.now;

describe('the nightly run, for the health report', () => {
  it('notes what came of each night: up to date, installed, offered again, failed', async () => {
    const { io, world } = pi();
    world.remote.pointer = `${RELEASES}/download/v1.0.0/the-max-mix-v1.0.0.raucb`;
    world.remote.version = 'v1.0.0+aaa';
    await run(io, 'nightly');
    expect(world.state.nightly).toEqual({ at: at(world), result: 'up_to_date' });

    world.remote.pointer = BUNDLE;
    world.remote.version = 'v1.0.1+bbb';
    world.now += 1000;
    await run(io, 'nightly');
    expect(world.state.nightly).toEqual({ at: at(world), result: 'installed', version: 'v1.0.1+bbb' });

    world.now += 1000;
    await run(io, 'nightly');
    expect(world.state.nightly).toEqual({ at: at(world), result: 'offered', version: 'v1.0.1+bbb' });
    // A check from the screen is not the nightly run.
    world.now += 1000;
    await run(io, 'manual');
    expect(world.state.nightly?.at).toBe(world.now - 1000);
  });

  it('notes a night that could not reach the channel or install as failed', async () => {
    const { io, world } = pi();
    world.remote.isOffline = true;
    await run(io, 'nightly');
    expect(world.state.nightly).toEqual({ at: at(world), result: 'failed' });
    world.remote.isOffline = false;
    io.rauc.install = () => Promise.reject(new Error('The download broke off.'));
    await run(io, 'nightly');
    expect(world.state.nightly).toEqual({ at: at(world), result: 'failed' });
  });

  it('marks the night rolled back when the version it installed was not healthy', async () => {
    const { io, world } = pi();
    await run(io, 'nightly');
    await apply(io);
    world.now += 5 * 60_000;
    await giveUp(io, 'trial', 'no heartbeat');
    expect(world.state.nightly).toEqual({ at: at(world), result: 'rolled_back', version: 'v1.0.1+bbb' });
    await expect(history(io)).resolves.toEqual({
      running: 'v1.0.0+aaa',
      nightly: { at: at(world), result: 'rolled_back', version: 'v1.0.1+bbb' }
    });
  });

  it('leaves the night alone when another version is rolled back', async () => {
    const nightly = { at: 1, result: 'up_to_date' } as const;
    const { io, world } = pi({ trial: true, state: { nightly } });
    await giveUp(io, 'trial', 'no heartbeat');
    expect(world.state.nightly).toEqual(nightly);
  });
});

describe('restart', () => {
  it('keeps an update waiting when the reboot into it fails', async () => {
    const { io, world } = pi({ state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: false } } });
    world.isTrybootBroken = true;
    await expect(restart(io)).rejects.toThrow('reboot failed');
    expect(world.state.pending).toEqual({ version: 'v1.0.1+bbb', slot: 'b', tried: false });
  });

  it('reboots into a waiting update once, otherwise restarts the kiosk', async () => {
    const { io, world } = pi({ state: { pending: { version: 'v2+bbb', slot: 'b', tried: false } } });
    await restart(io);
    await restart(io);
    expect(world.ran).toEqual([['tryboot'], ['/usr/bin/systemctl', 'restart', 'kiosk.service']]);
    await expect(apply(io)).resolves.toBe('none');
  });
});

/** Whether the lock was held at each mark that keep() made after a boot, and after keep() returned. */
async function heldAtMarks(isTrial: boolean) {
  const { io, world } = pi({
    booted: 'b',
    trial: isTrial,
    state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: true } }
  });
  const held: boolean[] = [];
  io.rauc.mark = mark => {
    held.push(world.apps.isHeld);
    world.marks.push(mark);
    return Promise.resolve();
  };
  await keep(io, await afterBoot(io));
  return [...held, world.apps.isHeld];
}

describe('after a boot', () => {
  it('lets the health check decide on the first boot of a new slot, and keeps it when healthy', async () => {
    const { io, world } = pi({
      booted: 'b',
      trial: true,
      state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: true } }
    });
    const boot = await afterBoot(io);
    expect(boot).toBe('trial');
    await keep(io, boot);
    expect(world.marks).toEqual(['good booted']);
    expect(world.state.pending).toBeNull();
  });

  it('goes back to the old slot when the new one is not healthy, and never retries it', async () => {
    const { io, world } = pi({
      booted: 'b',
      trial: true,
      state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: true } }
    });
    await giveUp(io, await afterBoot(io), 'Chromium is not running.');
    expect(world.marks).toEqual(['bad booted']);
    expect(world.state).toMatchObject({ pending: null, failed: ['v1.0.1+bbb'] });
    expect(world.ran).toEqual([['/usr/bin/systemctl', 'reboot']]);
    expect(world.warnings).toEqual([
      'Not healthy: Chromium is not running.',
      'Going back to the previous version; v1.0.1+bbb is not installed again.'
    ]);
  });

  it('counts a tried slot the Pi did not come back on (a hang or a panic) as failed', async () => {
    const { io, world } = pi({ booted: 'a', state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: true } } });
    await expect(afterBoot(io)).resolves.toBe('normal');
    expect(world.marks).toEqual(['bad other']);
    expect(world.state).toMatchObject({ pending: null, failed: ['v1.0.1+bbb'] });
    expect(world.warnings).toEqual([
      'v1.0.1+bbb did not start properly, so the Pi went back to a. It is not installed again.'
    ]);
  });

  it('gives up on a trial boot it has no note for, such as an install by hand', async () => {
    const { io, world } = pi({ booted: 'b', trial: true });
    const boot = await afterBoot(io);
    expect(boot).toBe('trial');
    await giveUp(io, boot, 'labwc is not running.');
    expect(world.marks).toEqual(['bad booted']);
    expect(world.ran).toEqual([['/usr/bin/systemctl', 'reboot']]);
  });

  it('marks the slot good only while it holds the lock', async () => {
    await expect(heldAtMarks(true)).resolves.toEqual([true, false]);
    await expect(heldAtMarks(false)).resolves.toEqual([true, false]);
  });

  it('only marks an ordinary boot good, and never reboots it', async () => {
    const { io, world } = pi({ state: { pending: { version: 'v2+bbb', slot: 'b', tried: false } } });
    const boot = await afterBoot(io);
    await keep(io, boot);
    await giveUp(io, boot, 'labwc is not running.');
    expect(world.marks).toEqual(['good booted']);
    expect(world.ran).toEqual([]);
    expect(world.state.pending).toEqual({ version: 'v2+bbb', slot: 'b', tried: false });
  });
});

describe('rollback', () => {
  it('tries the other slot now and does not reinstall the version left behind', async () => {
    const { io, world } = pi();
    await rollback(io);
    expect(world.marks).toEqual(['active other']);
    expect(world.state).toMatchObject({
      pending: { version: 'v0.9.0+old', slot: 'b', tried: true },
      failed: ['v1.0.0+aaa']
    });
    expect(world.ran).toEqual([['tryboot']]);
  });
});

describe('installedBootDevice', () => {
  it('finds the boot slot RAUC wrote', () => {
    expect(
      installedBootDevice({
        RAUC_TARGET_SLOTS: '1 2',
        RAUC_SLOT_CLASS_1: 'rootfs',
        RAUC_SLOT_DEVICE_1: '/dev/disk/by-partlabel/root-b',
        RAUC_SLOT_CLASS_2: 'boot',
        RAUC_SLOT_DEVICE_2: '/dev/disk/by-partlabel/boot-b'
      })
    ).toBe('/dev/disk/by-partlabel/boot-b');
    expect(installedBootDevice({})).toBeNull();
  });
});

describe('installedRootLabel', () => {
  it('finds the root slot RAUC wrote', () => {
    expect(
      installedRootLabel({
        RAUC_TARGET_SLOTS: '1 2',
        RAUC_SLOT_CLASS_1: 'rootfs',
        RAUC_SLOT_DEVICE_1: '/dev/disk/by-partlabel/root-b',
        RAUC_SLOT_CLASS_2: 'boot',
        RAUC_SLOT_DEVICE_2: '/dev/disk/by-partlabel/boot-b'
      })
    ).toBe('root-b');
    expect(installedRootLabel({})).toBeNull();
  });
});

describe('configWithOwn', () => {
  const IMAGE = "# The image's settings\ndtoverlay=vc4-kms-v3d\n\n[pi5]\nkernel=kernel8.img\n\n[all]\n";
  const OWN = '# The Waveshare screen\ndtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0\n';

  it("puts the Pi's own lines at the end, for every model", () => {
    const config = configWithOwn(IMAGE, OWN);
    expect(config.startsWith(IMAGE.trimEnd())).toBe(true);
    expect(config).toMatch(
      /\n\n# The Pi's own settings.*\n\[all\]\n# The Waveshare screen\ndtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0\n# The end of the Pi's own settings\.\n$/
    );
  });

  it("is the block the flash image's build writes for a screen (image/build.sh screen_card)", async () => {
    const build = await readFile(new URL('../../image/build.sh', import.meta.url), 'utf8');
    const lines = configWithOwn('image', 'own').split('\n', 6);
    const [start, end] = [lines[2], lines[5]];
    expect(lines).toEqual(['image', '', start, '[all]', 'own', end]);
    expect(build).toContain(`"${start}"`);
    expect(build).toContain(`"${end}"`);
    // printf's format there: the image's lines, a blank line, the start, [all], the lines, the end.
    expect(build).toContain(String.raw`'%s\n\n%s\n[all]\n%s\n%s\n'`);
  });

  it('writes the same file again, and replaces the lines written before', () => {
    const config = configWithOwn(IMAGE, OWN);
    expect(configWithOwn(config, OWN)).toBe(config);
    const changed = configWithOwn(config, 'camera_auto_detect=1\r\n\r\n');
    expect(changed).toContain('[all]\ncamera_auto_detect=1\n# The end');
    expect(changed).not.toContain('waveshare');
  });

  it("leaves only the image's settings when the Pi has none of its own", () => {
    expect(configWithOwn(configWithOwn(IMAGE, OWN), '')).toBe(IMAGE);
    expect(configWithOwn(IMAGE, '\n  \n')).toBe(IMAGE);
  });
});

describe('cmdlineWithRoot', () => {
  it('points the bundle slot-a command line at slot b', () => {
    expect(cmdlineWithRoot('console=tty3 root=PARTLABEL=root-a rootfstype=ext4 ro quiet\n', 'root-b')).toBe(
      'root=PARTLABEL=root-b console=tty3 rootfstype=ext4 ro quiet\n'
    );
  });

  it('adds root= to a line without one', () => {
    expect(cmdlineWithRoot('quiet', 'root-a')).toBe('root=PARTLABEL=root-a quiet\n');
  });
});

/** The manifest of v1.0.1+bbb's app on its own, built with OS os1. */
const manifest = (fields: object = {}) =>
  JSON.stringify({ version: 'v1.0.1+bbb', os: 'os1', sha256: 'a'.repeat(64), size: 1234, ...fields });

/** A Pi whose slot (v1.0.0+aaa) was built with OS os1, on a channel whose release has the app on its own. */
function appPi(options: Parameters<typeof pi>[0] = {}) {
  const made = pi(options);
  made.world.files[RELEASE_ENV] = 'KIOSK_RELEASE_REF=v1.0.0\nKIOSK_RELEASE_COMMIT=aaa\nKIOSK_RELEASE_OS=os1\n';
  made.world.remote.manifest = manifest();
  return made;
}

describe('a release that changed only the app', () => {
  const APP = `${RELEASES}/download/v1.0.1/the-max-mix-v1.0.1.app`;
  const RESTARTS = [
    ['/usr/bin/systemctl', '--user', '--machine=kiosk@', 'restart', 'kiosk-server.service'],
    ['/usr/bin/systemctl', 'restart', 'kiosk.service']
  ];
  it('reads a manifest, and nothing else', () => {
    expect(parseManifest(manifest())).toEqual({ version: 'v1.0.1+bbb', os: 'os1', sha256: 'a'.repeat(64), size: 1234 });
    expect(parseManifest(manifest({ sha256: '../x' }))).toBeNull();
    expect(parseManifest(manifest({ size: '1234' }))).toBeNull();
    for (const size of [0, -1, 1.5, NaN, 2 ** 60]) expect(parseManifest(manifest({ size }))).toBeNull();
    expect(parseManifest('not JSON')).toBeNull();
  });

  it('takes the app alone, changes over with no reboot, and keeps it when healthy', async () => {
    const { io, world } = appPi();
    const done = await update(io);
    expect(done?.result).toBe('installed');
    expect(world.fetched).toContain(`${APP}.json`);
    expect(world.fetched).toContain(`${APP}.json.sig`);
    expect(world.apps.fetched).toEqual([`${APP}.tar.gz`]);
    expect(world.installed).toEqual([]);
    expect(world.ran).toEqual([['/usr/bin/node', '/apps/v1.0.1+bbb/server/src/kiosk-update.ts', 'check'], ...RESTARTS]);
    expect(world.apps).toMatchObject({
      inUse: 'v1.0.1+bbb',
      previous: null,
      isTrial: false,
      over: { 'v1.0.1+bbb': 'v1.0.0+aaa' }
    });
    expect(world.apps.pruned).toEqual([['v1.0.1+bbb']]);
    expect(world.state.pending).toBeNull();
    expect(world.log).toContain('Restarting into the update.');
    expect(world.log.at(-1)).toBe('Kept v1.0.1+bbb.');
    await expect(check(io)).resolves.toMatchObject({ result: 'up-to-date', current: 'v1.0.1+bbb' });
  });

  it('installs the whole bundle when the OS differs, the release has no app alone, or it is not signed', async () => {
    for (const change of [
      (world: ReturnType<typeof pi>['world']) => (world.remote.manifest = manifest({ os: 'os2' })),
      (world: ReturnType<typeof pi>['world']) => (world.remote.manifest = manifest({ version: 'v1.0.2+ccc' })),
      (world: ReturnType<typeof pi>['world']) => (world.remote.manifest = null),
      (world: ReturnType<typeof pi>['world']) => (world.apps.isSigned = false)
    ]) {
      const { io, world } = appPi();
      change(world);
      // One Pi at a time.
      // eslint-disable-next-line no-await-in-loop
      await update(io);
      expect(world.installed).toEqual([BUNDLE]);
      expect(world.apps.fetched).toEqual([]);
      expect(world.ran).toEqual([['tryboot']]);
    }
  });

  it('goes back to the app before it when the new one is not healthy, and never retries it', async () => {
    const { io, world } = appPi();
    world.wrong = 'The app has sent no heartbeat.';
    await update(io);
    expect(world.apps).toMatchObject({ inUse: null, previous: null, isTrial: false });
    expect(world.ran.slice(1)).toEqual([...RESTARTS, ...RESTARTS]);
    expect(world.state).toMatchObject({ pending: null, failed: ['v1.0.1+bbb'] });
    expect(world.warnings).toEqual([
      'Not healthy: The app has sent no heartbeat.',
      'Going back to the previous version; v1.0.1+bbb is not installed again.'
    ]);
    await expect(check(io)).resolves.toMatchObject({ result: 'failed', current: 'v1.0.0+aaa' });
  });

  it('goes back as well when the kiosk does not restart with the new app', async () => {
    const { io, world } = appPi();
    const realRun = io.run;
    let restarts = 0;
    io.run = argv => {
      const isKioskRestart = argv.join(' ') === '/usr/bin/systemctl restart kiosk.service';
      return isKioskRestart && restarts++ === 0
        ? Promise.reject(new Error('kiosk.service failed to start.'))
        : realRun(argv);
    };
    await update(io);
    expect(world.apps).toMatchObject({ inUse: null, isTrial: false });
    expect(world.state).toMatchObject({ pending: null, failed: ['v1.0.1+bbb'] });
    expect(world.warnings).toContain('Not healthy: kiosk.service failed to start.');
  });

  it('changes a stable Pi over to its app at once', async () => {
    const { io, world } = appPi();
    world.remote.pointer = `${RELEASES}/download/v2/the-max-mix-v2.raucb`;
    world.remote.version = 'v2+bbb';
    world.remote.manifest = manifest({ version: 'v2+bbb' });
    await expect(update(io)).resolves.toMatchObject({ result: 'installed', installed: 'v2+bbb' });
    expect(world.apps.inUse).toBe('v2+bbb');
    expect(world.ran.slice(1)).toEqual(RESTARTS);
    expect(world.state.pending).toBeNull();
  });

  it('keeps the app before the one in use, for a rollback, and drops the older ones', async () => {
    const { io, world } = appPi();
    await update(io);
    world.remote.pointer = `${RELEASES}/download/v1.0.2/the-max-mix-v1.0.2.raucb`;
    world.remote.version = 'v1.0.2+ccc';
    world.remote.manifest = manifest({ version: 'v1.0.2+ccc' });
    await update(io);
    expect(world.apps).toMatchObject({ inUse: 'v1.0.2+ccc', previous: 'v1.0.1+bbb' });
    expect(world.apps.pruned.at(-1)).toEqual(['v1.0.2+ccc', 'v1.0.1+bbb']);
    world.ran.length = 0;
    await rollback(io);
    expect(world.apps).toMatchObject({ inUse: 'v1.0.1+bbb', previous: null });
    expect(world.ran).toEqual(RESTARTS);
    expect(world.state.failed).toEqual(['v1.0.2+ccc']);
    await rollback(io);
    expect(world.apps.inUse).toBeNull();
    expect(world.state.failed).toEqual(['v1.0.2+ccc', 'v1.0.1+bbb']);
    expect(world.marks).toEqual([]);
  });

  it('goes back to the image’s own app with no download when the channel names the slot’s release', async () => {
    const { io, world } = appPi();
    await update(io);
    world.remote.pointer = `${RELEASES}/download/v1.0.0/the-max-mix-v1.0.0.raucb`;
    world.remote.version = 'v1.0.0+aaa';
    world.remote.manifest = null;
    world.ran.length = 0;
    await update(io);
    expect(world.apps.inUse).toBeNull();
    expect(world.apps.fetched).toHaveLength(1);
    expect(world.installed).toEqual([]);
    expect(world.ran).toEqual(RESTARTS);
  });

  it('counts an app still on trial when the Pi went down as failed', async () => {
    const { io, world } = appPi({
      state: { pending: { version: 'v1.0.1+bbb', slot: '', tried: true, over: 'v1.0.0+aaa' } }
    });
    world.apps.isTrial = true;
    await expect(afterBoot(io)).resolves.toBe('normal');
    expect(world.apps.isTrial).toBe(false);
    expect(world.state).toMatchObject({ pending: null, failed: ['v1.0.1+bbb'] });
    expect(world.marks).toEqual([]);
    expect(world.warnings).toEqual([
      'v1.0.1+bbb was still being tried when the Pi went down. It is not installed again.'
    ]);
  });

  it('leaves a waiting app alone at a boot, and drops one put over another slot', async () => {
    const pending = { version: 'v1.0.1+bbb', slot: '', tried: false, over: 'v1.0.0+aaa' };
    const { io, world } = appPi({ state: { pending } });
    await expect(afterBoot(io)).resolves.toBe('normal');
    expect(world.state.pending).toEqual(pending);
    world.files[RELEASE_ENV] = 'KIOSK_RELEASE_REF=v1.0.0\nKIOSK_RELEASE_COMMIT=zzz\nKIOSK_RELEASE_OS=os1\n';
    await expect(apply(io)).resolves.toBe('none');
    expect(world.state.pending).toBeNull();
    expect(world.apps.inUse).toBeNull();
  });

  it('does nothing while another updater runs', async () => {
    const { io, world } = appPi();
    world.apps.isLocked = true;
    await expect(run(io, 'manual')).resolves.toBeNull();
    expect(world.apps.fetched).toEqual([]);
    expect(world.log).toEqual(['An update is already being installed.']);
  });
});

/** Runs `step` and checks it wrote the state only while it held the lock, and gave the lock back. */
async function expectLockedThrough(made: ReturnType<typeof pi>, step: (io: UpdateIO) => Promise<unknown>) {
  await step(made.io);
  expect(made.world.unlockedWrites).toEqual([]);
  expect(made.world.apps.isHeld).toBe(false);
}

describe('one updater at a time', () => {
  it('holds the lock wherever it writes the state, and gives it back', async () => {
    const tried = { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: true } };
    await expectLockedThrough(pi(), io => run(io, 'manual'));
    await expectLockedThrough(pi(), io => run(io, 'nightly'));
    await expectLockedThrough(pi({ state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: false } } }), restart);
    await expectLockedThrough(appPi(), update);
    await expectLockedThrough(pi(), rollback);
    await expectLockedThrough(appPi(), async io => {
      await update(io);
      await rollback(io);
    });
    await expectLockedThrough(pi({ state: tried }), afterBoot);
    await expectLockedThrough(pi({ booted: 'b', trial: true, state: tried }), io => keep(io, 'trial'));
    await expectLockedThrough(pi({ booted: 'b', trial: true, state: tried }), io =>
      giveUp(io, 'trial', 'no heartbeat')
    );
  });

  it('gives the lock back when a step fails', async () => {
    const waiting = pi({ state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: false } } });
    waiting.world.isTrybootBroken = true;
    await expect(restart(waiting.io)).rejects.toThrow('reboot failed');
    expect(waiting.world.apps.isHeld).toBe(false);

    const broken = pi();
    broken.io.rauc.install = () => Promise.reject(new Error('The download broke off.'));
    await expect(run(broken.io, 'manual')).rejects.toThrow('The download broke off.');
    expect(broken.world.apps.isHeld).toBe(false);
  });

  it('waits for another updater before it applies, rolls back or settles a boot, and gives up after a while', async () => {
    for (const step of [apply, restart, rollback, afterBoot]) {
      const { io, world } = pi({ state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: false } } });
      world.apps.isLocked = true;
      // eslint-disable-next-line no-await-in-loop
      await expect(step(io), step.name).rejects.toThrow('Another update step is still running.');
      expect(world.apps.waits[0]).toBe(0);
      expect(world.apps.waits[1]).toBeGreaterThanOrEqual(60_000);
      expect(world.log).toEqual(['Waiting for another update step to finish.']);
      expect(world.ran).toEqual([]);
      expect(world.marks).toEqual([]);
    }
  });

  it('settles a boot only after a check for updates that started first has finished', async () => {
    const { io, world } = pi({ state: { pending: { version: 'v1.0.1+bbb', slot: 'b', tried: true } } });
    world.apps.isLocked = true;
    const { lock } = io.apps;
    io.apps.lock = async (waitMs = 0) => {
      // The check ends while the boot waits.
      if (waitMs > 0) world.apps.isLocked = false;
      return lock(waitMs);
    };
    await expect(afterBoot(io)).resolves.toBe('normal');
    expect(world.apps.waits[1]).toBeGreaterThan(40 * 60_000);
    expect(world.state).toMatchObject({ pending: null, failed: ['v1.0.1+bbb'] });
  });

  it('does not wait for the lock to check for updates', async () => {
    const { io, world } = pi();
    world.apps.isLocked = true;
    await expect(run(io, 'nightly')).resolves.toBeNull();
    expect(world.apps.waits).toEqual([0]);
  });

  it('restarts the kiosk at night only after giving the lock back', async () => {
    const { io, world } = pi();
    world.remote.pointer = null;
    const held: boolean[] = [];
    io.run = argv => {
      held.push(world.apps.isHeld);
      world.ran.push(argv);
      return Promise.resolve();
    };
    await run(io, 'nightly');
    expect(world.ran).toEqual([['/usr/bin/systemctl', 'restart', 'kiosk.service']]);
    expect(held).toEqual([false]);
    expect(world.state.nightly).toMatchObject({ result: 'up_to_date' });
  });

  it('lets the new app check for updates while the install holds the lock', async () => {
    const { io, world } = appPi();
    const realRun = io.run;
    const checked: string[] = [];
    io.run = async argv => {
      if (argv.at(-1) === 'check') checked.push((await check(io)).result);
      return realRun(argv);
    };
    await expect(run(io, 'manual')).resolves.toMatchObject({ result: 'installed' });
    expect(checked).toEqual(['available']);
    expect(world.apps.isHeld).toBe(false);
  });

  it('keeps what was written while the bundle was inspected', async () => {
    const { io, world } = pi();
    const nightly = { at: 5, result: 'up_to_date' } as const;
    io.rauc.inspect = url => {
      world.inspected.push(url);
      world.state = { ...world.state, nightly };
      return Promise.resolve(world.remote.version);
    };
    await check(io, true);
    expect(world.state).toMatchObject({ nightly, seen: { url: BUNDLE, version: 'v1.0.1+bbb' } });
  });
});
