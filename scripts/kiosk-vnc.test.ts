// @vitest-environment node
// Runs image/rootfs/usr/local/sbin/kiosk-vnc with stand-ins for id, setpriv, pkill and pgrep, so that it "is root",
// finds a Wayland socket in a folder of the test's own, and starts what each test gives it in wayvnc's place.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SCRIPT = path.join(import.meta.dirname, '../image/rootfs/usr/local/sbin/kiosk-vnc');

const folder = mkdtempSync(path.join(tmpdir(), 'kiosk-vnc-'));
const bin = path.join(folder, 'bin');
const runtime = path.join(folder, 'runtime');
const screenEnv = path.join(folder, 'screen.env');
/** Where wayvnc listens for kiosk-vnc.socket's connections. */
const vncFolder = path.join(folder, 'kiosk-vnc');
/** What setpriv and pkill were asked to do, a command on each line. */
const log = path.join(folder, 'ran');
/** The process ID of what stands in for wayvnc, once it has started. */
const pidFile = path.join(folder, 'wayvnc.pid');
/** How long the stand-in sleeps: a number no other process sleeps for, to find it by. */
const SLEEP = `30.0${process.pid}`;
const STAYS_UP = `echo $$ > ${JSON.stringify(pidFile)}; exec sleep ${SLEEP}`;

/** What stands in for labwc, for each test to close. */
const compositors = new Set<Server>();

/** A Wayland socket, as labwc makes it in the kiosk user's runtime folder. */
async function startKiosk(): Promise<void> {
  const server = createServer();
  compositors.add(server);
  await new Promise<void>(resolve => {
    server.listen(path.join(runtime, 'wayland-0'), resolve);
  });
}

/** A file's text, or '' when it is not there. */
async function read(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

interface Options {
  /** Who runs it: 0 is root. */
  uid?: number;
  /** The shell command which stands in for wayvnc. */
  wayvnc?: string;
  /** Whether its standard input is closed from the start, as under `ssh -n`. */
  isInputClosed?: boolean;
  /** Whether an earlier kiosk-vnc left a wayvnc running. */
  hasLeftover?: boolean;
  /** Its arguments: `--serve` is how kiosk-wayvnc.service runs it. */
  args?: string[];
}

/** Starts the script. `closeInput` is what the SSH session does when it goes. */
function start({ uid = 0, wayvnc = STAYS_UP, isInputClosed = false, hasLeftover = false, args = [] }: Options = {}) {
  const child = spawn('/bin/bash', [SCRIPT, ...args], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      KIOSK_RUNTIME_DIR: runtime,
      KIOSK_SCREEN_ENV: screenEnv,
      KIOSK_VNC_DIR: vncFolder,
      STUB_UID: String(uid),
      STUB_LOG: log,
      STUB_WAYVNC: wayvnc,
      STUB_LEFTOVER: hasLeftover ? '0' : '1'
    },
    stdio: [isInputClosed ? 'ignore' : 'pipe', 'ignore', 'pipe']
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const ended = new Promise<{ status: number | null; stderr: string }>(resolve => {
    child.once('close', status => {
      resolve({ status, stderr });
    });
  });
  return {
    ended,
    pid: child.pid,
    closeInput: () => child.stdin?.end(),
    signal: (name: NodeJS.Signals) => child.kill(name)
  };
}

const ran = async () => (await read(log)).split('\n').filter(Boolean);

/** The stand-in for wayvnc's process ID, once it runs. */
const wayvncPid = () =>
  vi.waitFor(
    async () => {
      const text = await read(pidFile);
      if (text.trim() === '') throw new Error('wayvnc has not started');
      return Number(text);
    },
    { timeout: 5000, interval: 50 }
  );

/** Whether a stand-in for wayvnc still runs, whoever started it. */
const isWayvncLeft = () => spawnSync('/usr/bin/pgrep', ['-f', `sleep ${SLEEP}`]).status === 0;

beforeEach(async () => {
  await mkdir(bin, { recursive: true });
  await mkdir(runtime, { recursive: true });
  await mkdir(vncFolder, { recursive: true });
  const stubs = {
    // `id -u` is who runs the script, `id -u kiosk` the kiosk user.
    id: '#!/bin/sh\nif [ $# -eq 1 ]; then echo "$STUB_UID"; else echo 1001; fi\n',
    // setpriv becomes the program it starts, so what stands in for wayvnc has the process ID the script holds.
    setpriv: [
      '#!/bin/sh',
      'echo "setpriv $*" >> "$STUB_LOG"',
      'case "$*" in',
      '  *wayvnc*) exec sh -c "$STUB_WAYVNC" ;;',
      'esac',
      ''
    ].join('\n'),
    // Whether a wayvnc was left running, which pkill ends: STUB_LEFTOVER is its exit status, 1 for none.
    pkill: '#!/bin/sh\necho "pkill $*" >> "$STUB_LOG"\nexit "$STUB_LEFTOVER"\n',
    pgrep: '#!/bin/sh\nexit 1\n'
  };
  await Promise.all(
    Object.entries(stubs).map(async ([name, content]) => {
      await writeFile(path.join(bin, name), content);
      await chmod(path.join(bin, name), 0o755);
    })
  );
});

afterEach(async () => {
  await Promise.all(
    Array.from(
      compositors,
      server =>
        new Promise<void>(resolve => {
          server.close(() => {
            resolve();
          });
        })
    )
  );
  compositors.clear();
  await Promise.all([runtime, screenEnv, log, pidFile].map(file => rm(file, { recursive: true, force: true })));
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('kiosk-vnc', () => {
  it('refuses to run without root', async () => {
    await startKiosk();
    const { status, stderr } = await start({ uid: 1000 }).ended;
    expect(status).toBe(1);
    expect(stderr).toContain('sudo');
    expect(await ran()).toEqual([]);
  });

  it('says so when the kiosk has no Wayland socket', async () => {
    const { status, stderr } = await start().ended;
    expect(status).toBe(1);
    expect(stderr).toContain('no Wayland socket');
    expect(await ran()).toEqual([]);
  });

  it('turns the screen on as the kiosk has it, and then shows it on this machine alone', async () => {
    await startKiosk();
    await writeFile(screenEnv, 'KIOSK_SCREEN_ROTATION=90\nKIOSK_SCREEN_SCALE=1.5\nKIOSK_OTHER=$(reboot)\n');
    const vnc = start();
    await wayvncPid();
    vnc.closeInput();
    await vnc.ended;
    const session = [
      'setpriv --reuid kiosk --regid kiosk --init-groups --reset-env --',
      `env XDG_RUNTIME_DIR=${runtime} WAYLAND_DISPLAY=wayland-0`
    ].join(' ');
    expect(await ran()).toEqual([
      String.raw`pkill -u 1001 -f ^wayvnc 127\.0\.0\.1 `,
      `${session} KIOSK_SCREEN_ROTATION=90 KIOSK_SCREEN_SCALE=1.5 /usr/local/bin/kiosk-display on`,
      `${session} wayvnc 127.0.0.1 5901`
    ]);
  });

  it('shows the screen as it is when the kiosk wrote no settings for it', async () => {
    await startKiosk();
    const vnc = start();
    await wayvncPid();
    vnc.closeInput();
    expect((await vnc.ended).status).toBe(0);
    expect((await ran())[1]).toMatch(/WAYLAND_DISPLAY=wayland-0 \/usr\/local\/bin\/kiosk-display on$/);
  });

  it('ends a wayvnc an earlier session left, and says so', async () => {
    await startKiosk();
    const vnc = start({ hasLeftover: true });
    await wayvncPid();
    vnc.closeInput();
    const { status, stderr } = await vnc.ended;
    expect(status).toBe(0);
    expect(stderr).toContain('still running');
    expect((await ran())[0]).toBe(String.raw`pkill -u 1001 -f ^wayvnc 127\.0\.0\.1 `);
  });

  it('ends wayvnc when its input closes, as when the SSH session goes', async () => {
    await startKiosk();
    const vnc = start();
    await wayvncPid();
    expect(isWayvncLeft()).toBe(true);
    vnc.closeInput();
    const { status, stderr } = await vnc.ended;
    expect(status).toBe(0);
    expect(stderr).toContain('input closed');
    expect(isWayvncLeft()).toBe(false);
  });

  it.each(['SIGTERM', 'SIGHUP', 'SIGINT'] as const)('ends wayvnc when it gets %s', async signal => {
    await startKiosk();
    const vnc = start();
    await wayvncPid();
    vnc.signal(signal);
    expect((await vnc.ended).status).toBe(0);
    expect(isWayvncLeft()).toBe(false);
  });

  it('ends at once, leaving no wayvnc, when its input is closed from the start', async () => {
    await startKiosk();
    const { status } = await start({ isInputClosed: true }).ended;
    expect(status).toBe(0);
    expect(isWayvncLeft()).toBe(false);
  });

  it('fails when wayvnc ends by itself, as when the screen goes to sleep', async () => {
    await startKiosk();
    const { status, stderr } = await start({ wayvnc: 'exit 3' }).ended;
    expect(status).toBe(1);
    expect(stderr).toContain('wayvnc ended');
  });

  describe('--serve, as kiosk-wayvnc.service runs it', () => {
    const serve = ['--serve'];
    const session = [
      'setpriv --reuid kiosk --regid kiosk --init-groups --reset-env --',
      `env XDG_RUNTIME_DIR=${runtime} WAYLAND_DISPLAY=wayland-0`
    ].join(' ');

    it('turns the screen on, and becomes wayvnc on a socket of the kiosk user', async () => {
      await startKiosk();
      await writeFile(screenEnv, 'KIOSK_SCREEN_ROTATION=90\n');
      const vnc = start({ args: serve, isInputClosed: true });
      // It became wayvnc: systemd stops wayvnc itself when the last connection has gone.
      expect(await wayvncPid()).toBe(vnc.pid);
      expect(await ran()).toEqual([
        `${session} KIOSK_SCREEN_ROTATION=90 /usr/local/bin/kiosk-display on`,
        `${session} wayvnc --unix-socket --socket=${vncFolder}/control.sock ${vncFolder}/wayvnc.sock`
      ]);
      vnc.signal('SIGTERM');
      await vnc.ended;
      expect(isWayvncLeft()).toBe(false);
    });

    it('stays up with no input, and leaves the wayvnc of an SSH session alone', async () => {
      await startKiosk();
      const vnc = start({ args: serve, isInputClosed: true, hasLeftover: true });
      await wayvncPid();
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(isWayvncLeft()).toBe(true);
      expect((await ran()).some(line => line.startsWith('pkill'))).toBe(false);
      vnc.signal('SIGTERM');
      await vnc.ended;
    });

    it('takes away the socket file that a wayvnc which was killed left', async () => {
      await startKiosk();
      await writeFile(path.join(vncFolder, 'wayvnc.sock'), '');
      const vnc = start({ args: serve, isInputClosed: true });
      await wayvncPid();
      await expect(readFile(path.join(vncFolder, 'wayvnc.sock'))).rejects.toThrow('ENOENT');
      vnc.signal('SIGTERM');
      await vnc.ended;
    });

    it('fails when the kiosk is not running, which ends the connection', async () => {
      const { status, stderr } = await start({ args: serve, isInputClosed: true }).ended;
      expect(status).toBe(1);
      expect(stderr).toContain('no Wayland socket');
    });
  });

  it('refuses an argument it does not know', async () => {
    await startKiosk();
    const { status, stderr } = await start({ args: ['--listen'] }).ended;
    expect(status).toBe(2);
    expect(stderr).toContain('usage');
  });
});
