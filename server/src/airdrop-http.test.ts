// @vitest-environment node
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:tls';
import type { TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AirdropServer, judgeAsk, makeCertificate } from './airdrop-http.ts';
import type { ReceiverEvent } from './airdrop-http.ts';
import { parsePlist, writePlist } from './airdrop-plist.ts';
import type { PlistValue } from './airdrop-plist.ts';
import { ASK_PLIST, cpioArchive, cpioEntry, dvzipBlock, pngBytes } from './fixtures.ts';
import { runCommand } from './run-command.ts';

const NAME = 'The Max Mix';
const PNG = pngBytes(3000);
const TWIN = cpioEntry('./._IMG_8081.PNG', Buffer.from('twin'));
const HELLO = cpioEntry('a.png', Buffer.from('hello'));
const NO_PICTURE = dvzipBlock(cpioArchive(HELLO), true);
const TOO_LARGE = dvzipBlock(cpioEntry('a.png', pngBytes(6_000_000)), true);
const UPLOAD = dvzipBlock(cpioArchive(TWIN, cpioEntry('./IMG_8081.PNG', PNG)), true);

// Made with openssl, as the receiver does.
const certificate = await makeCertificate(NAME, runCommand);

const cleanUps: (() => void)[] = [];
afterEach(() => {
  for (const cleanUp of cleanUps.splice(0)) cleanUp();
});

async function serve(options: { drainMs?: number; stallMs?: number } = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => {
    // Silenced.
  });
  const events: ReceiverEvent[] = [];
  const server = new AirdropServer({
    name: NAME,
    certificate,
    emit: event => {
      events.push(event);
    },
    ...options
  });
  await server.listen(0, '127.0.0.1');
  cleanUps.push(() => {
    server.close();
  });
  return { events, server, port: (server.address() as AddressInfo).port };
}

interface Client {
  socket: TLSSocket;
  /** What has arrived. */
  text: () => string;
  errors: Error[];
}

async function dial(port: number): Promise<Client> {
  // The kiosk's certificate is its own, as a phone finds it.
  const socket = connect({ port, host: '127.0.0.1', ca: certificate.cert, checkServerIdentity: () => undefined });
  const chunks: Buffer[] = [];
  const errors: Error[] = [];
  socket.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
  });
  socket.on('error', (error: Error) => {
    errors.push(error);
  });
  cleanUps.push(() => socket.destroy());
  await once(socket, 'secureConnect');
  return { socket, text: () => Buffer.concat(chunks).toString('latin1'), errors };
}

const head = (path: string, ...headers: string[]) =>
  Buffer.from([`POST ${path} HTTP/1.1`, 'Host: kiosk.local', ...headers, '', ''].join('\r\n'));
const chunkOf = (data: Buffer) =>
  Buffer.concat([Buffer.from(`${data.length.toString(16)}\r\n`), data, Buffer.from('\r\n')]);
const LAST_CHUNK = Buffer.from('0\r\n\r\n');
const CHUNKED = 'Transfer-Encoding: chunked';
const DVZIP = 'Content-Type: application/x-dvzip';

/** Sends one request with a length, and gives back the answer's status and body. */
async function ask(client: Client, path: string, body: Buffer): Promise<{ status: number; body: Buffer }> {
  const before = client.text().length;
  client.socket.write(Buffer.concat([head(path, `Content-Length: ${body.length}`), body]));
  return vi.waitFor(() => {
    const [headers = ''] = client.text().slice(before).split('\r\n\r\n', 1);
    const length = Number(/content-length: (\d+)/i.exec(headers)?.[1] ?? NaN);
    expect(client.text().slice(before + headers.length + 4)).toHaveLength(length);
    return {
      status: Number(headers.split(' ', 2)[1]),
      body: Buffer.from(client.text().slice(before + headers.length + 4), 'latin1')
    };
  });
}

/** Begins an upload with `data`, and leaves it without its last chunk, as an iPhone often does. */
function upload(client: Client, data: Buffer, type = DVZIP): void {
  client.socket.write(head('/Upload', CHUNKED, type));
  client.socket.write(chunkOf(data));
}

const wait = (ms: number) =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/** A client whose Ask was accepted. */
async function accepted(port: number): Promise<Client> {
  const client = await dial(port);
  expect((await ask(client, '/Ask', ASK_PLIST)).status).toBe(200);
  return client;
}

const answers = (client: Client) => Array.from(client.text().matchAll(/HTTP\/1\.1 (\d+)/g), match => match[1]);

describe('makeCertificate', () => {
  it('takes a name with characters openssl gives a meaning', async () => {
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: `${certificate.key}${certificate.cert}`, stderr: '' });
    await expect(makeCertificate(String.raw`A/B+C\D`, run)).resolves.toEqual(certificate);
    expect((run.mock.calls[0] as [string[]])[0]).toContain(String.raw`/CN=A\/B\+C\\D`);
  });

  it('says so when openssl fails', async () => {
    const run = vi.fn().mockResolvedValue({ code: 1, stdout: '', stderr: 'no entropy' });
    await expect(makeCertificate(NAME, run)).rejects.toThrow('no entropy');
  });
});

describe('judgeAsk', () => {
  const file = (over: Record<string, PlistValue> = {}) =>
    new Map<string, PlistValue>(
      Object.entries({ FileName: 'IMG_1.PNG', FileType: 'public.png', FileSize: 1000, FileIsDirectory: false, ...over })
    );
  const request = (files: PlistValue, over: Record<string, PlistValue> = {}) =>
    new Map<string, PlistValue>(Object.entries({ Files: files, ...over }));
  const without = (key: string, over: Record<string, PlistValue> = {}) => {
    const map = file(over);
    map.delete(key);
    return map;
  };
  const LIMIT = 5 * 1024 * 1024;

  it.each<[string, PlistValue, string | null]>([
    ['a screenshot', parsePlist(ASK_PLIST), null],
    ['a JPEG', request([file({ FileType: 'public.jpeg' })], { Items: [] }), null],
    ['a file with no size', request([without('FileSize')]), null],
    ['a file of the largest size', request([file({ FileSize: LIMIT })]), null],
    ['a file with no type but a name that says it', request([without('FileType', { FileName: 'a.JPG' })]), null],
    ['a file with no type and another name', request([without('FileType', { FileName: 'a.heic' })]), 'type'],
    ['a HEIC photo', request([file({ FileType: 'public.heic' })]), 'type'],
    ['a folder', request([file({ FileIsDirectory: true })]), 'type'],
    ['a file over the limit', request([file({ FileSize: LIMIT + 1 })]), 'size'],
    ['a file with a size that is none', request([file({ FileSize: -1 })]), 'size'],
    ['two files', request([file(), file()]), 'count'],
    ['no files', request([]), 'count'],
    ['a link', new Map<string, PlistValue>([['Items', ['https://example.com']]]), 'count'],
    ['a file and a link', request([file()], { Items: ['https://example.com'] }), 'count'],
    ['a file that is no dict', request(['x']), 'type'],
    ['something that is no dict', [1], 'count']
  ])('%s', (_name, value, reason) => {
    expect(judgeAsk(value).reason).toBe(reason);
  });
});

describe('AirdropServer', () => {
  it('says who it is, on one connection with what follows', async () => {
    const { port, events } = await serve();
    const client = await dial(port);
    const question = writePlist({ SenderRecordData: Buffer.from([1]) });
    const found = await ask(client, '/Discover', question);
    expect(found.status).toBe(200);
    expect(Object.fromEntries(parsePlist(found.body) as Map<string, unknown>)).toEqual({
      ReceiverComputerName: NAME,
      ReceiverModelName: 'THE MAX MIX',
      ReceiverMediaCapabilities: Buffer.from('{"Version":1}')
    });
    const asked = await ask(client, '/Ask', ASK_PLIST);
    expect(asked.status).toBe(200);
    expect(Object.fromEntries(parsePlist(asked.body) as Map<string, unknown>)).toEqual({
      ReceiverComputerName: NAME,
      ReceiverModelName: 'THE MAX MIX'
    });
    expect(events).toEqual([]);
  });

  it('takes a request whose body comes in chunks', async () => {
    const { port } = await serve();
    const client = await dial(port);
    client.socket.write(head('/Ask', CHUNKED));
    client.socket.write(chunkOf(ASK_PLIST.subarray(0, 100)));
    client.socket.write(chunkOf(ASK_PLIST.subarray(100)));
    client.socket.write(LAST_CHUNK);
    await vi.waitFor(() => {
      expect(answers(client)).toEqual(['200']);
    });
  });

  it('declines what is no picture, and says why, without the sender’s name in the journal', async () => {
    const { port, events } = await serve();
    const client = await dial(port);
    const declined = await ask(client, '/Ask', writePlist({ SenderComputerName: 'Secret phone' }));
    expect(declined).toEqual({ status: 401, body: Buffer.alloc(0) });
    expect(events).toEqual([{ event: 'declined', reason: 'count' }]);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('Secret');
  });

  it('refuses a body that is no property list, one over 256 KB, and any other path', async () => {
    const { port } = await serve();
    const client = await dial(port);
    expect((await ask(client, '/Discover', Buffer.from('hello'))).status).toBe(400);
    expect((await ask(await dial(port), '/Elsewhere', Buffer.from('x'))).status).toBe(400);
    const large = await dial(port);
    large.socket.write(head('/Ask', `Content-Length: ${300 * 1024}`));
    large.socket.write(Buffer.alloc(260 * 1024));
    await vi.waitFor(() => {
      expect(answers(large)).toEqual(['413']);
    });
  });

  it('gives the picture of an upload', async () => {
    const { port, events } = await serve();
    const client = await accepted(port);
    client.socket.write(head('/Upload', CHUNKED, DVZIP, 'Expect: 100-continue'));
    await vi.waitFor(() => {
      expect(answers(client)).toEqual(['200', '100']);
    });
    client.socket.write(Buffer.concat([chunkOf(UPLOAD), LAST_CHUNK]));
    await vi.waitFor(() => {
      expect(answers(client)).toEqual(['200', '100', '200']);
    });
    expect(events).toEqual([{ event: 'receiving' }, { event: 'picture', type: 'png', data: PNG.toString('base64') }]);
  });

  it('answers before the last chunk, and resets nothing when more comes after', async () => {
    const { port, events, server } = await serve();
    const client = await accepted(port);
    const before = client.text().length;
    const sentAt = Date.now();
    upload(client, UPLOAD);
    await vi.waitFor(() => {
      expect(client.text().slice(before)).toContain('\r\n\r\n');
    });
    expect(Date.now() - sentAt).toBeLessThan(1000);
    const answer = client.text().slice(before).toLowerCase();
    expect(answer).toMatch(/^http\/1\.1 200 /);
    expect(answer).toContain('content-length: 0\r\n');
    expect(answer).toContain('connection: close\r\n');
    expect(events.at(-1)).toMatchObject({ event: 'picture' });

    // The phone goes on for a while, in chunks and not.
    for (let count = 0; count < 10; count += 1) {
      client.socket.write(chunkOf(Buffer.alloc(20_000)));
      // eslint-disable-next-line no-await-in-loop -- one after the other, as a phone sends
      await wait(20);
    }
    client.socket.write(Buffer.alloc(50_000, 'not a chunk'));
    await wait(100);
    expect(client.socket.closed).toBe(false);
    const drained = vi.fn();
    void server.drained().then(drained);
    await wait(10);
    expect(drained).not.toHaveBeenCalled();
    const endedAt = Date.now();
    client.socket.end();
    await once(client.socket, 'close');
    await server.drained();
    // All of it was read, or the end would not have been seen before the four seconds are over.
    expect(Date.now() - endedAt).toBeLessThan(1000);
    expect(client.errors).toEqual([]);
  });

  it('closes by itself when the phone does not', async () => {
    const { port, server } = await serve({ drainMs: 50 });
    const client = await accepted(port);
    upload(client, UPLOAD);
    await once(client.socket, 'close');
    await server.drained();
    expect(client.errors).toEqual([]);
    expect(answers(client)).toEqual(['200', '200']);
  });

  it('declines everything once it has a picture', async () => {
    const { port, events } = await serve();
    const client = await accepted(port);
    upload(client, UPLOAD);
    await vi.waitFor(() => {
      expect(events).toHaveLength(2);
    });
    expect((await ask(await dial(port), '/Ask', ASK_PLIST)).status).toBe(401);
    expect(events).toHaveLength(2);
  });

  it.each([
    ['is no picture', DVZIP, NO_PICTURE, '415', 'type'],
    ['has another type', 'Content-Type: image/png', PNG, '415', 'type'],
    ['holds over 5 MB', DVZIP, TOO_LARGE, '413', 'size']
  ])('declines an upload that %s', async (_name, type, data, status, reason) => {
    const { port, events } = await serve();
    const client = await accepted(port);
    upload(client, data, type);
    await vi.waitFor(() => {
      expect(answers(client)).toEqual(['200', status]);
    });
    expect(events.at(-1)).toEqual({ event: 'declined', reason });
    expect(client.errors).toEqual([]);
  });

  it('stops reading an upload at 8 MB', async () => {
    const { port, events } = await serve();
    const client = await accepted(port);
    // A block of 8 MB that never completes, so nothing in it can be refused first.
    const block = Buffer.alloc(8 * 1024 * 1024);
    block.writeUInt32BE(block.length);
    upload(client, block);
    await wait(200);
    expect(answers(client)).toEqual(['200']);
    client.socket.write(chunkOf(Buffer.from('x')));
    await vi.waitFor(() => {
      expect(answers(client)).toEqual(['200', '413']);
    });
    expect(events.at(-1)).toEqual({ event: 'declined', reason: 'size' });
  });

  it('gives up on an upload that stops', async () => {
    const { port, events } = await serve({ stallMs: 60 });
    const client = await accepted(port);
    upload(client, UPLOAD.subarray(0, 50));
    await vi.waitFor(() => {
      expect(answers(client)).toEqual(['200', '413']);
    });
    expect(events.at(-1)).toEqual({ event: 'declined', reason: 'size' });
  });

  it('takes no upload it was not asked about', async () => {
    const { port, events } = await serve();
    const client = await dial(port);
    upload(client, UPLOAD);
    await vi.waitFor(() => {
      expect(answers(client)).toEqual(['401']);
    });
    expect(events).toEqual([]);
  });

  it('goes on after a sender that left halfway', async () => {
    const { port, events } = await serve();
    const gone = await accepted(port);
    upload(gone, UPLOAD.subarray(0, 50));
    await vi.waitFor(() => {
      expect(events).toHaveLength(1);
    });
    gone.socket.destroy();
    const client = await accepted(port);
    upload(client, UPLOAD);
    await vi.waitFor(() => {
      expect(events.at(-1)).toMatchObject({ event: 'picture' });
    });
  });
});
