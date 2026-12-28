// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Result, Run } from './run-command.ts';
import { backendState, parseBackendState, tailscaleNodeId, tailscaleState } from './tailscale.ts';

const ok = (stdout: string): Result => ({ code: 0, stdout, stderr: '' });
const ACTIVE = ok('active\n');
const NOT_RUNNING: Result = { code: 1, stdout: '', stderr: 'failed to connect to local tailscaled' };
const status = (state: string) => JSON.stringify({ Version: '1.80.0', BackendState: state, Self: { Online: false } });

/** Tailscale's status with the Pi's own node `id` in it. */
const self = (state: string, id: unknown) => JSON.stringify({ BackendState: state, Self: { ID: id } });

/** systemctl answers `active`, tailscale prints `json` (or fails with none). */
const pi =
  (active: Result, json: string | null): Run =>
  argv => {
    if (argv[0] === '/usr/bin/systemctl') return Promise.resolve(active);
    return Promise.resolve(json === null ? NOT_RUNNING : ok(json));
  };

describe('parseBackendState', () => {
  it('reads the state, and nothing from anything else', () => {
    expect(parseBackendState(status('NeedsLogin'))).toBe('NeedsLogin');
    expect(parseBackendState('{}')).toBeNull();
    expect(parseBackendState('{"BackendState": 7}')).toBeNull();
    expect(parseBackendState('null')).toBeNull();
    expect(parseBackendState('')).toBeNull();
  });
});

describe('backendState', () => {
  it('asks tailscale for its status as JSON', async () => {
    const calls: string[][] = [];
    const run: Run = argv => {
      calls.push(argv);
      return Promise.resolve(ok(status('Running')));
    };
    await expect(backendState(run)).resolves.toBe('Running');
    expect(calls).toEqual([['/usr/bin/tailscale', 'status', '--json']]);
  });

  it('is null when the command fails', async () => {
    const run = pi(ACTIVE, null);
    await expect(backendState(run)).resolves.toBeNull();
  });
});

describe('tailscaleNodeId', () => {
  it.each(['Running', 'NeedsMachineAuth'])('is the node the Pi is on while Tailscale is %s', async state => {
    const run = pi(ACTIVE, self(state, 'nExample4CNTRL'));
    await expect(tailscaleNodeId(run)).resolves.toBe('nExample4CNTRL');
  });

  it('is null while the Pi is on none, or Tailscale would not say', async () => {
    // A node the Pi was on before it was logged out is not the one it is on.
    for (const json of [
      self('NeedsLogin', 'nExample4CNTRL'),
      self('Running', ''),
      self('Running', undefined),
      '{}',
      null
    ]) {
      const run = pi(ACTIVE, json);
      // eslint-disable-next-line no-await-in-loop
      await expect(tailscaleNodeId(run)).resolves.toBeNull();
    }
  });
});

describe('tailscaleState', () => {
  it.each([
    ['NeedsLogin', 'not-joined'],
    ['NeedsMachineAuth', 'waiting'],
    ['Running', 'joined'],
    ['Stopped', 'unknown'],
    ['Starting', 'unknown'],
    ['NoState', 'unknown']
  ])('reports %s as %s', async (backend, state) => {
    const run = pi(ACTIVE, status(backend));
    await expect(tailscaleState(run)).resolves.toBe(state);
  });

  it('is off while tailscaled does not run', async () => {
    const run = pi({ code: 3, stdout: 'inactive\n', stderr: '' }, null);
    await expect(tailscaleState(run)).resolves.toBe('off');
  });

  it('is unknown when the status cannot be read, or there is no systemctl to ask', async () => {
    const unread = pi(ACTIVE, null);
    await expect(tailscaleState(unread)).resolves.toBe('unknown');
    const elsewhere = pi({ code: 127, stdout: '', stderr: 'spawn ENOENT' }, null);
    await expect(tailscaleState(elsewhere)).resolves.toBe('unknown');
  });
});
