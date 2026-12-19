// The app's Check for updates: run kiosk-update.service, the timers' own path, while its journal lines, RAUC's progress among them,
// are sent to the app (through the WebSocket in update-socket.ts) as they are written. The journal is followed with a
// journalctl child process, which is always stopped again: when the unit ends, when the app goes away, after a time
// limit, and when this service stops.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { parseEnv, UNREACHABLE_STATUS } from './image-update.ts';

/** What the app is sent, as JSON text frames. */
export type UpdateMessage =
  | { type: 'log' | 'error'; line: string }
  | {
      type: 'status';
      state: 'installing' | 'installed' | 'done' | 'unreachable' | 'failed';
      message?: string;
    };

export type Send = (message: UpdateMessage) => void;

const JOURNALCTL = '/usr/bin/journalctl';
const SYSTEMCTL = '/usr/bin/systemctl';
/** journald hands a unit's last lines over a moment after the unit exits, so a follower is stopped a little later. */
const DRAIN_MS = 500;
const KILL_GRACE_MS = 2000;
/** kiosk-update.service's TimeoutStartSec: the whole run, an install (INSTALL_TIMEOUT_MS) and the check before it. */
const OVERALL_MS = 45 * 60_000;

/** What an update needs from the machine; tests pass fakes. */
export interface UpdateIO {
  spawn: (file: string, args: string[]) => ChildProcess;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const defaultIO: UpdateIO = {
  spawn: (file, args) =>
    // The callers pass the absolute paths above and fixed arguments: no shell, nothing from a request.
    spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' } }),
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
};

// Every journalctl this service has running, so that they can all be stopped when it ends.
const live = new Set<ChildProcess>();

/** Stops every journalctl still running. Safe in a process 'exit' handler: it only signals. */
export function stopFollowers(): void {
  for (const child of live) child.kill('SIGKILL');
  live.clear();
}

/** Turns chunks of output into whole lines. */
function lineBuffer(emit: (line: string) => void) {
  let rest = '';
  return {
    push(chunk: Buffer | string) {
      rest += chunk.toString();
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.trim() !== '') emit(line);
    },
    flush() {
      if (rest.trim() !== '') emit(rest);
      rest = '';
    }
  };
}

/** Starts a journalctl that follows `unit` from `since` (epoch seconds, so lines written before it started are kept). */
function follow(io: UpdateIO, send: Send, unit: string, since: number) {
  const child = io.spawn(JOURNALCTL, [
    '--unit',
    unit,
    '--follow',
    `--since=@${since}`,
    '--output',
    'short-iso',
    '--no-hostname',
    '--no-pager'
  ]);
  live.add(child);
  const lines = lineBuffer(line => {
    send({ type: 'log', line });
  });
  const problems = lineBuffer(line => {
    send({ type: 'error', line });
  });
  child.stdout?.on('data', (chunk: Buffer) => {
    lines.push(chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    problems.push(chunk);
  });
  let isExited = false;
  const gone = new Promise<void>(resolve => {
    const done = () => {
      isExited = true;
      live.delete(child);
      resolve();
    };
    child.on('exit', done);
    child.on('error', (error: Error) => {
      send({ type: 'error', line: `journalctl: ${error.message}` });
      done();
    });
  });
  return {
    /** Stops the follower; `shouldDrain` waits a moment first for the last lines. Resolves once it has exited. */
    async stop(shouldDrain: boolean) {
      if (shouldDrain) await io.sleep(DRAIN_MS);
      if (!isExited) {
        child.kill('SIGTERM');
        const hard = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
        await gone;
        clearTimeout(hard);
      }
      lines.flush();
      problems.flush();
    }
  };
}

/** Runs systemctl to its end; resolves to its exit status (null when it could not run, or was killed). */
function systemctl(io: UpdateIO, args: string[]): Promise<number | null> {
  return new Promise(resolve => {
    const child = io.spawn(SYSTEMCTL, args);
    child.on('error', () => {
      resolve(null);
    });
    child.on('exit', code => {
      resolve(code);
    });
  });
}

/**
 * Whether the unit's last run could not check: the updater did not reach the channel, or the unit was skipped because
 * the Pi has no network (its ExecCondition), which systemctl start counts as a success. `systemctl start` only says
 * whether it failed, so the unit is asked.
 */
function wasUnreachable(io: UpdateIO): Promise<boolean> {
  return new Promise(resolve => {
    const child = io.spawn(SYSTEMCTL, ['show', 'kiosk-update.service', '--property=Result,ExecMainStatus']);
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('error', () => {
      resolve(false);
    });
    child.on('close', () => {
      const { Result: result, ExecMainStatus: status } = parseEnv(output);
      resolve(result === 'exec-condition' || (result === 'exit-code' && status === String(UNREACHABLE_STATUS)));
    });
  });
}

/**
 * Runs kiosk-update.service (check, then install anything newer in the background and offer the restart into it) while
 * its journal goes to the app, RAUC's progress lines among them. `installed` says what waits for the restart afterwards.
 * `signal` aborts the streaming (the app went away): the unit goes on by itself.
 */
export async function runUpdate(
  send: Send,
  signal: AbortSignal,
  installed: () => Promise<string | null>,
  io: UpdateIO = defaultIO
): Promise<void> {
  const limit = new AbortController();
  const limitTimer = setTimeout(() => {
    limit.abort();
  }, OVERALL_MS);
  const stopped = AbortSignal.any([signal, limit.signal]);
  const follower = follow(io, send, 'kiosk-update.service', Math.floor(io.now() / 1000));
  const onAbort = () => void follower.stop(false);
  stopped.addEventListener('abort', onAbort);
  try {
    send({ type: 'status', state: 'installing' });
    const code = await systemctl(io, ['start', 'kiosk-update.service']);
    await follower.stop(!stopped.aborted);
    if (stopped.aborted) return;
    const isUnreachable = await wasUnreachable(io);
    if (code !== 0 && !isUnreachable) {
      send({ type: 'status', state: 'failed', message: `The update ended with status ${code ?? 'unknown'}.` });
      return;
    }
    const version = await installed();
    if (version === null) send({ type: 'status', state: isUnreachable ? 'unreachable' : 'done' });
    else send({ type: 'status', state: 'installed', message: version });
  } finally {
    clearTimeout(limitTimer);
    stopped.removeEventListener('abort', onAbort);
    await follower.stop(false);
  }
}
