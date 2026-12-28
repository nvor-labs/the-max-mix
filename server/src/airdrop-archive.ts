// What an AirDrop upload is packed in: finds the picture in it as the bytes arrive, in memory only.
//
// Every current iPhone sends DVZip: a run of blocks, each with a 4-byte length in front. Its top bit says whether the
// block is as it is (set) or a zlib stream (clear), and the unpacked blocks together are a cpio archive. Older senders
// send the cpio archive itself, gzipped or not. The archive is the old portable format (odc): for each file 76 bytes of
// octal digits, its name and its data, with nothing in between, and an entry named TRAILER!!! at the end. An iPhone's
// holds the file and a twin with its Mac metadata, whose name begins with `._`.
import path from 'node:path';
import { createGunzip, inflateSync } from 'node:zlib';
import type { Gunzip } from 'node:zlib';

/** A screenshot of an iPhone is well under this. */
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** The most an upload may be, and the most it may unpack to. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_NAME_BYTES = 1024;

/** In front of a DVZip block: this bit for one that is stored as it is. */
const STORED = 0x80_00_00_00;

const CPIO_HEADER_BYTES = 76;
const CPIO_TRAILER = 'TRAILER!!!';
/** The bits of a file's mode that say what it is, and their value for a regular file. */
const KIND_BITS = 0o17_0000;
const REGULAR_FILE = 0o10_0000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);
const GZIP_START = Buffer.from([0x1f, 0x8b]);

export type PictureType = 'png' | 'jpeg';
export type ArchiveKind = 'dvzip' | 'cpio';

/** The picture, or why there is none: `size` for over a limit, `type` for anything that is no picture. */
export type ArchiveResult =
  { ok: true; type: PictureType; data: Buffer } | { ok: false; reason: 'type' | 'size'; detail: string };

/** What picture `data` is by its first bytes, or null. */
export function pictureType(data: Buffer): PictureType | null {
  if (data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'png';
  return data.subarray(0, JPEG_START.length).equals(JPEG_START) ? 'jpeg' : null;
}

/** How an upload with this Content-Type is packed, or null when AirDrop has no such type. */
export function archiveKind(contentType: string | undefined): ArchiveKind | null {
  const type = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  if (type === 'application/x-dvzip') return 'dvzip';
  return type === 'application/x-cpio' ? 'cpio' : null;
}

class ArchiveError extends Error {
  readonly reason: 'type' | 'size';

  constructor(reason: 'type' | 'size', message: string) {
    super(message);
    this.reason = reason;
  }
}

/** Bytes that wait until there are enough of them. */
class Pending {
  private chunks: Buffer[] = [];
  size = 0;

  add(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
  }

  /** Takes the first `count` bytes, or null while there are fewer. */
  take(count: number): Buffer | null {
    if (this.size < count) return null;
    const [first] = this.chunks;
    // The common case, which joins nothing: they are all in the first chunk.
    const all = first && first.length >= count ? first : Buffer.concat(this.chunks);
    this.chunks = all === first ? this.chunks.slice(1) : [];
    this.size -= count;
    if (all.length > count) this.chunks.unshift(all.subarray(count));
    return all.subarray(0, count);
  }

  /** Takes all there is, but at most `count` bytes. */
  takeUpTo(count: number): Buffer {
    const [first] = this.chunks;
    return first ? (this.take(Math.min(count, first.length)) ?? first) : Buffer.alloc(0);
  }
}

interface Entry {
  isFile: boolean;
  nameSize: number;
  size: number;
}

/** What a cpio entry's 76 bytes say. */
function parseHeader(header: Buffer): Entry {
  const text = header.toString('latin1');
  if (!/^070707[0-7]{70}$/.test(text)) throw new ArchiveError('type', 'not a cpio archive');
  const field = (start: number, digits: number) => Number.parseInt(text.slice(start, start + digits), 8);
  const nameSize = field(59, 6);
  if (nameSize < 2 || nameSize > MAX_NAME_BYTES) throw new ArchiveError('type', 'a file name with a wrong length');
  return { isFile: (field(18, 6) & KIND_BITS) === REGULAR_FILE, nameSize, size: field(65, 11) };
}

/** Reads a cpio archive as it arrives, and keeps the first file that is not a `._` twin. */
class Cpio {
  private readonly pending = new Pending();
  private unpacked = 0;
  private entry: Entry | undefined;
  /** The data of the entry being read that is still to come, and where it goes when it is the picture's. */
  private body: { left: number; kept: Buffer[] | null } | undefined;
  private picture: Buffer | undefined;

  private isTrailer(entry: Entry, nameBytes: Buffer): boolean {
    const name = nameBytes.subarray(0, -1).toString('utf8');
    if (name === CPIO_TRAILER) return true;
    const isPicture = entry.isFile && this.picture === undefined && !path.posix.basename(name).startsWith('._');
    if (isPicture && entry.size > MAX_PICTURE_BYTES) throw new ArchiveError('size', 'the picture is over 5 MB');
    this.entry = undefined;
    this.body = { left: entry.size, kept: isPicture ? [] : null };
    return false;
  }

  private isBodyRead(body: { left: number; kept: Buffer[] | null }): boolean {
    while (body.left > 0) {
      const part = this.pending.takeUpTo(body.left);
      if (part.length === 0) return false;
      body.left -= part.length;
      body.kept?.push(part);
    }
    if (body.kept) this.picture = Buffer.concat(body.kept);
    this.body = undefined;
    return true;
  }

  /** Reads the next part of the archive, as far as it is there. */
  private step(): 'more' | 'waiting' | 'done' {
    if (this.body) return this.isBodyRead(this.body) ? 'more' : 'waiting';
    if (this.entry) {
      const name = this.pending.take(this.entry.nameSize);
      if (!name) return 'waiting';
      return this.isTrailer(this.entry, name) ? 'done' : 'more';
    }
    const header = this.pending.take(CPIO_HEADER_BYTES);
    if (!header) return 'waiting';
    this.entry = parseHeader(header);
    return 'more';
  }

  /** Reads on; true once the trailer has been read. */
  isDoneAfter(chunk: Buffer): boolean {
    this.unpacked += chunk.length;
    if (this.unpacked > MAX_UPLOAD_BYTES) throw new ArchiveError('size', 'it unpacks to more than 8 MB');
    this.pending.add(chunk);
    let step = this.step();
    while (step === 'more') step = this.step();
    return step === 'done';
  }

  result(): ArchiveResult {
    const type = this.picture ? pictureType(this.picture) : null;
    return type && this.picture
      ? { ok: true, type, data: this.picture }
      : { ok: false, reason: 'type', detail: this.picture ? 'the file is no picture' : 'it holds no file' };
  }
}

/** Unpacks DVZip's blocks as they arrive. */
class Dvzip {
  private readonly pending = new Pending();
  private block: { isStored: boolean; left: number } | undefined;

  /** Starts on the next block; false while its length is not there yet. */
  private hasBlock(): boolean {
    if (this.block) return true;
    const word = this.pending.take(4)?.readUInt32BE();
    if (word === undefined) return false;
    this.block = { isStored: word >= STORED, left: word % STORED };
    if (this.block.left > MAX_UPLOAD_BYTES) throw new ArchiveError('size', 'a block is over 8 MB');
    return true;
  }

  /** What is there of the block: any part of a stored one, but only the whole of a packed one. Null to wait for more. */
  private next(): Buffer | null {
    if (!this.hasBlock() || !this.block) return null;
    const { isStored, left } = this.block;
    const part = isStored ? this.pending.takeUpTo(left) : this.pending.take(left);
    if (!part || (left > 0 && part.length === 0)) return null;
    this.block = part.length === left ? undefined : { isStored, left: left - part.length };
    return isStored || left === 0 ? part : inflate(part);
  }

  /** What `chunk` completes, unpacked, one part after the other. */
  *unpack(chunk: Buffer): Generator<Buffer> {
    this.pending.add(chunk);
    for (let part = this.next(); part; part = this.next()) yield part;
  }
}

function inflate(bytes: Buffer): Buffer {
  try {
    return inflateSync(bytes, { maxOutputLength: MAX_UPLOAD_BYTES });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new ArchiveError('size', 'a block unpacks to more than 8 MB');
    }
    throw new ArchiveError('type', 'a block is no zlib stream');
  }
}

/**
 * Reads an upload as it arrives and calls `done` once: as soon as the archive's trailer has been read, whether or not
 * the upload has ended, or when it cannot hold a picture. What is written after that is dropped.
 */
export class ArchiveReader {
  private readonly kind: ArchiveKind;
  private readonly done: (result: ArchiveResult) => void;
  private readonly cpio = new Cpio();
  private readonly dvzip = new Dvzip();
  /** The first bytes of a cpio upload, until there are enough to see whether it is gzipped. */
  private readonly start = new Pending();
  private isStarted = false;
  private gunzip: Gunzip | undefined;
  private isDone = false;

  constructor(kind: ArchiveKind, done: (result: ArchiveResult) => void) {
    this.kind = kind;
    this.done = done;
  }

  private finish(result: ArchiveResult): void {
    if (this.isDone) return;
    this.isDone = true;
    this.gunzip?.destroy();
    this.done(result);
  }

  /** Runs one step of reading; what it throws is the result. */
  private attempt(step: () => void): void {
    if (this.isDone) return;
    try {
      step();
    } catch (error) {
      if (!(error instanceof ArchiveError)) throw error;
      this.finish({ ok: false, reason: error.reason, detail: error.message });
    }
  }

  private unpacked(bytes: Buffer): void {
    if (!this.isDone && this.cpio.isDoneAfter(bytes)) this.finish(this.cpio.result());
  }

  private startGunzip(): Gunzip {
    const gunzip = createGunzip();
    gunzip.on('data', (bytes: Buffer) => {
      this.attempt(() => {
        this.unpacked(bytes);
      });
    });
    gunzip.on('error', () => {
      this.finish({ ok: false, reason: 'type', detail: 'a broken gzip stream' });
    });
    gunzip.on('end', () => {
      this.cutShort();
    });
    return gunzip;
  }

  private writeCpio(chunk: Buffer): void {
    let bytes = chunk;
    if (!this.isStarted) {
      this.start.add(chunk);
      const all = this.start.take(Math.max(this.start.size, GZIP_START.length));
      if (!all) return;
      this.isStarted = true;
      bytes = all;
      if (all.subarray(0, GZIP_START.length).equals(GZIP_START)) this.gunzip = this.startGunzip();
    }
    if (this.gunzip) this.gunzip.write(bytes);
    else this.unpacked(bytes);
  }

  private cutShort(): void {
    this.finish({ ok: false, reason: 'type', detail: 'it ended before its archive did' });
  }

  write(chunk: Buffer): void {
    this.attempt(() => {
      if (this.kind === 'cpio') {
        this.writeCpio(chunk);
        return;
      }
      for (const bytes of this.dvzip.unpack(chunk)) this.unpacked(bytes);
    });
  }

  /** The upload has ended. */
  end(): void {
    if (this.isDone) return;
    // What is still in gunzip comes first, and then its own end.
    if (this.gunzip) this.gunzip.end();
    else this.cutShort();
  }

  /** Gives up without a result: the sender has gone. */
  destroy(): void {
    this.isDone = true;
    this.gunzip?.destroy();
  }
}
