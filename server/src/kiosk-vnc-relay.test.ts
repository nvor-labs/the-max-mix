// @vitest-environment node
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { relay } from './kiosk-vnc-relay.ts';

const PROGRAM = path.join(import.meta.dirname, 'kiosk-vnc-relay.ts');

const folder = mkdtempSync(path.join(tmpdir(), 'kiosk-vnc-relay-'));
const socketPath = path.join(folder, 'wayvnc.sock');

const servers = new Set<Server>();

/** What stands in for wayvnc: a server on the socket, which hands each connection to `onConnection`. */
async function startWayvnc(onConnection: (connection: Socket) => void): Promise<Server> {
  const server = createServer(onConnection);
  servers.add(server);
  await new Promise<void>(resolve => {
    server.listen(socketPath, resolve);
  });
  return server;
}

/** The viewer's side of a connection: what it sends goes in `input`, and what it gets comes out of `output`. */
function viewerStreams() {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
  });
  return { input, output, got: () => Buffer.concat(chunks).toString('utf8') };
}

afterEach(async () => {
  await Promise.all(
    Array.from(
      servers,
      server =>
        new Promise<void>(resolve => {
          server.close(() => {
            resolve();
          });
        })
    )
  );
  servers.clear();
  await rm(socketPath, { force: true });
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('relay', () => {
  it('passes what the viewer sends to wayvnc, and what wayvnc sends to the viewer', async () => {
    await startWayvnc(connection => {
      connection.write('RFB 003.008\n');
      connection.on('data', (chunk: Buffer) => {
        connection.end(`got ${chunk.toString('utf8')}`);
      });
    });
    const { input, output, got } = viewerStreams();
    const done = relay(input, output, { socketPath });
    input.write('hello');
    await expect(done).resolves.toBe('wayvnc closed the connection');
    expect(got()).toBe('RFB 003.008\ngot hello');
    expect(output.writableEnded).toBe(true);
  });

  it('waits for wayvnc, which starts as the connection comes in', async () => {
    const { input, output, got } = viewerStreams();
    const done = relay(input, output, { socketPath, timeoutMs: 5000, retryMs: 20 });
    await new Promise(resolve => setTimeout(resolve, 100));
    await startWayvnc(connection => {
      connection.end('late');
    });
    await expect(done).resolves.toBe('wayvnc closed the connection');
    expect(got()).toBe('late');
  });

  it('gives up when wayvnc does not come, and ends the connection', async () => {
    const { input, output } = viewerStreams();
    await expect(relay(input, output, { socketPath, timeoutMs: 100, retryMs: 20 })).rejects.toThrow(
      'wayvnc did not take a connection'
    );
    expect(output.writableEnded).toBe(true);
  });

  it('stops waiting for wayvnc when the viewer goes', async () => {
    const { input, output } = viewerStreams();
    const done = relay(input, output, { socketPath, timeoutMs: 5000, retryMs: 20 });
    input.end();
    await expect(done).resolves.toBe('the viewer closed the connection');
  });

  it('closes its connection to wayvnc when the viewer goes', async () => {
    const closed = new Promise<void>(resolve => {
      void startWayvnc(connection => {
        connection.on('close', () => {
          resolve();
        });
        connection.resume();
      });
    });
    const { input, output } = viewerStreams();
    const done = relay(input, output, { socketPath });
    input.write('x');
    await new Promise(resolve => setTimeout(resolve, 50));
    input.end();
    await expect(done).resolves.toBe('the viewer closed the connection');
    await closed;
  });
});

describe('the program', () => {
  it('relays the connection that systemd hands it as its standard input', async () => {
    await startWayvnc(connection => {
      connection.write('RFB 003.008\n');
      connection.on('data', (chunk: Buffer) => {
        connection.end(`got ${chunk.toString('utf8')}`);
      });
    });
    // What kiosk-vnc.socket does: take a TCP connection, and start the program with it.
    const listener = createServer();
    servers.add(listener);
    await new Promise<void>(resolve => {
      listener.listen(0, '127.0.0.1', resolve);
    });
    const accepted = new Promise<Socket>(resolve => {
      listener.once('connection', resolve);
    });
    const viewer = connect((listener.address() as AddressInfo).port, '127.0.0.1');
    const connection = await accepted;
    const child = spawn(process.execPath, [PROGRAM], {
      env: { ...process.env, KIOSK_VNC_SOCKET: socketPath },
      stdio: [connection, 'ignore', 'pipe']
    });
    // The program has its own copy of the connection now.
    connection.destroy();
    let said = '';
    child.stderr.on('data', (chunk: Buffer) => {
      said += chunk.toString('utf8');
    });
    const exited = new Promise<number | null>(resolve => {
      child.once('close', resolve);
    });

    const chunks: Buffer[] = [];
    viewer.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    const ended = new Promise<void>(resolve => {
      viewer.once('end', resolve);
    });
    viewer.write('hello');
    await ended;
    viewer.destroy();

    expect(Buffer.concat(chunks).toString('utf8')).toBe('RFB 003.008\ngot hello');
    expect(await exited).toBe(0);
    expect(said).toContain('wayvnc closed the connection');
  });
});
