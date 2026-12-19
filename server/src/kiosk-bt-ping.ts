// kiosk-bt-ping@.service, started by kiosk-bt-ping.socket for each connection, with the connection as stdin and
// stdout and only CAP_NET_RAW: reads one Bluetooth address and answers "here" when that device took an l2ping's link,
// "away" when it did not, or "error <why>" (classic-ping.ts).
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { isAnsweringL2ping } from './classic-ping.ts';
import { runCommand } from './run-command.ts';

/** More than an address and its newline take. */
const MAX_INPUT_BYTES = 64;
const READ_TIMEOUT_MS = 2000;

/** What `input` sends until it ends, trimmed: at most MAX_INPUT_BYTES, within `timeoutMs`. */
export function readAddress(input: Readable, timeoutMs = READ_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = (error: Error) => {
      clearTimeout(timer);
      input.destroy();
      reject(error);
    };
    const timer = setTimeout(() => {
      fail(new Error('timed out reading the address'));
    }, timeoutMs);
    input.on('data', (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > MAX_INPUT_BYTES) fail(new Error('address too long'));
      else chunks.push(chunk);
    });
    input.on('error', fail);
    input.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8').trim());
    });
  });
}

async function main(): Promise<void> {
  try {
    const address = await readAddress(process.stdin);
    process.stdout.write((await isAnsweringL2ping(address, runCommand)) ? 'here\n' : 'away\n');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.stdout.write(`error ${message.replaceAll('\n', ' ')}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
