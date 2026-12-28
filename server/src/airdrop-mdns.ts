// How a phone finds the kiosk in its AirDrop sheet: a small mDNS responder, on the AWDL interface alone. avahi-daemon
// answers for the Pi on its own networks, but it cannot be relied on here: a sender asks while it listens on another
// radio channel, so its questions rarely arrive. This one therefore says what it has every two seconds, asked or not,
// and answers the questions it does hear.
import { createSocket } from 'node:dgram';
import type { NetworkInterfaceInfo } from 'node:os';

const MDNS_PORT = 5353;
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- mDNS's own address, the same on every network
const MDNS_GROUP = 'ff02::fb';
const HOP_LIMIT = 255;
const ANNOUNCE_MS = 2000;
/** The least time between two answers, so a flood of questions is not answered with one. */
const ANSWER_GAP_MS = 250;

const SERVICE = '_airdrop._tcp.local';
const SERVICES = '_services._dns-sd._udp.local';

const TYPE = { ptr: 12, txt: 16, aaaa: 28, srv: 33, any: 255 } as const;
const CLASS_IN = 1;
/** On a record only this kiosk has: whoever remembers another value forgets it. */
const CACHE_FLUSH = 0x80_00;
/** In seconds: short for what names the host, long for the rest. */
const HOST_TTL = 120;
const OTHER_TTL = 4500;
/** An answer, and one from whoever the records belong to. */
const RESPONSE_FLAGS = 0x84_00;
const HEADER_BYTES = 12;
const MAX_QUESTIONS = 32;
/** The most labels a name may have. */
const MAX_LABELS = 127;

/** What AirDrop's senders are told: the flags the proof of this feature was made with. */
const TXT = 'flags=136';

export interface MdnsIdentity {
  /** The kiosk's AirDrop ID: 12 hexadecimal digits. */
  id: string;
  /** The Pi's host name, without `.local`. */
  host: string;
  /** Its link-local IPv6 address on the AWDL interface. */
  address: string;
  port: number;
}

interface Question {
  name: string;
  type: number;
}

/** The link-local IPv6 address of the interface `name`, or null when it has none. */
export function linkLocal(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>, name: string): string | null {
  const found = interfaces[name]?.find(({ family, address }) => family === 'IPv6' && /^fe[89ab]/i.test(address));
  return found?.address ?? null;
}

/** The numbers in a part of an IPv6 address. */
const groups = (text: string): number[] =>
  text === '' ? [] : text.split(':').map(group => Number.parseInt(group, 16));

/** The 16 bytes of an IPv6 address written without a scope. */
export function ipv6Bytes(address: string): Buffer {
  const [head = '', tail = ''] = address.split('::', 2);
  const first = groups(head);
  const last = groups(tail);
  const zeros = Array.from({ length: Math.max(0, 8 - first.length - last.length) }, () => 0);
  const bytes = Buffer.alloc(16);
  for (const [index, group] of [...first, ...zeros, ...last].slice(0, 8).entries()) {
    bytes.writeUInt16BE(group, index * 2);
  }
  return bytes;
}

function encodeName(name: string): Buffer {
  const labels = name.split('.').map(label => {
    const bytes = Buffer.from(label).subarray(0, 63);
    return Buffer.concat([Buffer.from([bytes.length]), bytes]);
  });
  return Buffer.concat([...labels, Buffer.from([0])]);
}

interface Names {
  instance: string;
  host: string;
}

const namesOf = ({ id, host }: MdnsIdentity): Names => ({ instance: `${id}.${SERVICE}`, host: `${host}.local` });

function encodeRecord(name: string, type: number, ttl: number, data: Buffer): Buffer {
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(type, 0);
  fixed.writeUInt16BE(type === TYPE.ptr ? CLASS_IN : CLASS_IN | CACHE_FLUSH, 2);
  fixed.writeUInt32BE(ttl, 4);
  fixed.writeUInt16BE(data.length, 8);
  return Buffer.concat([encodeName(name), fixed, data]);
}

/** All the kiosk's records as one answer; `isGoodbye` gives them no time to live, so whoever has them forgets them. */
export function encodeRecords(identity: MdnsIdentity, isGoodbye = false): Buffer {
  const { instance, host } = namesOf(identity);
  // Priority and weight are 0.
  const target = Buffer.alloc(6);
  target.writeUInt16BE(identity.port, 4);
  const hostTtl = isGoodbye ? 0 : HOST_TTL;
  const ttl = isGoodbye ? 0 : OTHER_TTL;
  const records = [
    encodeRecord(SERVICE, TYPE.ptr, ttl, encodeName(instance)),
    encodeRecord(SERVICES, TYPE.ptr, ttl, encodeName(SERVICE)),
    encodeRecord(instance, TYPE.srv, hostTtl, Buffer.concat([target, encodeName(host)])),
    encodeRecord(instance, TYPE.txt, ttl, Buffer.concat([Buffer.from([TXT.length]), Buffer.from(TXT)])),
    encodeRecord(host, TYPE.aaaa, hostTtl, ipv6Bytes(identity.address))
  ];
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt16BE(RESPONSE_FLAGS, 2);
  header.writeUInt16BE(records.length, 6);
  return Buffer.concat([header, ...records]);
}

/** The label at `at`, or null when it is too long or goes past the end. */
function readLabel(packet: Buffer, at: number, length: number): string | null {
  const end = at + 1 + length;
  return length > 63 || end > packet.length ? null : packet.toString('utf8', at + 1, end);
}

/** The name at `start` and where what follows it begins; null for one that is not valid. */
function readName(packet: Buffer, start: number): { name: string; next: number } | null {
  const labels: string[] = [];
  let at = start;
  let next: number | undefined;
  /** A pointer may only go back, and further back each time, so a name always ends. */
  let limit = start;
  for (let length = packet[at]; length !== undefined; length = packet[at]) {
    if (length === 0) return { name: labels.join('.'), next: next ?? at + 1 };
    if (length >= 0xc0) {
      // The rest of a name that is written earlier in the packet.
      next ??= at + 2;
      at = (length % 64) * 256 + (packet[at + 1] ?? 0);
      if (at >= limit) return null;
      limit = at;
    } else {
      const label = readLabel(packet, at, length);
      if (label === null || labels.length === MAX_LABELS) return null;
      labels.push(label);
      at += 1 + length;
    }
  }
  return null;
}

/** What a packet asks, up to the first thing in it that is not valid; nothing for an answer. */
export function parseQuestions(packet: Buffer): Question[] {
  // The top bit of the flags is set in an answer; the next four are 0 in an ordinary question.
  if (packet.length < HEADER_BYTES || (packet.readUInt8(2) & 0xf8) !== 0) return [];
  const count = Math.min(packet.readUInt16BE(4), MAX_QUESTIONS);
  const questions: Question[] = [];
  let at = HEADER_BYTES;
  while (questions.length < count) {
    const read = readName(packet, at);
    if (!read || read.next + 4 > packet.length) return questions;
    questions.push({ name: read.name, type: packet.readUInt16BE(read.next) });
    at = read.next + 4;
  }
  return questions;
}

/** Whether one of `questions` is for a record of the kiosk's. */
export function isAskingFor(identity: MdnsIdentity, questions: Question[]): boolean {
  const { instance, host } = namesOf(identity);
  const ours = new Map<string, number[]>([
    [SERVICE, [TYPE.ptr]],
    [SERVICES, [TYPE.ptr]],
    [instance.toLowerCase(), [TYPE.srv, TYPE.txt]],
    [host.toLowerCase(), [TYPE.aaaa]]
  ]);
  return questions.some(({ name, type }) => {
    const types = ours.get(name.toLowerCase());
    return types !== undefined && (type === TYPE.any || types.includes(type));
  });
}

export interface MdnsSocket {
  /** Sends a packet to the mDNS group. */
  send: (packet: Buffer) => Promise<void>;
  onPacket: (handler: (packet: Buffer) => void) => void;
  close: () => void;
}

/** The socket the responder uses on the Pi: port 5353 and the mDNS group, on `interfaceName` only. */
export async function openMdnsSocket(interfaceName: string): Promise<MdnsSocket> {
  // avahi-daemon has the port open too.
  const socket = createSocket({ type: 'udp6', reuseAddr: true, reusePort: true, ipv6Only: true });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(MDNS_PORT, () => {
      socket.off('error', reject);
      resolve();
    });
  });
  socket.on('error', error => {
    console.error(`mDNS: ${error.message}`);
  });
  socket.addMembership(MDNS_GROUP, `::%${interfaceName}`);
  socket.setMulticastInterface(`::%${interfaceName}`);
  socket.setMulticastTTL(HOP_LIMIT);
  // Not to this Pi's own sockets: avahi-daemon would hear its own host name from someone else.
  socket.setMulticastLoopback(false);
  return {
    send: packet =>
      new Promise((resolve, reject) => {
        socket.send(packet, MDNS_PORT, `${MDNS_GROUP}%${interfaceName}`, error => {
          if (error) reject(error);
          else resolve();
        });
      }),
    onPacket: handler => {
      // The port is open on every interface; a link-local sender's address names the one it came in on.
      socket.on('message', (packet, { address }) => {
        if (address.endsWith(`%${interfaceName}`)) handler(packet);
      });
    },
    close: () => {
      socket.close();
    }
  };
}

/** Says what the kiosk has at the start, every two seconds and when asked, until it is stopped. */
export class Responder {
  private readonly identity: MdnsIdentity;
  private readonly socket: MdnsSocket;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastSent = 0;

  constructor(identity: MdnsIdentity, socket: MdnsSocket) {
    this.identity = identity;
    this.socket = socket;
  }

  private announce(): Promise<void> {
    this.lastSent = Date.now();
    return this.socket.send(encodeRecords(this.identity));
  }

  /** Announces; one that fails is only logged, as the next is two seconds away. */
  private async announceQuietly(): Promise<void> {
    try {
      await this.announce();
    } catch (error) {
      console.error(`mDNS: could not announce: ${String(error)}`);
    }
  }

  /** Resolves once the first announcement is out, and rejects when it could not be sent. */
  async start(): Promise<void> {
    this.socket.onPacket(packet => {
      if (this.timer === undefined || Date.now() - this.lastSent < ANSWER_GAP_MS) return;
      if (isAskingFor(this.identity, parseQuestions(packet))) void this.announceQuietly();
    });
    await this.announce();
    this.timer = setInterval(() => void this.announceQuietly(), ANNOUNCE_MS);
  }

  /** Says goodbye and closes the socket. */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    try {
      await this.socket.send(encodeRecords(this.identity, true));
    } catch (error) {
      console.error(`mDNS: could not say goodbye: ${String(error)}`);
    }
    this.socket.close();
  }
}
