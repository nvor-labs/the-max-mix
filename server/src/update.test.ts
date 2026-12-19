// @vitest-environment node
/* eslint-disable unicorn/prefer-event-target -- A child process is an EventEmitter, so the stand-in is one. */
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { INSTALL_TIMEOUT_MS } from './rauc.ts';
import { runUpdate, stopFollowers } from './update.ts';
import type { UpdateIO, UpdateMessage } from './update.ts';

/** A stand-in for a child process: the test decides what it prints and when it exits. */
class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed: string[] = [];
  kill(signal: string) {
    this.killed.push(signal);
    // journalctl exits when it is signalled.
    queueMicrotask(() => this.emit('exit', null, signal));
    return true;
  }
  print(text: string) {
    this.stdout.emit('data', Buffer.from(text));
  }
  exit(code: number) {
    this.emit('exit', code, null);
  }
}

interface Spawned {
  file: string;
  args: string[];
  child: FakeChild;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

/** `show` is what `systemctl show` says of the unit once it has run. */
function harness(show = 'Result=success\nExecMainStatus=0\n') {
  const spawned: Spawned[] = [];
  const order: string[] = [];
  const io: UpdateIO = {
    spawn: (file, args) => {
      const child = new FakeChild();
      spawned.push({ file, args, child });
      order.push(`${file.split('/').at(-1)} ${args.join(' ')}`.trim());
      if (args[0] === 'show') {
        queueMicrotask(() => {
          child.print(show);
          child.emit('close', 0, null);
        });
      }
      return child as unknown as ChildProcess;
    },
    now: () => 1_700_000_000_500,
    sleep: () => Promise.resolve()
  };
  const messages: UpdateMessage[] = [];
  const send = (message: UpdateMessage) => {
    messages.push(message);
  };
  const journalFor = (unit: string) => spawned.find(s => s.file.endsWith('journalctl') && s.args.includes(unit));
  const systemctlFor = (unit: string) => spawned.find(s => s.file.endsWith('systemctl') && s.args.includes(unit));
  return { io, spawned, order, messages, send, journalFor, systemctlFor };
}

afterEach(() => {
  stopFollowers();
});

describe('runUpdate', () => {
  it('runs kiosk-update.service while its journal streams, and says what waits for a restart', async () => {
    const h = harness();
    const finished = runUpdate(h.send, new AbortController().signal, () => Promise.resolve('v1.0.1+bbb'), h.io);
    await tick();
    expect(h.order).toEqual([
      'journalctl --unit kiosk-update.service --follow --since=@1700000000 --output short-iso --no-hostname --no-pager',
      'systemctl start kiosk-update.service'
    ]);
    h.journalFor('kiosk-update.service')?.child.print('… kiosk-update[1]: Update progress: 40% Copying image\n');
    h.systemctlFor('kiosk-update.service')?.child.exit(0);
    await finished;
    expect(h.messages).toEqual([
      { type: 'status', state: 'installing' },
      { type: 'log', line: '… kiosk-update[1]: Update progress: 40% Copying image' },
      { type: 'status', state: 'installed', message: 'v1.0.1+bbb' }
    ]);
  });

  it('is done when nothing newer was installed, and reports a failed unit', async () => {
    const h = harness();
    const finished = runUpdate(h.send, new AbortController().signal, () => Promise.resolve(null), h.io);
    await tick();
    h.systemctlFor('kiosk-update.service')?.child.exit(0);
    await finished;
    expect(h.messages.at(-1)).toEqual({ type: 'status', state: 'done' });

    const failing = harness('Result=exit-code\nExecMainStatus=1\n');
    const failed = runUpdate(failing.send, new AbortController().signal, () => Promise.resolve(null), failing.io);
    await tick();
    failing.systemctlFor('kiosk-update.service')?.child.exit(1);
    await failed;
    expect(failing.messages.at(-1)).toEqual({
      type: 'status',
      state: 'failed',
      message: 'The update ended with status 1.'
    });
  });

  it.each([
    ['the updater could not reach the channel', 1, 'Result=exit-code\nExecMainStatus=75\n'],
    ['the unit was skipped for want of a network', 0, 'Result=exec-condition\nExecMainStatus=0\n']
  ])('says it could not check when %s', async (_why, code, show) => {
    const h = harness(show);
    const finished = runUpdate(h.send, new AbortController().signal, () => Promise.resolve(null), h.io);
    await tick();
    h.systemctlFor('kiosk-update.service')?.child.exit(code);
    await finished;
    expect(h.order.at(-1)).toBe('systemctl show kiosk-update.service --property=Result,ExecMainStatus');
    expect(h.messages.at(-1)).toEqual({ type: 'status', state: 'unreachable' });
  });

  it('says what waits for a restart even when the unit was skipped', async () => {
    const h = harness('Result=exec-condition\nExecMainStatus=0\n');
    const finished = runUpdate(h.send, new AbortController().signal, () => Promise.resolve('v1.0.1+bbb'), h.io);
    await tick();
    h.systemctlFor('kiosk-update.service')?.child.exit(0);
    await finished;
    expect(h.messages.at(-1)).toEqual({ type: 'status', state: 'installed', message: 'v1.0.1+bbb' });
  });

  it('shows journalctl’s own complaints (such as no permission to read the journal) as errors', async () => {
    const h = harness();
    const finished = runUpdate(h.send, new AbortController().signal, () => Promise.resolve(null), h.io);
    await tick();
    h.journalFor('kiosk-update.service')?.child.stderr.emit(
      'data',
      Buffer.from('No journal files were opened due to insufficient permissions.\n')
    );
    h.journalFor('kiosk-update.service')?.child.emit('error', new Error('spawn failed'));
    h.systemctlFor('kiosk-update.service')?.child.exit(0);
    await finished;
    expect(h.messages).toContainEqual({
      type: 'error',
      line: 'No journal files were opened due to insufficient permissions.'
    });
    expect(h.messages).toContainEqual({ type: 'error', line: 'journalctl: spawn failed' });
  });

  it('streams for as long as an install may take, and stops by itself after kiosk-update.service’s own limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const h = harness();
    const finished = runUpdate(h.send, new AbortController().signal, () => Promise.resolve('v1.0.1+bbb'), h.io);
    await tick();
    const journal = h.journalFor('kiosk-update.service')?.child;
    await vi.advanceTimersByTimeAsync(INSTALL_TIMEOUT_MS + 60_000);
    expect(journal?.killed).toEqual([]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(journal?.killed).toEqual(['SIGTERM']);
    h.systemctlFor('kiosk-update.service')?.child.exit(0);
    await finished;
    expect(h.messages).toEqual([{ type: 'status', state: 'installing' }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops the follower when the app goes away, and sends nothing more', async () => {
    const h = harness();
    const controller = new AbortController();
    const finished = runUpdate(h.send, controller.signal, () => Promise.resolve('v1.0.1+bbb'), h.io);
    await tick();
    const journal = h.journalFor('kiosk-update.service')?.child;
    controller.abort();
    await tick();
    expect(journal?.killed).toEqual(['SIGTERM']);
    // The unit goes on by itself; once it ends nothing more is sent.
    const sent = h.messages.length;
    h.systemctlFor('kiosk-update.service')?.child.exit(0);
    await finished;
    expect(h.messages).toHaveLength(sent);
  });

  it('kills a follower that ignores SIGTERM, and every follower when the service stops', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      const stubborn = new FakeChild();
      stubborn.kill = (signal: string) => {
        stubborn.killed.push(signal);
        if (signal === 'SIGKILL') queueMicrotask(() => stubborn.emit('exit', null, signal));
        return true;
      };
      const spawn = h.io.spawn;
      h.io.spawn = (file, args) =>
        file.endsWith('journalctl') ? (stubborn as unknown as ChildProcess) : spawn(file, args);
      const finished = runUpdate(h.send, new AbortController().signal, () => Promise.resolve(null), h.io);
      await vi.advanceTimersByTimeAsync(0);
      h.systemctlFor('kiosk-update.service')?.child.exit(0);
      await vi.advanceTimersByTimeAsync(2500);
      await finished;
      expect(stubborn.killed).toEqual(['SIGTERM', 'SIGKILL']);
    } finally {
      vi.useRealTimers();
    }

    const h = harness();
    void runUpdate(h.send, new AbortController().signal, () => Promise.resolve(null), h.io);
    await tick();
    const journal = h.journalFor('kiosk-update.service')?.child;
    stopFollowers();
    expect(journal?.killed).toEqual(['SIGKILL']);
  });
});
