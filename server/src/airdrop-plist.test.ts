// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parsePlist, writePlist } from './airdrop-plist.ts';
import { ASK_PLIST } from './fixtures.ts';

// Made with Python's plistlib: every kind of value.
const EVERY_KIND =
  'YnBsaXN0MDDeAQIDBAUGBwgJCgsMDQ4PEBESExcYGRobHB0eH1Vhc2NpaVNiaWdUZGF0YVRkYXRlVGxpc3RUbG9uZ1ZtZWRpdW1YbmVnYXRpdmVSbm9UcmVhbFVzbWFsbFN1aWRUd2lkZVN5ZXNVcGxhaW4UAAAAAAAAAACAAAAAAAAAAUQAAQL/M0HIcPluAAAAoxQVFhABU3R3b6BfECh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4EgABEXAT//////////sIIz/4AAAAAAAAEAeBASxnAEMAYQBmAOkAINg837UJCCUrLzQ5PkNKU1ZbYWVqbnSFipOXmZ2eyc7X2OHj5vUAAAAAAAABAQAAAAAAAAAgAAAAAAAAAAAAAAAAAAAA9g==';

/** A list of `objects`, each given in bytes, with the first as the top one. */
function plistOf(...objects: number[][]): Buffer {
  const offsets: number[] = [];
  let at = 8;
  for (const object of objects) {
    offsets.push(at);
    at += object.length;
  }
  const trailer = Buffer.alloc(32);
  trailer[6] = 1;
  trailer[7] = 1;
  trailer[15] = objects.length;
  trailer[31] = at;
  return Buffer.concat([Buffer.from('bplist00'), Buffer.from(objects.flat()), Buffer.from(offsets), trailer]);
}

describe('parsePlist', () => {
  it('reads every kind of value', () => {
    const list = parsePlist(Buffer.from(EVERY_KIND, 'base64')) as Map<string, unknown>;
    expect(Object.fromEntries(list)).toEqual({
      ascii: 'plain',
      wide: 'Café 🎵',
      data: Buffer.from([0, 1, 2, 255]),
      small: 7,
      medium: 70_000,
      negative: -5,
      big: 2n ** 63n + 1n,
      real: 1.5,
      yes: true,
      no: false,
      date: new Date('2026-12-28T01:29:00Z'),
      uid: { uid: 300 },
      list: [1, 'two', []],
      long: 'x'.repeat(40)
    });
  });

  it('reads what an iPhone asks', () => {
    const ask = parsePlist(ASK_PLIST) as Map<string, unknown>;
    expect(ask.get('SenderModelName')).toBe('iPhone');
    const [file] = ask.get('Files') as Map<string, unknown>[];
    expect(file?.get('FileSize')).toBe(412_345);
  });

  it('refuses a list that holds itself', () => {
    expect(() => parsePlist(plistOf([0xa1, 0x00]))).toThrow('holds itself');
  });

  it('refuses lists nested too deep', () => {
    const nested = Array.from({ length: 40 }, (_, index) => [0xa1, index + 1]);
    expect(() => parsePlist(plistOf(...nested, [0x09]))).toThrow('too deep');
  });

  it('refuses values that overlap, which would come to more than the list holds', () => {
    // Twenty strings in a list, all the same 60 bytes.
    const list = [0xaf, 0x10, 20, ...Array.from({ length: 20 }, (_, index) => index + 1)];
    const bytes = plistOf(list, [0x5f, 0x10, 60, ...Array.from({ length: 60 }, () => 65)]);
    const table = Buffer.from([8, ...Array.from({ length: 20 }, () => 8 + list.length)]);
    const trailer = Buffer.from(bytes.subarray(-32));
    trailer[15] = table.length;
    const objects = bytes.subarray(0, trailer[31]);
    expect(() => parsePlist(Buffer.concat([objects, table, trailer]))).toThrow('claim more than it has');
  });

  it.each([
    ['nothing', Buffer.alloc(0)],
    ['something else', Buffer.from('<?xml version="1.0"?>'.padEnd(60))],
    ['a list cut short', ASK_PLIST.subarray(0, 200)],
    ['a reference to nothing', plistOf([0xa1, 0x05])],
    ['a string past the end', plistOf([0x5f, 0x12, 0x7f, 0xff, 0xff, 0xff])],
    ['a dict whose key is no string', plistOf([0xd1, 0x01, 0x01], [0x09])],
    ['a kind there is not', plistOf([0x70])]
  ])('refuses %s', (_name, bytes) => {
    expect(() => parsePlist(bytes)).toThrow('Not a property list');
  });

  it('never fails in another way, whatever byte is wrong', () => {
    const source = Buffer.from(EVERY_KIND, 'base64');
    for (let at = 0; at < source.length; at += 1) {
      for (const value of [0, 0x5f, 0xaf, 0xff]) {
        const bytes = Buffer.from(source);
        bytes[at] = value;
        let message = 'Not a property list';
        try {
          parsePlist(bytes);
        } catch (error) {
          message = String(error);
        }
        expect(message).toContain('Not a property list');
      }
    }
  });
});

describe('writePlist', () => {
  it('writes text and data that read back the same', () => {
    const values = {
      Name: 'The Max Mix',
      Wide: 'Café 🎵',
      Data: Buffer.from('{"Version":1}'),
      Long: 'y'.repeat(300)
    };
    const read = parsePlist(writePlist(values)) as Map<string, unknown>;
    expect(Object.fromEntries(read)).toEqual(values);
  });

  it('writes the bytes plistlib does', () => {
    // plistlib.dumps({'A': 'hi', 'B': b'\x01'}, fmt=plistlib.FMT_BINARY)
    expect(writePlist({ A: 'hi', B: Buffer.from([1]) }).toString('base64')).toBe(
      'YnBsaXN0MDDSAQIDBFFBUUJSaGlBAQgNDxEUAAAAAAAAAQEAAAAAAAAABQAAAAAAAAAAAAAAAAAAABY='
    );
  });
});
