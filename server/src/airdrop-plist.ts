// Binary property lists (`bplist00`), which AirDrop's requests and answers are: a reader for what a sender asks, and a
// writer for the few fields of an answer. A list is a table of objects that name each other by number, so a reader that
// trusts it can be sent round in a circle, or made to build far more than it was given. This one reads each object once,
// goes only so deep, and stops when the objects together claim more bytes than there are.

export type PlistValue =
  boolean | number | bigint | string | Date | Buffer | PlistValue[] | Map<string, PlistValue> | { uid: number } | null;

const MAGIC = 'bplist00';
const TRAILER_BYTES = 32;
const MAX_DEPTH = 32;
const MAX_OBJECTS = 20_000;
/** Dates count from the start of 2001. */
const EPOCH_MS = Date.UTC(2001, 0, 1);

class PlistError extends Error {
  constructor(why: string) {
    super(`Not a property list: ${why}`);
  }
}

/** The big-endian whole number that `bytes` are; at most MAX_SAFE_INTEGER, as it is a size or a place in the list. */
function wholeNumber(bytes: Buffer): number {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  if (!Number.isSafeInteger(value)) throw new PlistError('a number is too large');
  return value;
}

/** An integer object's value: signed from 8 bytes on, as shorter ones never are. */
// eslint-disable-next-line sonarjs/function-return-type -- a bigint only when it does not fit a number
function integer(bytes: Buffer): number | bigint {
  if (bytes.length < 8) return wholeNumber(bytes);
  const value = BigInt.asIntN(bytes.length * 8, BigInt(`0x${bytes.toString('hex')}`));
  const small = Number(value);
  return Number.isSafeInteger(small) ? small : value;
}

function utf16(bytes: Buffer): string {
  return Buffer.from(bytes).swap16().toString('utf16le');
}

class Reader {
  private readonly bytes: Buffer;
  /** Where the objects end and the table of their places begins. */
  private readonly end: number;
  private readonly count: number;
  private readonly offsetSize: number;
  private readonly refSize: number;
  private readonly top: number;
  /** What each object was read as; `reading` while it is not done, which a circle comes back to. */
  private readonly done = new Map<number, 'reading' | { value: PlistValue }>();
  private budget: number;

  constructor(bytes: Buffer) {
    if (bytes.length < MAGIC.length + TRAILER_BYTES) throw new PlistError('too short');
    if (bytes.toString('latin1', 0, MAGIC.length) !== MAGIC) throw new PlistError('it does not begin as one');
    const trailer = bytes.subarray(-TRAILER_BYTES);
    this.bytes = bytes;
    this.offsetSize = trailer.readUInt8(6);
    this.refSize = trailer.readUInt8(7);
    this.count = wholeNumber(trailer.subarray(8, 16));
    this.top = wholeNumber(trailer.subarray(16, 24));
    this.end = wholeNumber(trailer.subarray(24, 32));
    this.budget = bytes.length;
    const isSized = [this.offsetSize, this.refSize].every(size => size >= 1 && size <= 8);
    if (!isSized || this.count > MAX_OBJECTS) throw new PlistError('its table is wrong');
    if (this.end + this.count * this.offsetSize > bytes.length - TRAILER_BYTES) {
      throw new PlistError('its table is past the end');
    }
  }

  /** The `size` bytes at `at`, which must be among the objects. */
  private slice(at: number, size: number): Buffer {
    if (at < MAGIC.length || at + size > this.end) throw new PlistError('a value is past the end');
    this.budget -= size;
    if (this.budget < 0) throw new PlistError('its values claim more than it has');
    return this.bytes.subarray(at, at + size);
  }

  /** How many bytes, characters or values the object at `at` has, and where they begin. */
  private length(at: number, info: number): { length: number; start: number } {
    if (info !== 0x0f) return { length: info, start: at + 1 };
    // 15 or more: the number is an integer object of its own.
    const marker = this.slice(at + 1, 1).readUInt8();
    if (marker >> 4 !== 0x1 || (marker & 0x0f) > 3) throw new PlistError('a length is no number');
    const size = 2 ** (marker & 0x0f);
    return { length: wholeNumber(this.slice(at + 2, size)), start: at + 2 + size };
  }

  private refs(start: number, count: number, depth: number): PlistValue[] {
    const bytes = this.slice(start, count * this.refSize);
    return Array.from({ length: count }, (_, index) =>
      this.object(wholeNumber(bytes.subarray(index * this.refSize, (index + 1) * this.refSize)), depth + 1)
    );
  }

  private dict(start: number, count: number, depth: number): Map<string, PlistValue> {
    const values = this.refs(start, count * 2, depth);
    const dict = new Map<string, PlistValue>();
    for (const [index, key] of values.slice(0, count).entries()) {
      if (typeof key !== 'string') throw new PlistError('a key is no text');
      dict.set(key, values[count + index] ?? null);
    }
    return dict;
  }

  private simple(info: number): PlistValue {
    if (info === 0) return null;
    if (info === 8 || info === 9) return info === 9;
    throw new PlistError('a value is of no known kind');
  }

  private real(at: number, info: number): number {
    if (info === 2) return this.slice(at + 1, 4).readFloatBE();
    if (info === 3) return this.slice(at + 1, 8).readDoubleBE();
    throw new PlistError('a number has a wrong size');
  }

  // eslint-disable-next-line sonarjs/function-return-type -- a list holds values of every kind
  private read(at: number, depth: number): PlistValue {
    const marker = this.slice(at, 1).readUInt8();
    const info = marker & 0x0f;
    switch (marker >> 4) {
      case 0x0: {
        return this.simple(info);
      }
      case 0x1: {
        if (info > 4) throw new PlistError('a number has a wrong size');
        return integer(this.slice(at + 1, 2 ** info));
      }
      case 0x2: {
        return this.real(at, info);
      }
      case 0x3: {
        return new Date(EPOCH_MS + this.real(at, info) * 1000);
      }
      case 0x4: {
        const { length, start } = this.length(at, info);
        return this.slice(start, length);
      }
      case 0x5: {
        const { length, start } = this.length(at, info);
        return this.slice(start, length).toString('latin1');
      }
      case 0x6: {
        const { length, start } = this.length(at, info);
        return utf16(this.slice(start, length * 2));
      }
      case 0x8: {
        return { uid: wholeNumber(this.slice(at + 1, info + 1)) };
      }
      case 0xa: {
        const { length, start } = this.length(at, info);
        return this.refs(start, length, depth);
      }
      case 0xd: {
        const { length, start } = this.length(at, info);
        return this.dict(start, length, depth);
      }
      default: {
        throw new PlistError('a value is of no known kind');
      }
    }
  }

  private object(index: number, depth: number): PlistValue {
    const known = this.done.get(index);
    if (known === 'reading') throw new PlistError('a value holds itself');
    if (known) return known.value;
    if (index >= this.count) throw new PlistError('a value is not in its table');
    if (depth > MAX_DEPTH) throw new PlistError('its values are nested too deep');
    this.done.set(index, 'reading');
    const place = this.end + index * this.offsetSize;
    const value = this.read(wholeNumber(this.bytes.subarray(place, place + this.offsetSize)), depth);
    this.done.set(index, { value });
    return value;
  }

  value(): PlistValue {
    return this.object(this.top, 0);
  }
}

/** The value in a binary property list; a dict is a Map. Throws when it is not one. */
export function parsePlist(bytes: Buffer): PlistValue {
  return new Reader(bytes).value();
}

/** `value` in as few whole bytes as a list may use for it. */
function shortest(value: number): { size: number; bytes: Buffer } {
  const size = [1, 2].find(bytes => value < 256 ** bytes) ?? 4;
  const bytes = Buffer.alloc(size);
  bytes.writeUIntBE(value, 0, size);
  return { size, bytes };
}

/** An object's first byte or bytes: its kind, and how many bytes, characters or values it has. */
function lengthMarker(kind: number, length: number): Buffer {
  if (length < 0x0f) return Buffer.from([(kind << 4) | length]);
  const { size, bytes } = shortest(length);
  return Buffer.concat([Buffer.from([(kind << 4) | 0x0f, 0x10 | Math.log2(size)]), bytes]);
}

function encode(value: string | Buffer): Buffer {
  if (typeof value !== 'string') return Buffer.concat([lengthMarker(0x4, value.length), value]);
  if (/^\p{ASCII}*$/u.test(value)) {
    return Buffer.concat([lengthMarker(0x5, value.length), Buffer.from(value, 'latin1')]);
  }
  return Buffer.concat([lengthMarker(0x6, value.length), Buffer.from(value, 'utf16le').swap16()]);
}

/** A binary property list of one dict with text and data in it, at most 100 of them. */
export function writePlist(values: Record<string, string | Buffer>): Buffer {
  const entries = Object.entries(values);
  // Each reference below is one byte.
  if (entries.length > 100) throw new RangeError('Too many values for a property list');
  // The dict is object 0, its keys come next, and then their values.
  const refs = Array.from({ length: entries.length * 2 }, (_, index) => index + 1);
  const objects = [
    Buffer.concat([lengthMarker(0xd, entries.length), Buffer.from(refs)]),
    ...entries.map(([key]) => encode(key)),
    ...entries.map(([, value]) => encode(value))
  ];
  const offsets: number[] = [];
  let end = MAGIC.length;
  for (const object of objects) {
    offsets.push(end);
    end += object.length;
  }
  const { size } = shortest(end);
  const table = Buffer.alloc(objects.length * size);
  for (const [index, offset] of offsets.entries()) table.writeUIntBE(offset, index * size, size);
  const trailer = Buffer.alloc(TRAILER_BYTES);
  trailer.writeUInt8(size, 6);
  trailer.writeUInt8(1, 7);
  trailer.writeUInt32BE(objects.length, 12);
  trailer.writeUInt32BE(end, 28);
  return Buffer.concat([Buffer.from(MAGIC), ...objects, table, trailer]);
}
