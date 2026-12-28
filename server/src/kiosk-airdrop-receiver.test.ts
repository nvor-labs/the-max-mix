// @vitest-environment node
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSettings, readSettings, receive } from './kiosk-airdrop-receiver.ts';
import type { ReceiverParts } from './kiosk-airdrop-receiver.ts';

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a made-up address of the AWDL interface
const ADDRESS = 'fe80::1';
const LINE = '{"name":"The Max Mix","id":"0123456789ab"}\n';

afterEach(() => {
  vi.useRealTimers();
});

describe('parseSettings', () => {
  it('takes a name and an ID, and nothing else', () => {
    expect(parseSettings(LINE)).toEqual({ name: 'The Max Mix', id: '0123456789ab' });
    for (const line of [
      '',
      'null',
      '{"name":"","id":"0123456789ab"}',
      `{"name":"${'x'.repeat(65)}","id":"0123456789ab"}`,
      '{"name":"A","id":"0123456789AB"}',
      '{"name":"A","id":"0123"}'
    ]) {
      expect(() => parseSettings(line)).toThrow('Not the settings');
    }
  });
});

describe('readSettings', () => {
  it('reads one line that comes in pieces, and leaves the input open', async () => {
    const input = new PassThrough();
    const reading = readSettings(input);
    input.write(LINE.slice(0, 9));
    input.write(LINE.slice(9));
    await expect(reading).resolves.toMatchObject({ id: '0123456789ab' });
    expect(input.destroyed).toBe(false);
  });

  it('refuses a line that is too long, never comes, or ends early', async () => {
    const long = new PassThrough();
    const reading = readSettings(long);
    long.write('x'.repeat(2000));
    await expect(reading).rejects.toThrow('too long');
    await expect(readSettings(new PassThrough(), 10)).rejects.toThrow('timed out');
    const ended = new PassThrough();
    const early = readSettings(ended);
    ended.end('{');
    await expect(early).rejects.toThrow('closed');
  });
});

function setup(overrides: Partial<ReceiverParts> = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => {
    // Silenced.
  });
  const input = new PassThrough();
  const events: unknown[] = [];
  const order: string[] = [];
  const drained = Promise.withResolvers<unknown>();
  const server = {
    listen: vi.fn(() => {
      order.push('listen');
      return Promise.resolve();
    }),
    drained: vi.fn(async () => {
      await drained.promise;
    }),
    close: vi.fn(() => {
      order.push('close');
    })
  };
  const responder = {
    start: vi.fn(() => {
      order.push('announce');
      return Promise.resolve();
    }),
    stop: vi.fn(() => {
      order.push('goodbye');
      return Promise.resolve();
    })
  };
  const parts: ReceiverParts = {
    address: () => ADDRESS,
    host: 'the-max-mix-4.lan',
    certificate: () => Promise.resolve({ key: 'key', cert: 'cert' }),
    server: vi.fn(() => server),
    responder: vi.fn(() => Promise.resolve(responder)),
    ...overrides
  };
  const running = receive(
    input,
    event => {
      events.push(event);
    },
    parts
  );
  return { input, events, order, drained, server, responder, parts, running };
}

describe('receive', () => {
  it('listens, announces and says so, and says goodbye when its input ends', async () => {
    const { input, events, order, drained, server, parts, running } = setup();
    input.write(LINE);
    await vi.waitFor(() => {
      expect(events).toEqual([{ event: 'listening' }]);
    });
    expect(server.listen).toHaveBeenCalledWith(8771, `${ADDRESS}%awdl0`);
    expect(parts.responder).toHaveBeenCalledWith({
      id: '0123456789ab',
      host: 'the-max-mix-4',
      address: ADDRESS,
      port: 8771
    });
    input.end();
    await vi.waitFor(() => {
      expect(server.drained).toHaveBeenCalled();
    });
    // A phone is still taking in its answer: the radio must stay until it has.
    expect(order).toEqual(['listen', 'announce']);
    drained.resolve(null);
    await expect(running).resolves.toBe('done');
    expect(order).toEqual(['listen', 'announce', 'goodbye', 'close']);
  });

  it('fails with an event when there is no AWDL interface', async () => {
    const { input, events, running } = setup({ address: () => null });
    input.write(LINE);
    await expect(running).resolves.toBe('failed');
    expect(events).toEqual([{ event: 'error', message: 'awdl0 has no link-local address' }]);
  });

  it('closes the server when it cannot announce', async () => {
    const { input, events, order, running } = setup({ responder: () => Promise.reject(new Error('port taken')) });
    input.write(LINE);
    await expect(running).resolves.toBe('failed');
    expect(events).toEqual([{ event: 'error', message: 'port taken' }]);
    expect(order).toEqual(['listen', 'close']);
  });

  it('announces nothing when its input ended while it started', async () => {
    const certificate = Promise.withResolvers<{ key: string; cert: string }>();
    const { input, events, order, running } = setup({ certificate: () => certificate.promise });
    input.end(LINE);
    await new Promise(resolve => {
      setTimeout(resolve, 10);
    });
    certificate.resolve({ key: 'key', cert: 'cert' });
    await expect(running).resolves.toBe('done');
    expect(events).toEqual([]);
    expect(order).toEqual([]);
  });
});
