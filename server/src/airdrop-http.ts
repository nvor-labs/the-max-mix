// The HTTPS half of the AirDrop receiver. A sender makes three requests: /Discover asks who this is, /Ask says what it
// would like to send, which is where the kiosk takes one PNG or JPEG and declines the rest, and /Upload is the file.
// Discover's and Ask's bodies and answers are binary property lists (airdrop-plist.ts), an upload is an archive
// (airdrop-archive.ts). Nothing is written to disk, and the sender's name and identifiers are not logged.
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import type { Server as TlsServer, TLSSocket } from 'node:tls';
import { archiveKind, ArchiveReader, MAX_PICTURE_BYTES, MAX_UPLOAD_BYTES } from './airdrop-archive.ts';
import type { ArchiveResult, PictureType } from './airdrop-archive.ts';
import { parsePlist, writePlist } from './airdrop-plist.ts';
import type { PlistValue } from './airdrop-plist.ts';
import type { Run } from './run-command.ts';

const MODEL = 'THE MAX MIX';
/** Lists no codecs, which makes an iPhone convert a HEIC photo to JPEG. */
const CAPABILITIES = '{"Version":1}';
/** An Ask is about 39 KB, as it carries an icon. */
const MAX_BODY_BYTES = 256 * 1024;
/** How long the phone has to close its side once it is answered. */
const DRAIN_MS = 4000;
/** How long a body may go without a byte. */
const STALL_MS = 30_000;
const HANDSHAKE_MS = 30_000;
/** A sender may use several connections; each may hold an upload in memory. */
const MAX_CONNECTIONS = 8;
const CERTIFICATE_TIMEOUT_MS = 30_000;

type DeclineReason = 'type' | 'size' | 'count';

/** What the receiver tells kiosk-server, one JSON object a line. */
export type ReceiverEvent =
  | { event: 'listening' }
  | { event: 'declined'; reason: DeclineReason }
  | { event: 'receiving' }
  | { event: 'picture'; type: PictureType; data: string }
  | { event: 'error'; message: string };

export interface Certificate {
  key: string;
  cert: string;
}

/**
 * A new key and a certificate for it in the kiosk's name, signed by itself: a sender that is not in the owner's contacts
 * checks no more than that there is one. RSA, as no other kind has been tried with an iPhone.
 */
export async function makeCertificate(name: string, run: Run): Promise<Certificate> {
  // openssl reads / and + in a subject as separators, and \ as what takes that meaning away.
  const escaped = name.replaceAll(/[/+\\]/g, String.raw`\$&`);
  const request = ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365', '-utf8'];
  // "-" is openssl's own standard output. /dev/stdout would not open, as it is a socket here.
  const { code, stdout, stderr } = await run(
    [...request, '-subj', `/CN=${escaped}`, '-keyout', '-', '-out', '-'],
    '',
    CERTIFICATE_TIMEOUT_MS
  );
  const [key] = /-----BEGIN PRIVATE KEY-----[^-]+-----END PRIVATE KEY-----\n/.exec(stdout) ?? [];
  const [cert] = /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----\n/.exec(stdout) ?? [];
  if (code !== 0 || !key || !cert) throw new Error(`openssl made no certificate: ${stderr.trim().slice(-300)}`);
  return { key, cert };
}

const isDict = (value: PlistValue | undefined): value is Map<string, PlistValue> => value instanceof Map;

/** Whether the file is a PNG or a JPEG: by its type, or by its name from a sender that gives none. */
function isPicture(file: Map<string, PlistValue>): boolean {
  const type = file.get('FileType');
  if (type !== undefined) return type === 'public.png' || type === 'public.jpeg';
  const name = file.get('FileName');
  return typeof name === 'string' && /\.(png|jpe?g)$/i.test(name);
}

/** What to do with an Ask: why it is declined, or null to take it; and what it is, for the journal. */
export function judgeAsk(ask: PlistValue): { reason: DeclineReason | null; summary: string } {
  const files = isDict(ask) ? ask.get('Files') : undefined;
  const items = isDict(ask) ? ask.get('Items') : undefined;
  const hasItems = items !== undefined && !(Array.isArray(items) && items.length === 0);
  if (hasItems || !Array.isArray(files) || files.length !== 1) {
    return { reason: 'count', summary: `${Array.isArray(files) ? files.length : 0} files` };
  }
  const [file] = files;
  if (!isDict(file)) return { reason: 'type', summary: 'a file with no description' };
  const type = file.get('FileType');
  const size = file.get('FileSize');
  const sizeNote = typeof size === 'number' ? `${size} bytes` : 'no size';
  const typeNote = typeof type === 'string' ? JSON.stringify(type.slice(0, 80)) : 'no type';
  const summary = `${typeNote}, ${sizeNote}`;
  if (file.get('FileIsDirectory') === true || !isPicture(file)) return { reason: 'type', summary };
  const isSmall = size === undefined || (typeof size === 'number' && size >= 0 && size <= MAX_PICTURE_BYTES);
  return { reason: isSmall ? null : 'size', summary };
}

export interface AirdropServerOptions {
  name: string;
  certificate: Certificate;
  emit: (event: ReceiverEvent) => void;
  drainMs?: number;
  stallMs?: number;
}

const log = (message: string): void => {
  console.error(`AirDrop: ${message}`);
};

/** Sends an answer that leaves the connection open for the next request. */
function answer(response: ServerResponse, status: number, body: Buffer = Buffer.alloc(0)): void {
  const type = body.length > 0 ? { 'Content-Type': 'application/octet-stream' } : {};
  response.writeHead(status, { ...type, 'Content-Length': body.length }).end(body);
}

export class AirdropServer {
  private readonly options: AirdropServerOptions;
  private readonly tls: TlsServer;
  private readonly http: HttpServer;
  private readonly sockets = new Set<TLSSocket>();
  /** The connections whose last answer is out, and which only wait for the sender to close. */
  private readonly answered = new WeakSet<object>();
  private readonly draining = new Set<Promise<void>>();
  /** Whether a sender's Ask was accepted, so an upload may follow. */
  private isExpecting = false;
  /** Whether there is a picture: the receiver's work is done, and it takes nothing more. */
  private isDone = false;

  constructor(options: AirdropServerOptions) {
    this.options = options;
    this.http = createServer({ requireHostHeader: false }, (request, response) => {
      // A sender that leaves halfway is an error on both, and the connection's close says the same.
      request.on('error', () => undefined);
      response.on('error', () => undefined);
      this.handle(request, response);
    });
    // The phone keeps its connection between the questions while its owner picks the kiosk, however long that takes.
    this.http.keepAliveTimeout = 0;
    this.http.on('clientError', (_error, socket) => {
      // What a phone still sends after its answer need not be HTTP. Closing now would reset the connection.
      if (!this.answered.has(socket)) socket.destroy();
    });
    // Not Node's HTTPS server: that one picks a protocol (ALPN), and ends the handshake of a sender that offers only
    // others. This way what a sender offers is left alone, as in the receiver the iPhone was tried with.
    this.tls = createTlsServer({ ...options.certificate, handshakeTimeout: HANDSHAKE_MS }, socket => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      this.http.emit('connection', socket);
    });
    this.tls.maxConnections = MAX_CONNECTIONS;
    this.tls.on('tlsClientError', (error: Error) => {
      log(`a handshake failed: ${error.message}`);
    });
  }

  /**
   * Answers a request whose body may not have ended, and closes the connection: but only once the sender has closed its
   * side, or after DRAIN_MS. An iPhone often never sends an upload's last chunk, so waiting for it would leave the phone
   * without an answer; and closing with bytes still unread makes the kernel reset the connection, which reaches the
   * phone before it has read the answer. So the answer goes out at once, and what still comes is read and dropped.
   */
  private answerAndDrain(request: IncomingMessage, response: ServerResponse, status: number): void {
    const { socket } = request;
    this.answered.add(socket);
    // The headers are the whole answer. Node closes the connection when the response ends, so that waits.
    response.writeHead(status, { 'Content-Length': 0, Connection: 'close' });
    response.flushHeaders();
    request.removeAllListeners('data');
    request.resume();
    const drained = new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        response.end();
        resolve();
      };
      const timer = setTimeout(finish, this.options.drainMs ?? DRAIN_MS);
      socket.once('end', finish);
      socket.once('close', finish);
    });
    this.draining.add(drained);
    void drained.then(() => this.draining.delete(drained));
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const { url } = request;
    if (request.method !== 'POST' || (url !== '/Discover' && url !== '/Ask' && url !== '/Upload')) {
      log('a request for something else');
      this.answerAndDrain(request, response, 400);
    } else if (this.isDone) {
      log(`declined ${url}: there is a picture already`);
      this.answerAndDrain(request, response, 401);
    } else if (url === '/Upload') {
      this.receive(request, response);
    } else {
      this.readPlist(request, response, plist => {
        if (url === '/Ask') this.judge(response, plist);
        else this.discover(response);
      });
    }
  }

  /** Reads a property list, and answers a request that has none itself. */
  private readPlist(request: IncomingMessage, response: ServerResponse, use: (plist: PlistValue) => void): void {
    const chunks: Buffer[] = [];
    let size = 0;
    const stall = this.whenStalled(request, () => {
      this.answerAndDrain(request, response, 408);
    });
    request.on('data', (chunk: Buffer) => {
      stall.refresh();
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk);
        return;
      }
      clearTimeout(stall);
      log('a request over 256 KB');
      this.answerAndDrain(request, response, 413);
    });
    request.on('end', () => {
      if (response.headersSent) return;
      clearTimeout(stall);
      let plist: PlistValue;
      try {
        plist = parsePlist(Buffer.concat(chunks));
      } catch (error) {
        log(`a request that cannot be read: ${String(error)}`);
        answer(response, 400);
        return;
      }
      use(plist);
    });
  }

  /** Runs `act` when a request's body stops coming; its timer starts again with refresh(). */
  private whenStalled(request: IncomingMessage, act: () => void): NodeJS.Timeout {
    const timer = setTimeout(() => {
      log('a sender stopped sending');
      act();
    }, this.options.stallMs ?? STALL_MS);
    request.once('close', () => {
      clearTimeout(timer);
    });
    return timer;
  }

  private discover(response: ServerResponse): void {
    log('a sender found the kiosk');
    answer(
      response,
      200,
      writePlist({
        ReceiverComputerName: this.options.name,
        ReceiverModelName: MODEL,
        ReceiverMediaCapabilities: Buffer.from(CAPABILITIES)
      })
    );
  }

  private judge(response: ServerResponse, ask: PlistValue): void {
    const { reason, summary } = judgeAsk(ask);
    if (reason) {
      log(`declined (${reason}): ${summary}`);
      answer(response, 401);
      this.options.emit({ event: 'declined', reason });
      return;
    }
    log(`accepted: ${summary}`);
    this.isExpecting = true;
    answer(response, 200, writePlist({ ReceiverComputerName: this.options.name, ReceiverModelName: MODEL }));
  }

  private receive(request: IncomingMessage, response: ServerResponse): void {
    if (!this.isExpecting) {
      log('declined an upload nobody asked about');
      this.answerAndDrain(request, response, 401);
      return;
    }
    log('receiving');
    this.options.emit({ event: 'receiving' });
    const kind = archiveKind(request.headers['content-type']);
    if (!kind) {
      this.finish(request, response, { ok: false, reason: 'type', detail: 'it is packed in an unknown way' });
      return;
    }
    let size = 0;
    let isSettled = false;
    const settle = (result: ArchiveResult) => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(stall);
      reader.destroy();
      this.finish(request, response, result);
    };
    const reader = new ArchiveReader(kind, settle);
    const stall = this.whenStalled(request, () => {
      settle({ ok: false, reason: 'size', detail: 'it stopped coming' });
    });
    request.on('data', (chunk: Buffer) => {
      stall.refresh();
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) settle({ ok: false, reason: 'size', detail: 'it is over 8 MB' });
      else reader.write(chunk);
    });
    request.on('end', () => {
      reader.end();
    });
    request.once('close', () => {
      if (isSettled || request.complete) return;
      isSettled = true;
      reader.destroy();
      log('the sender left during an upload');
    });
  }

  private finish(request: IncomingMessage, response: ServerResponse, result: ArchiveResult): void {
    if (!result.ok) {
      log(`declined an upload (${result.reason}): ${result.detail}`);
      this.answerAndDrain(request, response, result.reason === 'size' ? 413 : 415);
      this.options.emit({ event: 'declined', reason: result.reason });
      return;
    }
    if (this.isDone) {
      this.answerAndDrain(request, response, 401);
      return;
    }
    this.isDone = true;
    log(`received a ${result.type} of ${result.data.length} bytes`);
    // The answer first: kiosk-server closes the connection as soon as it has the picture.
    this.answerAndDrain(request, response, 200);
    this.options.emit({ event: 'picture', type: result.type, data: result.data.toString('base64') });
  }

  listen(port: number, host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.tls.once('error', reject);
      this.tls.listen({ port, host }, () => {
        this.tls.off('error', reject);
        this.tls.on('error', (error: Error) => {
          log(error.message);
        });
        resolve();
      });
    });
  }

  address(): AddressInfo | string | null {
    return this.tls.address();
  }

  /** Resolves once every sender that was given its last answer has taken it in. */
  async drained(): Promise<void> {
    await Promise.all(this.draining);
  }

  close(): void {
    this.tls.close();
    for (const socket of this.sockets) socket.destroy();
  }
}
