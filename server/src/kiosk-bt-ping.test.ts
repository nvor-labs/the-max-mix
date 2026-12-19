// @vitest-environment node
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { readAddress } from './kiosk-bt-ping.ts';

describe('readAddress', () => {
  it('reads the address the connection sends', async () => {
    const input = new PassThrough();
    input.end('AA:BB:CC:DD:EE:FF\n');
    await expect(readAddress(input)).resolves.toBe('AA:BB:CC:DD:EE:FF');
  });

  it('stops reading at the most an address takes', async () => {
    const input = new PassThrough();
    input.write('A'.repeat(1000));
    await expect(readAddress(input)).rejects.toThrow('too long');
  });

  it('gives up on a connection that sends no end', async () => {
    const input = new PassThrough();
    input.write('AA:BB');
    await expect(readAddress(input, 50)).rejects.toThrow('timed out');
  });
});
