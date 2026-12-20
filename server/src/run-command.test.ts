// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { MAX_OUTPUT_BYTES, runCommand } from './run-command.ts';

describe('runCommand', () => {
  it('passes stdin and collects the output', async () => {
    await expect(runCommand(['cat'], 'hello')).resolves.toEqual({ code: 0, stdout: 'hello', stderr: '' });
  });

  it('reports a program that is not there', async () => {
    expect((await runCommand(['no-such-program-here'])).code).toBe(127);
  });

  it('times out, and kills a command that ignores being asked to stop', async () => {
    const started = Date.now();
    const result = await runCommand(['sh', '-c', "trap '' TERM; exec sleep 30"], '', 200);
    expect(result).toEqual({ code: 124, stdout: '', stderr: 'timed out' });
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 15_000);

  it('stops a command when its signal aborts, before or after it started', async () => {
    const stopped = { code: 143, stdout: '', stderr: 'stopped' };
    const controller = new AbortController();
    const running = runCommand(['sleep', '30'], '', 10_000, controller.signal);
    controller.abort();
    await expect(running).resolves.toEqual(stopped);
    await expect(runCommand(['sleep', '30'], '', 10_000, controller.signal)).resolves.toEqual(stopped);
  });

  it('stops a command that prints more than it may', async () => {
    const result = await runCommand(['yes'], '', 10_000);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('printed too much');
    expect(result.stdout.length).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
  }, 15_000);
});
