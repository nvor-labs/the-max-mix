// kiosk-airdrop@.service, started by kiosk-airdrop.socket when kiosk-server connects, with the connection as
// stdin and stdout: the kiosk in the AirDrop sheet of the phones nearby, for a screenshot of a Wi-Fi code. The radio is
// kiosk-airdrop.service's, which this unit needs, so it comes with the first connection and goes after the last.
//
// kiosk-server writes one line, {"name", "id"}, and this writes one JSON object a line (ReceiverEvent in
// airdrop-http.ts). It ends when kiosk-server closes the connection. The protocol is in airdrop-http.ts (what a sender
// asks and sends) and airdrop-mdns.ts (how it finds the kiosk). It has no files and no network but AWDL's.
import { hostname, networkInterfaces } from 'node:os';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { AirdropServer, makeCertificate } from './airdrop-http.ts';
import type { AirdropServerOptions, Certificate, ReceiverEvent } from './airdrop-http.ts';
import { linkLocal, openMdnsSocket, Responder } from './airdrop-mdns.ts';
import type { MdnsIdentity } from './airdrop-mdns.ts';
import { runCommand } from './run-command.ts';

const INTERFACE = 'awdl0';
const PORT = 8771;
/** More than a name, an ID and their JSON take. */
const MAX_INPUT_BYTES = 1024;
const READ_TIMEOUT_MS = 2000;
/** The most a certificate's common name may have. */
const MAX_NAME = 64;

interface Settings {
  name: string;
  id: string;
}

/** kiosk-server's line. Throws when it is not one. */
export function parseSettings(line: string): Settings {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    value = null;
  }
  const { name, id } = (value ?? {}) as Partial<Record<string, unknown>>;
  const isValid = typeof name === 'string' && name !== '' && name.length <= MAX_NAME && !/\p{Cc}/u.test(name);
  if (!isValid || typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id)) throw new Error('Not the settings of a kiosk');
  return { name, id };
}

/** The settings in the first line of `input`, which stays open: its end is what stops the receiver. */
export function readSettings(input: Readable, timeoutMs = READ_TIMEOUT_MS): Promise<Settings> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const settle = (act: () => void) => {
      clearTimeout(timer);
      input.off('data', onData);
      input.off('error', onError);
      input.off('end', onEnd);
      act();
    };
    const fail = (error: Error) => {
      settle(() => {
        reject(error);
      });
    };
    const onError = (error: Error) => {
      fail(error);
    };
    const onEnd = () => {
      fail(new Error('the connection closed before the settings came'));
    };
    const onData = (chunk: Buffer) => {
      size += chunk.byteLength;
      chunks.push(chunk);
      const [line, rest] = Buffer.concat(chunks).toString('utf8').split('\n', 2);
      if (size > MAX_INPUT_BYTES) {
        fail(new Error('the settings are too long'));
      } else if (line !== undefined && rest !== undefined) {
        try {
          const settings = parseSettings(line);
          settle(() => {
            resolve(settings);
          });
        } catch (error) {
          fail(error as Error);
        }
      }
    };
    const timer = setTimeout(() => {
      fail(new Error('timed out reading the settings'));
    }, timeoutMs);
    input.on('data', onData);
    input.once('error', onError);
    input.once('end', onEnd);
  });
}

/** What the receiver is made of; tests pass fakes. */
export interface ReceiverParts {
  /** The link-local address of the AWDL interface, or null. */
  address: () => string | null;
  host: string;
  certificate: (name: string) => Promise<Certificate>;
  server: (options: AirdropServerOptions) => Pick<AirdropServer, 'listen' | 'drained' | 'close'>;
  responder: (identity: MdnsIdentity) => Promise<Pick<Responder, 'start' | 'stop'>>;
}

/** Runs the receiver until `input` ends. When it failed, it has said so with an error event. */
export async function receive(
  input: Readable,
  emit: (event: ReceiverEvent) => void,
  parts: ReceiverParts
): Promise<'done' | 'failed'> {
  const closed = new Promise<void>(resolve => {
    input.once('end', resolve);
    input.once('close', resolve);
    input.once('error', () => {
      resolve();
    });
  });
  let server: ReturnType<ReceiverParts['server']> | undefined;
  let responder: Awaited<ReturnType<ReceiverParts['responder']>> | undefined;
  try {
    const { name, id } = await readSettings(input);
    // Reading on is what shows that kiosk-server has gone.
    input.resume();
    const address = parts.address();
    if (address === null) throw new Error(`${INTERFACE} has no link-local address`);
    const certificate = await parts.certificate(name);
    if (input.readableEnded || input.destroyed) return 'done';
    server = parts.server({ name, certificate, emit });
    await server.listen(PORT, `${address}%${INTERFACE}`);
    // A host name with a domain would be more than one label of the name in mDNS.
    const host = parts.host.split('.', 1)[0] || 'the-max-mix';
    responder = await parts.responder({ id, host, address, port: PORT });
    await responder.start();
    emit({ event: 'listening' });
    await closed;
    // A phone may still be taking in its answer, and the radio goes when this ends.
    await server.drained();
    return 'done';
  } catch (error) {
    emit({ event: 'error', message: error instanceof Error ? error.message : String(error) });
    return 'failed';
  } finally {
    await responder?.stop();
    server?.close();
  }
}

async function main(): Promise<void> {
  // kiosk-server may have gone: the end of stdin says so too.
  process.stdout.on('error', () => undefined);
  const result = await receive(
    process.stdin,
    event => {
      if (event.event === 'error') console.error(event.message);
      process.stdout.write(`${JSON.stringify(event)}\n`);
    },
    {
      address: () => linkLocal(networkInterfaces(), INTERFACE),
      host: hostname(),
      certificate: name => makeCertificate(name, runCommand),
      server: options => new AirdropServer(options),
      responder: async identity => new Responder(identity, await openMdnsSocket(INTERFACE))
    }
  );
  // Whatever is still open, a phone's connection among it, ends here; but the last line gets out first.
  process.stdout.write('', () => process.exit(result === 'done' ? 0 : 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
