// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ArchiveReader, archiveKind, MAX_PICTURE_BYTES, pictureType } from './airdrop-archive.ts';
import type { ArchiveKind, ArchiveResult } from './airdrop-archive.ts';
import { cpioArchive, cpioEntry, dvzipBlock, jpegBytes, pngBytes } from './fixtures.ts';

const PNG = pngBytes(5000);
const FOLDER = cpioEntry('.', undefined, 0o04_0755);
const TWIN = cpioEntry('./._IMG_8081.PNG', Buffer.from('twin'));
const NO_PICTURE = cpioEntry('a.png', Buffer.from('hello'));
const ARCHIVE = cpioArchive(FOLDER, TWIN, cpioEntry('./IMG_8081.PNG', PNG));

/** Reads `bytes` in pieces of `size`, and then the end. */
function read(kind: ArchiveKind, bytes: Buffer, size = bytes.length): Promise<ArchiveResult> {
  return new Promise(resolve => {
    const reader = new ArchiveReader(kind, resolve);
    for (let at = 0; at < bytes.length; at += size) reader.write(bytes.subarray(at, at + size));
    reader.end();
  });
}

describe('pictureType', () => {
  it('goes by the first bytes', () => {
    expect(pictureType(pngBytes())).toBe('png');
    expect(pictureType(jpegBytes())).toBe('jpeg');
    expect(pictureType(Buffer.from('GIF89a'))).toBeNull();
    expect(pictureType(Buffer.alloc(0))).toBeNull();
  });
});

describe('archiveKind', () => {
  it('knows the two kinds a sender uses, whatever else the header says', () => {
    expect(archiveKind('application/x-dvzip')).toBe('dvzip');
    expect(archiveKind('Application/X-CPIO; charset=binary')).toBe('cpio');
    expect(archiveKind('image/png')).toBeNull();
    expect(archiveKind(undefined)).toBeNull();
  });
});

describe('ArchiveReader', () => {
  it.each([1, 7, 100_000])('finds the picture in a DVZip upload that comes %d bytes at a time', async size => {
    const middle = Math.floor(ARCHIVE.length / 2);
    const upload = Buffer.concat([
      dvzipBlock(ARCHIVE.subarray(0, 50), false),
      dvzipBlock(ARCHIVE.subarray(50, middle), true),
      dvzipBlock(ARCHIVE.subarray(middle), true)
    ]);
    await expect(read('dvzip', upload, size)).resolves.toEqual({ ok: true, type: 'png', data: PNG });
  });

  it.each([1, 100_000])('finds it in a plain and in a gzipped cpio archive, %d bytes at a time', async size => {
    const found = { ok: true, type: 'png', data: PNG };
    await expect(read('cpio', ARCHIVE, size)).resolves.toEqual(found);
    await expect(read('cpio', gzipSync(ARCHIVE), size)).resolves.toEqual(found);
  });

  it('is done at the trailer, before the end of the upload', () => {
    const results: ArchiveResult[] = [];
    const reader = new ArchiveReader('dvzip', result => {
      results.push(result);
    });
    reader.write(dvzipBlock(ARCHIVE.subarray(0, -200), false));
    expect(results).toMatchObject([{ ok: true, type: 'png' }]);
    reader.write(Buffer.from('whatever comes after'));
    reader.end();
    expect(results).toHaveLength(1);
  });

  it('takes the first picture, not the files after it', async () => {
    const first = cpioEntry('a.jpg', jpegBytes());
    const archive = cpioArchive(first, cpioEntry('b.png', pngBytes()));
    await expect(read('cpio', archive)).resolves.toMatchObject({ ok: true, type: 'jpeg' });
  });

  it.each([
    ['a file that is no picture', cpioArchive(NO_PICTURE)],
    ['no file at all', cpioArchive(FOLDER, TWIN)],
    ['something that is no archive', Buffer.alloc(600, 65)],
    ['an archive cut short', ARCHIVE.subarray(0, 3000)],
    ['a header that is not octal', Buffer.from(`070707${'9'.repeat(70)}`)],
    ['a name with no length', Buffer.from(`070707${'0'.repeat(70)}`)],
    ['a broken gzip stream', Buffer.concat([gzipSync(ARCHIVE).subarray(0, 40), Buffer.alloc(100, 255)])],
    ['nothing', Buffer.alloc(0)]
  ])('refuses %s', async (_name, upload) => {
    await expect(read('cpio', upload)).resolves.toMatchObject({ ok: false, reason: 'type' });
  });

  it('refuses a DVZip block that is not a zlib stream', async () => {
    await expect(read('dvzip', Buffer.from([0, 0, 0, 4, 1, 2, 3, 4]))).resolves.toMatchObject({ reason: 'type' });
  });

  it('refuses a picture over 5 MB by the size its header gives, without waiting for it', () => {
    const results: ArchiveResult[] = [];
    const reader = new ArchiveReader('cpio', result => {
      results.push(result);
    });
    reader.write(cpioEntry('big.png', pngBytes(MAX_PICTURE_BYTES + 1)).subarray(0, 100));
    expect(results).toMatchObject([{ ok: false, reason: 'size' }]);
  });

  it('takes a picture of just 5 MB', async () => {
    const archive = cpioArchive(cpioEntry('big.png', pngBytes(MAX_PICTURE_BYTES)));
    await expect(read('cpio', archive)).resolves.toMatchObject({ ok: true });
  });

  it.each(['dvzip', 'cpio'] as const)('refuses a %s upload that unpacks to more than 8 MB', async kind => {
    const huge = cpioArchive(cpioEntry('._twin', Buffer.alloc(9 * 1024 * 1024)));
    const upload = kind === 'dvzip' ? dvzipBlock(huge, true) : gzipSync(huge);
    expect(upload.length).toBeLessThan(100_000);
    await expect(read(kind, upload)).resolves.toMatchObject({ ok: false, reason: 'size' });
  });

  it('refuses a block that says it is longer than an upload may be', () => {
    const results: ArchiveResult[] = [];
    new ArchiveReader('dvzip', result => {
      results.push(result);
    }).write(Buffer.from([0x7f, 0xff, 0xff, 0xff]));
    expect(results).toMatchObject([{ ok: false, reason: 'size' }]);
  });
});
