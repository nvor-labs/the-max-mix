// @vitest-environment node
import { createSocket } from 'node:dgram';
import { describe, expect, it, vi } from 'vitest';
import { canSearchNetwork } from './multicast.ts';

/** A real socket, whose joining of a group is as given, so the test needs no network. */
function socketThat(join: (group: string) => void) {
  const socket = createSocket('udp4');
  return { socket, join: vi.spyOn(socket, 'addMembership').mockImplementation(join), close: vi.spyOn(socket, 'close') };
}

describe('canSearchNetwork', () => {
  it('joins the group a search does, and leaves nothing open', async () => {
    const { socket, join, close } = socketThat(() => undefined);
    await expect(canSearchNetwork(() => socket)).resolves.toBe(true);
    expect(join).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('says no while there is no network, as when the Pi has just started', async () => {
    const offline = socketThat(() => {
      throw new Error('addMembership ENODEV');
    });
    await expect(canSearchNetwork(() => offline.socket)).resolves.toBe(false);
    expect(offline.close).toHaveBeenCalledOnce();
  });

  it('says no when it gets no socket to search from', async () => {
    const { socket, join, close } = socketThat(() => undefined);
    vi.spyOn(socket, 'bind').mockImplementation(() => {
      socket.emit('error', new Error('bind ENOBUFS'));
      return socket;
    });
    await expect(canSearchNetwork(() => socket)).resolves.toBe(false);
    expect(join).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
});
