// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Airdrop, airdropId, AirdropUnavailable, connectReceiver, endHotspot, shareRadio } from './airdrop.ts';
import type { AirdropOptions, ReceiverHandlers } from './airdrop.ts';
import { jpegBytes, pngBytes, silence } from './fixtures.ts';
import type { HotspotStatus } from './hotspot.ts';

const NAME = 'The Max Mix';
const MACHINE = '0123456789abcdef0123456789abcdef';
const MINUTE = 60_000;

/** A receiver's end of a connection, as the tests play it. */
interface Fake extends ReceiverHandlers {
  sent: string[];
  isEnded: boolean;
}

function setup(overrides: Partial<AirdropOptions> = {}) {
  const connections: Fake[] = [];
  const airdrop = new Airdrop({
    name: NAME,
    machineId: () => `${MACHINE}\n`,
    exists: () => true,
    release: '6.12.47-v8',
    connect: handlers => {
      const fake: Fake = { ...handlers, sent: [], isEnded: false };
      connections.push(fake);
      return {
        send: line => {
          fake.sent.push(line);
        },
        end: () => {
          fake.isEnded = true;
        }
      };
    },
    takeRadio: () => Promise.resolve(),
    isWifiReady: () => Promise.resolve(true),
    ...overrides
  });
  const last = () => {
    const connection = connections.at(-1);
    if (!connection) throw new Error('nothing connected');
    return connection;
  };
  return {
    airdrop,
    connections,
    last,
    says: (event: unknown) => {
      last().onLine(JSON.stringify(event));
    }
  };
}

/** Starts, and gets as far as the first connection. */
async function started(overrides: Partial<AirdropOptions> = {}) {
  const parts = setup(overrides);
  parts.airdrop.start();
  await vi.advanceTimersByTimeAsync(0);
  return parts;
}

const noMachineId = () => {
  throw new Error('ENOENT');
};

const picture = (bytes = pngBytes()) => ({ event: 'picture', type: 'png', data: bytes.toString('base64') });

beforeEach(() => {
  vi.useFakeTimers();
  silence('info', 'warn');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Airdrop', () => {
  it('is available with its socket and a driver for this kernel, which it looks for as it is made', () => {
    const looked: string[] = [];
    const has = (missing: string) => (file: string) => {
      looked.push(file);
      return !file.includes(missing);
    };
    const { airdrop } = setup({ exists: has('nothing') });
    expect(airdrop.status()).toEqual({ available: true, state: 'idle', name: NAME });
    expect(looked).toEqual(['/run/kiosk-airdrop.sock', '/usr/local/lib/the-max-mix/airdrop/6.12.47-v8/brcmfmac.ko']);
    airdrop.status();
    expect(looked).toHaveLength(2);
    expect(setup({ exists: has('.sock') }).airdrop.status()).toEqual({ available: false, state: 'idle' });
    const without = setup({ exists: has('.ko') });
    expect(() => without.airdrop.start()).toThrow(AirdropUnavailable);
    expect(without.connections).toHaveLength(0);
  });

  it('is not available on a machine with no ID', () => {
    expect(setup({ machineId: noMachineId }).airdrop.status().available).toBe(false);
  });

  it('gives the receiver its name and an ID that stays the same, and waits once it listens', async () => {
    const { airdrop, last, says } = await started();
    expect(airdrop.status()).toEqual({ available: true, state: 'starting', name: NAME });
    const id = airdropId(MACHINE);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(last().sent).toEqual([JSON.stringify({ name: NAME, id })]);
    says({ event: 'listening' });
    expect(airdrop.status().state).toBe('waiting');
  });

  it('makes the ID from the start of the SHA-256 of the machine ID', () => {
    // printf 'airdrop:0123456789abcdef0123456789abcdef' | sha256sum
    expect(airdropId(MACHINE)).toBe('30eb9bec832a');
  });

  it('starts once, however often it is asked', async () => {
    const { airdrop, connections, says } = await started();
    says({ event: 'listening' });
    expect(airdrop.start().state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(0);
    expect(connections).toHaveLength(1);
  });

  it('frees the radio before it connects', async () => {
    const free = Promise.withResolvers<unknown>();
    const { airdrop, connections } = await started({
      takeRadio: async () => {
        await free.promise;
      }
    });
    expect(connections).toHaveLength(0);
    expect(airdrop.status().state).toBe('starting');
    free.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(connections).toHaveLength(1);
  });

  it('connects no more when it was stopped before the radio was free', async () => {
    const free = Promise.withResolvers<unknown>();
    const { airdrop, connections } = await started({
      takeRadio: async () => {
        await free.promise;
      }
    });
    airdrop.stop();
    free.resolve(null);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(connections).toHaveLength(0);
    expect(airdrop.status().state).toBe('idle');
  });

  it('keeps the picture, and closes the connection', async () => {
    const { airdrop, last, says } = await started();
    says({ event: 'listening' });
    expect(airdrop.picture()).toBeNull();
    says({ event: 'receiving' });
    says({ event: 'declined', reason: 'count' });
    expect(airdrop.status().state).toBe('waiting');
    says(picture());
    expect(airdrop.status().state).toBe('received');
    expect(airdrop.picture()).toEqual({ type: 'png', bytes: pngBytes() });
    expect(last().isEnded).toBe(true);
    last().onClose();
    await vi.advanceTimersByTimeAsync(2000);
    expect(airdrop.status().state).toBe('received');
  });

  it('goes by the picture’s own bytes, not by what it is called', async () => {
    const { airdrop, says } = await started();
    says(picture(jpegBytes()));
    expect(airdrop.picture()?.type).toBe('jpeg');
  });

  it('forgets the picture after five minutes, when it is stopped, and when it starts again', async () => {
    const { airdrop, says, last } = await started();
    says(picture());
    last().onClose();
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(airdrop.picture()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(airdrop.picture()).toBeNull();
    expect(airdrop.status().state).toBe('idle');

    airdrop.start();
    await vi.advanceTimersByTimeAsync(0);
    says(picture());
    last().onClose();
    expect(airdrop.start().state).toBe('starting');
    expect(airdrop.picture()).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    says(picture());
    airdrop.stop();
    expect(airdrop.picture()).toBeNull();
    expect(airdrop.status().state).toBe('idle');
  });

  it.each([
    ['no picture', Buffer.from('hello')],
    ['a picture over 5 MB', pngBytes(5 * 1024 * 1024 + 1)]
  ])('takes %s for a receiver that failed, and connects again', async (_name, bytes) => {
    const { airdrop, connections, last, says } = await started();
    says({ event: 'listening' });
    says(picture(bytes));
    expect(airdrop.picture()).toBeNull();
    expect(last().isEnded).toBe(true);
    last().onClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(connections).toHaveLength(2);
  });

  it('puts neither the picture nor its size in the journal', async () => {
    const { says } = await started();
    says(picture());
    const lines = JSON.stringify([...vi.mocked(console.info).mock.calls, ...vi.mocked(console.warn).mock.calls]);
    expect(lines).not.toContain(picture().data.slice(0, 20));
  });

  it('connects again a second after the radio crashed, as often as it takes', async () => {
    const { airdrop, connections, last, says } = await started();
    for (let count = 1; count <= 6; count += 1) {
      says({ event: 'listening' });
      expect(airdrop.status().state).toBe('waiting');
      last().onClose();
      expect(airdrop.status().state).toBe('starting');
      // eslint-disable-next-line no-await-in-loop -- one crash after the other
      await vi.advanceTimersByTimeAsync(999);
      expect(connections).toHaveLength(count);
      // eslint-disable-next-line no-await-in-loop -- see above
      await vi.advanceTimersByTimeAsync(1);
      expect(connections).toHaveLength(count + 1);
    }
  });

  it('gives up after three attempts in a row that never listened, and can start again', async () => {
    const { airdrop, connections, last, says } = await started();
    last().onClose();
    await vi.advanceTimersByTimeAsync(1000);
    last().onClose();
    await vi.advanceTimersByTimeAsync(1000);
    // One that did listen starts the count again.
    says({ event: 'listening' });
    for (let count = 0; count < 3; count += 1) {
      last().onClose();
      // eslint-disable-next-line no-await-in-loop -- one after the other
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(airdrop.status().state).toBe('starting');
    last().onClose();
    expect(airdrop.status()).toEqual({ available: true, state: 'failed', name: NAME, reason: 'radio' });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(connections).toHaveLength(6);
    expect(airdrop.start()).toEqual({ available: true, state: 'starting', name: NAME });
  });

  it('ends five minutes after the first start, reconnects among them', async () => {
    const { airdrop, last, says } = await started();
    says({ event: 'listening' });
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    last().onClose();
    await vi.advanceTimersByTimeAsync(1000);
    says({ event: 'listening' });
    airdrop.start();
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1001);
    expect(airdrop.status().state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(airdrop.status()).toMatchObject({ state: 'failed', reason: 'timeout' });
    expect(last().isEnded).toBe(true);
  });

  it('waits for the last receiver to go before it connects to a new one', async () => {
    const { airdrop, connections } = await started();
    airdrop.stop();
    const [first] = connections;
    expect(first?.isEnded).toBe(true);
    airdrop.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(connections).toHaveLength(1);
    first?.onClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(connections).toHaveLength(2);
    // What the first one still says is not about this window.
    first?.onLine(JSON.stringify({ event: 'listening' }));
    expect(airdrop.status().state).toBe('starting');
  });

  it('shrugs off a line that is no event', async () => {
    const { airdrop, last } = await started();
    for (const line of ['', 'hello', 'null', '[]', '{"event":7}', '{"event":"picture"}']) last().onLine(line);
    expect(airdrop.status().state).toBe('starting');
  });
});

describe('Airdrop.radioIsFree', () => {
  it('asks NetworkManager nothing while AirDrop has not run', async () => {
    const isWifiReady = vi.fn(() => Promise.resolve(false));
    const { airdrop } = setup({ isWifiReady });
    await expect(airdrop.radioIsFree()).resolves.toBe('untouched');
    expect(isWifiReady).not.toHaveBeenCalled();
  });

  it('waits after a picture until NetworkManager has the Wi-Fi again, once', async () => {
    let isReady = false;
    const isWifiReady = vi.fn(() => Promise.resolve(isReady));
    const { airdrop, last, says } = await started({ isWifiReady });
    says(picture());
    const freed = vi.fn();
    void airdrop.radioIsFree().then(freed);
    await vi.advanceTimersByTimeAsync(3000);
    // The receiver has not gone yet, so the driver is not even on its way.
    expect(isWifiReady).not.toHaveBeenCalled();
    last().onClose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(freed).not.toHaveBeenCalled();
    isReady = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(freed).toHaveBeenCalledWith('returned');
    // The picture outlives the wait.
    expect(airdrop.status().state).toBe('received');
    await expect(airdrop.radioIsFree()).resolves.toBe('untouched');
  });

  it('waits 30 seconds at most', async () => {
    const { airdrop, says } = await started({ isWifiReady: () => Promise.resolve(false) });
    says(picture());
    const freed = vi.fn();
    void airdrop.radioIsFree().then(freed);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(freed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(freed).toHaveBeenCalledWith('returned');
  });

  it('ends a window that is open, and says when a new one took the radio meanwhile', async () => {
    const { airdrop, last } = await started({ isWifiReady: () => Promise.resolve(false) });
    const freed = vi.fn();
    void airdrop.radioIsFree().then(freed);
    expect(airdrop.status().state).toBe('idle');
    expect(last().isEnded).toBe(true);
    last().onClose();
    airdrop.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(freed).toHaveBeenCalledWith('taken');
  });
});

describe('Airdrop.wifiIsBack', () => {
  it('asks NetworkManager nothing while AirDrop has not run', async () => {
    const isWifiReady = vi.fn(() => Promise.resolve(false));
    await setup({ isWifiReady }).airdrop.wifiIsBack();
    expect(isWifiReady).not.toHaveBeenCalled();
  });

  it('waits after a window until NetworkManager has the Wi-Fi again', async () => {
    let isReady = false;
    const { airdrop, last } = await started({ isWifiReady: () => Promise.resolve(isReady) });
    airdrop.stop();
    const back = vi.fn();
    void airdrop.wifiIsBack().then(back);
    last().onClose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(back).not.toHaveBeenCalled();
    isReady = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(back).toHaveBeenCalled();
  });

  it('leaves an open window open, and goes on once that is closed', async () => {
    // The old driver may still be there as a window opens: that is not the Wi-Fi coming back.
    const { airdrop, last, says } = await started();
    says({ event: 'listening' });
    const back = vi.fn();
    void airdrop.wifiIsBack().then(back);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(back).not.toHaveBeenCalled();
    expect(airdrop.status().state).toBe('waiting');
    expect(last().isEnded).toBe(false);
    airdrop.stop();
    last().onClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(back).toHaveBeenCalled();
  });

  it('waits 30 seconds at most, and the window outlasts it', async () => {
    const { airdrop, says } = await started();
    says({ event: 'listening' });
    const back = vi.fn();
    void airdrop.wifiIsBack().then(back);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(back).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(back).toHaveBeenCalled();
    expect(airdrop.status().state).toBe('waiting');
  });
});

describe('shareRadio', () => {
  const INFO = { ssid: 'a', password: 'b', url: 'c', wifiQr: [], urlQr: [] };
  const REQUEST = { ssid: 'Home', password: 'secret-password', hidden: false, security: 'psk' as const };

  function share(free: 'untouched' | 'returned' | 'taken') {
    const order: string[] = [];
    const parts = {
      radioIsFree: () => {
        order.push('free');
        return Promise.resolve(free);
      },
      wifiIsBack: () => {
        order.push('back');
        return Promise.resolve();
      },
      startHotspot: () => {
        order.push('hotspot');
        return Promise.resolve(INFO);
      },
      scan: () => {
        order.push('scan');
        return Promise.reject(new Error('too soon'));
      },
      connect: () => {
        order.push('connect');
        return Promise.resolve({ ok: true as const });
      }
    };
    return { order, shared: shareRadio(parts) };
  }

  it('leaves both as they are while AirDrop has not run', async () => {
    const { order, shared } = share('untouched');
    await expect(shared.connect(REQUEST)).resolves.toEqual({ ok: true });
    await expect(shared.startHotspot()).resolves.toEqual(INFO);
    expect(order).toEqual(['free', 'connect', 'free', 'hotspot']);
  });

  it('looks for the networks again before a join, as NetworkManager has just got the radio back', async () => {
    const { order, shared } = share('returned');
    await expect(shared.connect(REQUEST)).resolves.toEqual({ ok: true });
    expect(order).toEqual(['free', 'scan', 'connect']);
  });

  it('scans once the Wi-Fi is back, and never closes a window for it', async () => {
    const { order, shared } = share('returned');
    await expect(shared.scan()).rejects.toThrow('too soon');
    expect(order).toEqual(['back', 'scan']);
  });

  it('does neither when a new AirDrop window took the radio', async () => {
    const { order, shared } = share('taken');
    await expect(shared.connect(REQUEST)).resolves.toMatchObject({ ok: false });
    await expect(shared.startHotspot()).rejects.toThrow('AirDrop');
    expect(order).toEqual(['free', 'free']);
  });
});

describe('endHotspot', () => {
  it('stops it, and waits while it joins the network a phone chose', async () => {
    let state: HotspotStatus['state'] = 'joining';
    const hotspot = { stop: vi.fn(() => Promise.resolve()), status: () => ({ state }) };
    const ended = vi.fn();
    void endHotspot(hotspot).then(ended);
    await vi.advanceTimersByTimeAsync(5000);
    expect(hotspot.stop).toHaveBeenCalledOnce();
    expect(ended).not.toHaveBeenCalled();
    state = 'joined';
    await vi.advanceTimersByTimeAsync(500);
    expect(ended).toHaveBeenCalled();
  });
});

describe('connectReceiver', () => {
  it('sends a line, hears lines in pieces, and closes when the other side does', async () => {
    vi.useRealTimers();
    const folder = await mkdtemp(path.join(tmpdir(), 'airdrop-'));
    const socketPath = path.join(folder, 'test.sock');
    const peers: Socket[] = [];
    const heard: string[] = [];
    const server = createServer({ allowHalfOpen: true }, peer => {
      peers.push(peer);
      peer.on('data', chunk => {
        heard.push(chunk.toString());
      });
      peer.on('end', () => {
        heard.push('end');
      });
    });
    await new Promise<void>(resolve => {
      server.listen(socketPath, resolve);
    });
    try {
      const lines: string[] = [];
      const onClose = vi.fn();
      const connection = connectReceiver(socketPath, {
        onLine: line => {
          lines.push(line);
        },
        onClose
      });
      connection.send('hello');
      await vi.waitFor(() => {
        expect(heard).toEqual(['hello\n']);
      });
      peers[0]?.write('one\ntw');
      await vi.waitFor(() => {
        expect(lines).toEqual(['one']);
      });
      peers[0]?.write('o\nthree\n');
      await vi.waitFor(() => {
        expect(lines).toEqual(['one', 'two', 'three']);
      });
      connection.end();
      await vi.waitFor(() => {
        expect(heard).toEqual(['hello\n', 'end']);
      });
      // The receiver may still have a phone to answer: it is gone when it closes its side.
      expect(onClose).not.toHaveBeenCalled();
      peers[0]?.end();
      await vi.waitFor(() => {
        expect(onClose).toHaveBeenCalledOnce();
      });

      const missing = vi.fn();
      connectReceiver(path.join(folder, 'none.sock'), { onLine: vi.fn(), onClose: missing });
      await vi.waitFor(() => {
        expect(missing).toHaveBeenCalledOnce();
      });
    } finally {
      server.close();
      await rm(folder, { recursive: true });
    }
  });
});
