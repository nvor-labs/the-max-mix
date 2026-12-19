/* eslint-disable sonarjs/no-clear-text-protocols -- a speaker serves its artwork over plain http, by design */
// @vitest-environment node
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchArt } from './sonos-shared.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0])]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x10, 0, 0, 0]),
  Buffer.from('WEBP'),
  Buffer.from('VP8 ')
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('fetchArt', () => {
  const made: { server?: Server | undefined } = {};

  afterEach(async () => {
    const server = made.server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    made.server = undefined;
  });

  /** A speaker on this machine that answers each request with `answer`; resolves to its origin and what it saw. */
  async function speaker(answer: (path: string, response: ServerResponse) => void) {
    const seen = { paths: [] as string[], bytesSent: 0, isClosed: false };
    const server = createServer((request, response) => {
      seen.paths.push(request.url ?? '');
      response.on('close', () => {
        seen.isClosed = true;
      });
      answer(request.url ?? '', response);
    });
    made.server = server;
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return { origin: `http://127.0.0.1:${port}`, seen };
  }

  it('fetches a picture from the speaker, naming its type by what it is', async () => {
    const pictures: Record<string, Buffer> = { '/png': PNG, '/jpeg': JPEG, '/gif': GIF, '/webp': WEBP };
    const { origin } = await speaker((path, response) => {
      // Some speakers and services say nothing useful about the type.
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(pictures[path]);
    });
    await expect(fetchArt('/png', origin)).resolves.toEqual({ type: 'image/png', body: PNG });
    await expect(fetchArt('/jpeg', origin)).resolves.toEqual({ type: 'image/jpeg', body: JPEG });
    await expect(fetchArt('/gif', origin)).resolves.toEqual({ type: 'image/gif', body: GIF });
    await expect(fetchArt('/webp', origin)).resolves.toEqual({ type: 'image/webp', body: WEBP });
  });

  it('fetches nothing for artwork that is not a URL', async () => {
    const { origin, seen } = await speaker((_, response) => response.end(PNG));
    await expect(fetchArt('http://[::1', origin)).resolves.toBeNull();
    expect(seen.paths).toEqual([]);
  });

  it('fetches nothing from anywhere but the speaker', async () => {
    const { origin, seen } = await speaker((_, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG);
    });
    await expect(fetchArt('http://192.0.2.9:1400/getaa?s=1', origin)).resolves.toBeNull();
    expect(seen.paths).toEqual([]);
  });

  it('does not follow a redirect, not even to the speaker itself', async () => {
    const { origin, seen } = await speaker((path, response) => {
      if (path === '/getaa?s=1') response.writeHead(302, { Location: `${origin}/real.png` }).end();
      else response.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG);
    });
    await expect(fetchArt('/getaa?s=1', origin)).resolves.toBeNull();
    expect(seen.paths).toEqual(['/getaa?s=1']);
  });

  it('refuses an SVG picture, whatever the speaker calls it', async () => {
    const { origin } = await speaker((path, response) => {
      response.writeHead(200, { 'Content-Type': path === '/svg' ? 'image/svg+xml' : 'image/png' }).end(SVG);
    });
    await expect(fetchArt('/svg', origin)).resolves.toBeNull();
    await expect(fetchArt('/png', origin)).resolves.toBeNull();
  });

  it('refuses a failed answer', async () => {
    const { origin } = await speaker((_, response) => {
      response.writeHead(404, { 'Content-Type': 'image/png' }).end(PNG);
    });
    await expect(fetchArt('/getaa?s=1', origin)).resolves.toBeNull();
  });

  it('stops reading a picture over 2 MB, without waiting for the rest of it', async () => {
    const chunk = Buffer.alloc(64 * 1024);
    PNG.copy(chunk);
    const { origin, seen } = await speaker((_, response) => {
      // No length given, and more than ever needed: the fetch must stop on its own.
      response.writeHead(200, { 'Content-Type': 'image/png' });
      const write = () => {
        while (!seen.isClosed && seen.bytesSent < 50_000_000) {
          seen.bytesSent += chunk.length;
          if (!response.write(chunk)) {
            response.once('drain', write);
            return;
          }
        }
        response.end();
      };
      write();
    });
    await expect(fetchArt('/getaa?s=1', origin)).resolves.toBeNull();
    expect(seen.bytesSent).toBeLessThan(10_000_000);
  });

  it('refuses a picture that says it is over 2 MB before reading it', async () => {
    const { origin } = await speaker((_, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '3000000' });
      response.write(PNG);
      // The rest never comes: only the length can say no.
    });
    await expect(fetchArt('/getaa?s=1', origin)).resolves.toBeNull();
  });
});
