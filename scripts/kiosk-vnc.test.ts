// @vitest-environment node
// Runs image/rootfs/usr/local/sbin/kiosk-vnc with stand-ins for id, setpriv, pkill, pgrep and ip, so that it "is root",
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
/** What setpriv and pkill were asked to do, a command on each line. */
const log = path.join(folder, 'ran');
/** The process ID of what stands in for wayvnc, once it has started. */
const pidFile = path.join(folder, 'wayvnc.pid');
/** How long the stand-in sleeps: a number no other process sleeps for, to find it by. */
const SLEEP = `30.0${process.pid}`;
const STAYS_UP = `echo $$ > ${JSON.stringify(pidFile)}; exec sleep ${SLEEP}`;

/** What stands in for Cage, for each test to close. */
const compositors = new Set<Server>();

/** A Wayland socket, as Cage makes it in the kiosk user's runtime folder. */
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
  /** What `ip -o addr show dev tailscale0 scope global` prints: nothing on a Pi that is on no tailnet. */
  tailnet?: string;
}

/** Starts the script. `closeInput` is what the SSH session does when it goes. */
function start({ uid = 0, wayvnc = STAYS_UP, isInputClosed = false, hasLeftover = false, tailnet = '' }: Options = {}) {
  const child = spawn('/bin/bash', [SCRIPT], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      KIOSK_RUNTIME_DIR: runtime,
      KIOSK_SCREEN_ENV: screenEnv,
      STUB_UID: String(uid),
      STUB_LOG: log,
      STUB_WAYVNC: wayvnc,
      STUB_LEFTOVER: hasLeftover ? '0' : '1',
      STUB_TAILNET: tailnet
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
  return { ended, closeInput: () => child.stdin?.end(), signal: (name: NodeJS.Signals) => child.kill(name) };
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
    pgrep: '#!/bin/sh\nexit 1\n',
    // The Pi's addresses on the tailnet, as `ip -o` prints them, and its failure when there is no such interface.
    ip: '#!/bin/sh\n[ -n "$STUB_TAILNET" ] || exit 1\nprintf \'%s\\n\' "$STUB_TAILNET"\n'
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
      'pkill -u 1001 -x wayvnc',
      `${session} KIOSK_SCREEN_ROTATION=90 KIOSK_SCREEN_SCALE=1.5 /usr/local/bin/kiosk-display on`,
      `${session} wayvnc 127.0.0.1 5900`
    ]);
  });

  it('says that it shows the screen on this machine alone when the Pi is on no tailnet', async () => {
    await startKiosk();
    const vnc = start();
    await wayvncPid();
    vnc.closeInput();
    const { stderr } = await vnc.ended;
    expect(stderr).toContain('on 127.0.0.1:5900 alone');
    expect((await ran()).at(-1)).toMatch(/ wayvnc 127\.0\.0\.1 5900$/);
  });

  it('shows the screen on the tailnet too, on each address the Pi has there', async () => {
    await startKiosk();
    const tailnet = [
      String.raw`3: tailscale0    inet 100.101.102.103/32 scope global tailscale0\       valid_lft forever preferred_lft forever`,
      String.raw`3: tailscale0    inet6 fd7a:115c:a1e0::1234/128 scope global \       valid_lft forever preferred_lft forever`
    ].join('\n');
    const vnc = start({ tailnet });
    await wayvncPid();
    vnc.closeInput();
    const { status, stderr } = await vnc.ended;
    expect(status).toBe(0);
    expect(stderr).toContain('100.101.102.103:5900');
    expect((await ran()).at(-1)).toMatch(
      / wayvnc 127\.0\.0\.1:5900 100\.101\.102\.103:5900 \[fd7a:115c:a1e0::1234\]:5900$/
    );
  });

  it('takes nothing but an address from what the tailnet interface says', async () => {
    await startKiosk();
    const vnc = start({
      tailnet: '3: tailscale0    inet $(reboot)/32 scope global\n3: tailscale0    inet6 ;reboot/128'
    });
    await wayvncPid();
    vnc.closeInput();
    expect((await vnc.ended).status).toBe(0);
    expect((await ran()).at(-1)).toMatch(/ wayvnc 127\.0\.0\.1 5900$/);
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
    expect((await ran())[0]).toBe('pkill -u 1001 -x wayvnc');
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
});
