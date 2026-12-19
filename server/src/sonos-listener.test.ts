// @vitest-environment node
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_EVENT_BYTES, SonosEventServer } from './sonos-listener.ts';

const servers: SonosEventServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  vi.restoreAllMocks();
});

interface Answer {
  status: number;
  body: string;
}

/** Sends `body` to the listener as a speaker sends an event, or with whatever method, path and headers are given. */
function send(
  server: SonosEventServer,
  {
    method = 'NOTIFY',
    path = '/sonos/RINCON_K/AVTransport',
    sid = 'uuid:sub-1',
    body = '<e:event/>',
    isChunked = false
  } = {}
): Promise<Answer> {
  const { address, port } = server.server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: address, port, method, path, headers: { SID: sid, NT: 'upnp:event' } }, answer => {
      const chunks: Buffer[] = [];
      answer.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      answer.on('end', () => {
        resolve({ status: answer.statusCode ?? 0, body: Buffer.concat(chunks).toString() });
      });
    });
    outgoing.on('error', reject);
    if (isChunked) {
      // Without a Content-Length: the listener learns the size only as the body comes.
      for (let start = 0; start < body.length; start += 16_384) outgoing.write(body.slice(start, start + 16_384));
      outgoing.end();
    } else outgoing.end(body);
  });
}

/** The status the listener answers with; a connection it closed while the body was still being sent counts as 413. */
async function statusOf(answer: Promise<Answer>): Promise<number> {
  try {
    return (await answer).status;
  } catch {
    return 413;
  }
}

/** Reads an event as a body that is not XML. */
const unreadable = () => {
  throw new Error('not XML');
};

/** A listener on 127.0.0.1 that knows subscription "uuid:sub-1", and what reached it. */
async function serve(address: () => string | null = () => '127.0.0.1') {
  const delivered: string[] = [];
  const moves: string[] = [];
  const server = new SonosEventServer(
    0,
    sid =>
      sid === 'uuid:sub-1'
        ? body => {
            delivered.push(body);
          }
        : null,
    moved => {
      moves.push(moved);
    },
    address
  );
  servers.push(server);
  if (address()) await new Promise(resolve => server.server.once('listening', resolve));
  return { server, delivered, moves };
}

describe('SonosEventServer', () => {
  it('hands an event of a known subscription on, and answers the speaker', async () => {
    const { server, delivered } = await serve();
    expect((server.server.address() as AddressInfo).address).toBe('127.0.0.1');
    await expect(send(server, { body: '<e:event>1</e:event>' })).resolves.toEqual({
      status: 200,
      body: 'OK'
    });
    expect(delivered).toEqual(['<e:event>1</e:event>']);
  });

  it('tells a speaker to stop sending events of a subscription it does not know', async () => {
    const { server, delivered } = await serve();
    await expect(send(server, { sid: 'uuid:other' })).resolves.toMatchObject({ status: 412 });
    expect(delivered).toEqual([]);
  });

  it('answers nothing but speakers’ events', async () => {
    const { server, delivered } = await serve();
    await expect(send(server, { method: 'GET', path: '/status' })).resolves.toMatchObject({ status: 404 });
    await expect(send(server, { path: '/status' })).resolves.toMatchObject({ status: 404 });
    await expect(send(server, { method: 'GET', path: '/health' })).resolves.toMatchObject({ status: 404 });
    await expect(send(server, { method: 'POST' })).resolves.toMatchObject({ status: 404 });
    expect(delivered).toEqual([]);
  });

  it('refuses an event larger than it takes', async () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    const { server, delivered } = await serve();
    const tooLarge = 'x'.repeat(MAX_EVENT_BYTES * 2);
    const statuses = await Promise.all([
      statusOf(send(server, { body: tooLarge })),
      statusOf(send(server, { body: tooLarge, isChunked: true }))
    ]);
    expect(statuses).toEqual([413, 413]);
    expect(console.warn).toHaveBeenCalledTimes(2);
    await expect(send(server, { body: 'x'.repeat(MAX_EVENT_BYTES) })).resolves.toMatchObject({ status: 200 });
    await expect(send(server, { body: 'x'.repeat(MAX_EVENT_BYTES), isChunked: true })).resolves.toMatchObject({
      status: 200
    });
    expect(delivered).toHaveLength(2);
  });

  it('keeps listening when an event cannot be read', async () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    const server = new SonosEventServer(
      0,
      () => unreadable,
      () => undefined,
      () => '127.0.0.1'
    );
    servers.push(server);
    await new Promise(resolve => server.server.once('listening', resolve));
    await expect(send(server)).resolves.toMatchObject({ status: 200 });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('not XML'));
    expect(server.server.listening).toBe(true);
  });

  it('listens once the Pi has an address, moves when it changes, and says where it listens now', async () => {
    let address: string | null = null;
    const { server, moves } = await serve(() => address);
    expect(server.server.listening).toBe(false);
    expect(moves).toEqual([]);

    address = '127.0.0.1';
    server.check();
    await new Promise(resolve => server.server.once('listening', resolve));
    expect(moves).toEqual(['127.0.0.1']);

    address = '127.0.0.2';
    server.check();
    await new Promise(resolve => server.server.once('listening', resolve));
    expect((server.server.address() as AddressInfo).address).toBe('127.0.0.2');
    expect(moves).toEqual(['127.0.0.1', '127.0.0.2']);

    server.check();
    expect(moves).toHaveLength(2);

    address = null;
    server.check();
    expect(server.server.listening).toBe(false);
    expect(moves).toHaveLength(2);
  });

  it('tries again when it cannot listen', async () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    const { server: taken } = await serve();
    const { port } = taken.server.address() as AddressInfo;
    const server = new SonosEventServer(
      port,
      () => null,
      () => undefined,
      () => '127.0.0.1'
    );
    servers.push(server);
    await new Promise(resolve => server.server.once('error', resolve));
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`cannot listen on 127.0.0.1, port ${port}`));
    taken.close();
    server.check();
    await new Promise(resolve => server.server.once('listening', resolve));
    expect(server.server.listening).toBe(true);
  });
});
