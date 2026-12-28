/* eslint-disable sonarjs/no-hardcoded-ip -- made-up addresses of the AWDL interface */
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { encodeRecords, ipv6Bytes, isAskingFor, linkLocal, parseQuestions, Responder } from './airdrop-mdns.ts';
import type { MdnsSocket } from './airdrop-mdns.ts';

const ADDRESS = 'fe80::1c2d:3eff:fe4f:5a6b';
const IDENTITY = { id: '0123456789ab', host: 'the-max-mix-4', address: ADDRESS, port: 8771 };

const name = (text: string) =>
  Buffer.concat([
    ...text.split('.').map(label => Buffer.from([label.length, ...Buffer.from(label)])),
    Buffer.from([0])
  ]);
const PTR = 12;
/** A packet with one question. */
const question = (text: string) =>
  Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), name(text), Buffer.from([0, PTR, 0, 1])]);

const ANY = 255;

/** One record as it must stand in the packet. */
const record = (owner: string, type: number, recordClass: number, ttl: number, data: Buffer) => {
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(type, 0);
  fixed.writeUInt16BE(recordClass, 2);
  fixed.writeUInt32BE(ttl, 4);
  fixed.writeUInt16BE(data.length, 8);
  return Buffer.concat([name(owner), fixed, data]);
};

const info = (address: string) => ({ address, family: 'IPv6' });

describe('linkLocal', () => {
  it('finds the link-local address of the one interface', () => {
    const interfaces = {
      eth0: [info('fe80::1')],
      awdl0: [info('2001:db8::1'), info(ADDRESS)]
    } as unknown as Parameters<typeof linkLocal>[0];
    expect(linkLocal(interfaces, 'awdl0')).toBe(ADDRESS);
    expect(linkLocal(interfaces, 'wlan0')).toBeNull();
  });
});

describe('ipv6Bytes', () => {
  it('spells an address out', () => {
    expect(ipv6Bytes(ADDRESS).toString('hex')).toBe('fe800000000000001c2d3efffe4f5a6b');
    expect(ipv6Bytes('1:2:3:4:5:6:7:8').toString('hex')).toBe('00010002000300040005000600070008');
    expect(ipv6Bytes('::1').toString('hex')).toBe(`${'0'.repeat(31)}1`);
  });
});

const INSTANCE = '0123456789ab._airdrop._tcp.local';
const HOST = 'the-max-mix-4.local';
const FLUSH = 0x80_01;
/** Priority 0, weight 0 and port 8771. */
const SERVICE_START = Buffer.from([0, 0, 0, 0, 0x22, 0x43]);

/** The whole answer, with these times to live. */
function expected({ short, long }: { short: number; long: number }): Buffer {
  const service = name('_airdrop._tcp.local');
  const target = Buffer.concat([SERVICE_START, name(HOST)]);
  const text = Buffer.concat([Buffer.from([9]), Buffer.from('flags=136')]);
  return Buffer.concat([
    Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 5, 0, 0, 0, 0]),
    record('_airdrop._tcp.local', 12, 1, long, name(INSTANCE)),
    record('_services._dns-sd._udp.local', 12, 1, long, service),
    record(INSTANCE, 33, FLUSH, short, target),
    record(INSTANCE, 16, FLUSH, long, text),
    record(HOST, 28, FLUSH, short, ipv6Bytes(ADDRESS))
  ]);
}

describe('encodeRecords', () => {
  it('puts all five records in one answer', () => {
    expect(encodeRecords(IDENTITY).toString('hex')).toBe(expected({ short: 120, long: 4500 }).toString('hex'));
  });

  it('says goodbye with a TTL of 0', () => {
    expect(encodeRecords(IDENTITY, true).toString('hex')).toBe(expected({ short: 0, long: 0 }).toString('hex'));
  });
});

describe('parseQuestions', () => {
  it('reads questions, compressed names among them', () => {
    const first = question('_airdrop._tcp.local');
    first[5] = 2;
    // The second name is "x" and then a pointer to "_tcp.local" in the first.
    const second = Buffer.from([1, 120, 0xc0, 12 + 9, 0, ANY, 0x80, 1]);
    expect(parseQuestions(Buffer.concat([first, second]))).toEqual([
      { name: '_airdrop._tcp.local', type: PTR },
      { name: 'x._tcp.local', type: ANY }
    ]);
  });

  it('finds none in an answer', () => {
    expect(parseQuestions(encodeRecords(IDENTITY))).toEqual([]);
  });

  it.each([
    ['a pointer to itself', Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 12, 0, 1, 0, 1])],
    ['two pointers in a ring', Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 14, 0xc0, 12, 0, 1, 0, 1])],
    ['a label past the end', Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 60, 65])],
    ['a question cut short', question('a.local').subarray(0, -2)],
    ['a packet too short for its header', Buffer.from([0, 0, 0])]
  ])('finds none after %s', (_name, packet) => {
    expect(parseQuestions(packet)).toEqual([]);
  });
});

describe('isAskingFor', () => {
  it.each([
    ['_airdrop._tcp.local', PTR, true],
    ['_AirDrop._TCP.local', ANY, true],
    ['_services._dns-sd._udp.local', PTR, true],
    ['0123456789ab._airdrop._tcp.local', 33, true],
    ['0123456789ab._airdrop._tcp.local', 16, true],
    ['the-max-mix-4.local', 28, true],
    ['the-max-mix-4.local', 1, false],
    ['_airplay._tcp.local', PTR, false]
  ])('%s, type %d: %s', (asked, type, isOurs) => {
    expect(isAskingFor(IDENTITY, [{ name: asked, type }])).toBe(isOurs);
  });
});

function setup() {
  const sent: Buffer[] = [];
  const handlers: ((packet: Buffer) => void)[] = [];
  const socket: MdnsSocket = {
    send: packet => {
      sent.push(packet);
      return Promise.resolve();
    },
    onPacket: handler => {
      handlers.push(handler);
    },
    close: vi.fn()
  };
  const hear = (packet: Buffer) => {
    for (const handler of handlers) handler(packet);
  };
  return { responder: new Responder(IDENTITY, socket), sent, hear, socket };
}

describe('Responder', () => {
  it('announces at the start and every two seconds, and says goodbye once', async () => {
    vi.useFakeTimers();
    try {
      const { responder, sent, socket } = setup();
      await responder.start();
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(6000);
      expect(sent).toHaveLength(4);
      await responder.stop();
      await vi.advanceTimersByTimeAsync(6000);
      expect(sent).toHaveLength(5);
      expect(sent[4]).toEqual(encodeRecords(IDENTITY, true));
      expect(socket.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers a question for it, and not every one of a flood', async () => {
    vi.useFakeTimers();
    try {
      const { responder, sent, hear } = setup();
      await responder.start();
      await vi.advanceTimersByTimeAsync(500);
      hear(question('_airplay._tcp.local'));
      expect(sent).toHaveLength(1);
      for (let count = 0; count < 50; count += 1) hear(question('_airdrop._tcp.local'));
      expect(sent).toHaveLength(2);
      await responder.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
