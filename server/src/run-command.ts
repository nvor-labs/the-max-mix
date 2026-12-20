// Runs the fixed commands the kiosk's services call (nmcli, bluetoothctl, the first boot's tools): an argument list,
// never a shell, with a plain environment and a time limit.
import { spawn } from 'node:child_process';

const COMMAND_ENV = { LC_ALL: 'C', PATH: '/usr/sbin:/usr/bin:/sbin:/bin' };
const COMMAND_TIMEOUT_MS = 20_000;
/** How long a command that timed out has to stop before it is killed. */
const KILL_AFTER_MS = 2000;
/**
 * The most a command may print on stdout, and on stderr. The largest answer is `tailscale status --json`, a few kilobytes
 * per device in the tailnet.
 */
export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** How a command ended: 124 means it timed out, 127 that it could not start, 143 that its signal stopped it. */
export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

export type Run = (argv: string[], stdin?: string, timeoutMs?: number, signal?: AbortSignal) => Promise<Result>;

/** Runs a command without a shell, writing `stdin` to it, until it ends or `signal` aborts. Never rejects. */
export const runCommand: Run = ([file = '', ...args], stdin = '', timeoutMs = COMMAND_TIMEOUT_MS, signal) =>
  new Promise(resolve => {
    // The commands are fixed calls (nmcli, bluetoothctl and the like), found on COMMAND_ENV's PATH.
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- see above
    const child = spawn(file, args, { env: COMMAND_ENV, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = { stdout: 0, stderr: 0 };
    let ended: 'timed out' | 'printed too much' | 'stopped' | null = null;
    let killer: ReturnType<typeof setTimeout> | undefined;
    const stop = (why: NonNullable<typeof ended>) => {
      if (ended) return;
      ended = why;
      child.kill('SIGTERM');
      killer = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
    };
    const timer = setTimeout(() => {
      stop('timed out');
    }, timeoutMs);
    const onAbort = () => {
      stop('stopped');
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    const collect = (stream: 'stdout' | 'stderr', into: Buffer[]) => (chunk: Buffer) => {
      if (ended) return;
      size = { ...size, [stream]: size[stream] + chunk.byteLength };
      if (size[stream] > MAX_OUTPUT_BYTES) stop('printed too much');
      else into.push(chunk);
    };
    child.stdout.on('data', collect('stdout', stdout));
    child.stderr.on('data', collect('stderr', stderr));
    const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString('utf8');
    const finish = (result: Result) => {
      clearTimeout(timer);
      clearTimeout(killer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    child.on('error', error => {
      finish({ code: 127, stdout: text(stdout), stderr: error.message });
    });
    child.on('close', code => {
      if (ended === 'timed out') finish({ code: 124, stdout: text(stdout), stderr: ended });
      else if (ended === 'stopped') finish({ code: 143, stdout: text(stdout), stderr: ended });
      else if (ended) finish({ code: 1, stdout: text(stdout), stderr: ended });
      else finish({ code: code ?? 1, stdout: text(stdout), stderr: text(stderr) });
    });
    child.stdin.on('error', () => {
      // nmcli did not read its input (it failed first); the exit code says why.
    });
    child.stdin.end(stdin);
  });
