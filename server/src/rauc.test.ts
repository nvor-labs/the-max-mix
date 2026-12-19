// @vitest-environment node
/* eslint-disable unicorn/prefer-event-target -- dbus-native's connection is an EventEmitter, so the stand-in is one. */
import { EventEmitter } from 'node:events';
import type { MessageBus } from 'dbus-native';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { INSTALL_TIMEOUT_MS, inspectedVersion, raucOverDbus, toProgress, toSlot } from './rauc.ts';
import type { Progress } from './rauc.ts';

interface Call {
  interface: string | undefined;
  member: string | undefined;
  body: unknown[] | undefined;
}

/**
 * RAUC on a fake system bus: `completed` is the code its Completed signal sends after an install, or null when it never
 * sends one.
 */
function fakeRauc(completed: number | null = 0) {
  const calls: Call[] = [];
  const handlers: Record<string, (...args: unknown[]) => void> = {};
  const removed: string[] = [];
  const properties: Record<string, unknown> = {
    // As RAUC gives it with no rauc.slot= on the kernel command line.
    BootSlot: '/dev/mmcblk0p4',
    Operation: 'idle',
    LastError: 'Failed to download bundle: 404'
  };
  const connection = new EventEmitter();
  const bus = {
    name: ':1.42',
    connection,
    invoke: (message: { interface?: string; member?: string; body?: unknown[] }) => {
      calls.push({ interface: message.interface, member: message.member, body: message.body });
      switch (message.member) {
        case 'Get': {
          return Promise.resolve(properties[String(message.body?.[1])]);
        }
        case 'GetSlotStatus': {
          return Promise.resolve([
            ['rootfs.0', { class: 'rootfs', bootname: 'a', state: 'booted' }],
            ['rootfs.1', { class: 'rootfs', bootname: 'b', state: 'inactive', 'bundle.version': 'v2+bbb' }]
          ]);
        }
        case 'InspectBundle': {
          return Promise.resolve({ update: { compatible: 'the-max-mix-pi', version: 'v3+ccc' } });
        }
        case 'InstallBundle': {
          setImmediate(() => {
            handlers['PropertiesChanged']?.('de.pengutronix.rauc.Installer', { Progress: [40, 'Copying image', 1] });
            handlers['PropertiesChanged']?.('de.pengutronix.rauc.Installer', { Operation: 'installing' });
            if (completed !== null) handlers['Completed']?.(completed);
          });
          return Promise.resolve();
        }
        default: {
          return Promise.resolve(['a', 'marked']);
        }
      }
    },
    proxy: () =>
      Promise.resolve({
        $watch: (signal: string, handler: (...args: unknown[]) => void) => {
          handlers[signal] = handler;
          return Promise.resolve({
            remove: () => {
              removed.push(signal);
              return Promise.resolve();
            }
          });
        }
      }),
    close: () => Promise.resolve()
  };
  return { bus: bus as unknown as MessageBus, calls, removed, connection, handlers };
}

describe('raucOverDbus', () => {
  it('reads the booted slot, the slots and a bundle’s version', async () => {
    const { bus, calls } = fakeRauc();
    const rauc = await raucOverDbus(bus);
    await expect(rauc.bootSlot()).resolves.toBe('a');
    await expect(rauc.operation()).resolves.toBe('idle');
    await expect(rauc.slots()).resolves.toEqual([
      { name: 'rootfs.0', class: 'rootfs', bootname: 'a', state: 'booted', bundleVersion: null },
      { name: 'rootfs.1', class: 'rootfs', bootname: 'b', state: 'inactive', bundleVersion: 'v2+bbb' }
    ]);
    await expect(rauc.inspect('https://example.test/b.raucb')).resolves.toBe('v3+ccc');
    expect(calls.at(-1)).toEqual({
      interface: 'de.pengutronix.rauc.Installer',
      member: 'InspectBundle',
      body: ['https://example.test/b.raucb', {}]
    });
  });

  it('installs with its progress, and stops listening afterwards', async () => {
    const { bus, removed } = fakeRauc();
    const rauc = await raucOverDbus(bus);
    const progress: Progress[] = [];
    await rauc.install('https://example.test/b.raucb', step => {
      progress.push(step);
    });
    expect(progress).toEqual([{ percent: 40, message: 'Copying image' }]);
    expect(removed.toSorted((a, b) => a.localeCompare(b))).toEqual([
      'Completed',
      'NameOwnerChanged',
      'PropertiesChanged'
    ]);
  });

  it('rejects with RAUC’s own error when the install fails', async () => {
    const rauc = await raucOverDbus(fakeRauc(1).bus);
    await expect(rauc.install('https://example.test/b.raucb', vi.fn())).rejects.toThrow(
      'Failed to download bundle: 404'
    );
  });

  it('gives up on an install that RAUC never finishes, and stops listening', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { bus, removed, connection } = fakeRauc(null);
    const rauc = await raucOverDbus(bus);
    const installing = rauc.install('https://example.test/b.raucb', vi.fn());
    // Handled from the start, so it is not an unhandled rejection while the clock runs; checked below.
    void installing.catch(vi.fn());
    await vi.advanceTimersByTimeAsync(INSTALL_TIMEOUT_MS - 1000);
    expect(removed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(installing).rejects.toThrow('RAUC did not finish the install in 40 minutes.');
    expect(removed).toHaveLength(3);
    expect(connection.listenerCount('close')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up on an install when the system bus goes away', async () => {
    const { bus, connection } = fakeRauc(null);
    const rauc = await raucOverDbus(bus);
    const installing = rauc.install('https://example.test/b.raucb', vi.fn());
    await new Promise(resolve => setImmediate(resolve));
    connection.emit('close', new Error('read ECONNRESET'));
    await expect(installing).rejects.toThrow('The system bus closed during the install: read ECONNRESET');
    expect(connection.listenerCount('close')).toBe(0);
  });

  it('gives up on an install at once when RAUC leaves the bus, and not when it is started or another service leaves', async () => {
    const { bus, connection, handlers, removed } = fakeRauc(null);
    const rauc = await raucOverDbus(bus);
    let isSettled = false;
    const installing = rauc.install('https://example.test/b.raucb', vi.fn());
    const settle = () => {
      isSettled = true;
    };
    void installing.catch(vi.fn()).finally(settle);
    await new Promise(resolve => setImmediate(resolve));
    handlers['NameOwnerChanged']?.('de.pengutronix.rauc', '', ':1.7');
    handlers['NameOwnerChanged']?.('org.bluez', ':1.3', '');
    await new Promise(resolve => setImmediate(resolve));
    expect(isSettled).toBe(false);
    handlers['NameOwnerChanged']?.('de.pengutronix.rauc', ':1.7', '');
    await expect(installing).rejects.toThrow('RAUC stopped during the install.');
    expect(removed).toHaveLength(3);
    expect(connection.listenerCount('close')).toBe(0);
  });

  it('fails with the bus’s own error when it goes away before the install has started', async () => {
    const { bus, connection } = fakeRauc();
    const rauc = await raucOverDbus(bus);
    bus.invoke = () => {
      connection.emit('close');
      return Promise.reject(new Error('The connection closed.'));
    };
    await expect(rauc.install('https://example.test/b.raucb', vi.fn())).rejects.toThrow('The connection closed.');
  });

  it('marks slots', async () => {
    const { bus, calls } = fakeRauc();
    await (await raucOverDbus(bus)).mark('good', 'booted');
    expect(calls.at(-1)).toEqual({
      interface: 'de.pengutronix.rauc.Installer',
      member: 'Mark',
      body: ['good', 'booted']
    });
  });
});

describe('RAUC’s values', () => {
  it('reads slots, versions and progress in either shape, and ignores the rest', () => {
    expect(toSlot('boot.1', { state: 'inactive' })).toEqual({
      name: 'boot.1',
      class: 'boot',
      bootname: null,
      state: 'inactive',
      bundleVersion: null
    });
    expect(inspectedVersion({ version: 'v1+aaa' })).toBe('v1+aaa');
    expect(inspectedVersion({ update: {} })).toBeNull();
    expect(toProgress([100, 'Installing done.', 1])).toEqual({ percent: 100, message: 'Installing done.' });
    expect(toProgress('nope')).toBeNull();
  });
});
