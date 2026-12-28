import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { readSerial } from './serial.ts';

/** A device-tree file holding `text`, removed after the test. */
async function deviceTree(text: string): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'serial-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'serial-number');
  await writeFile(file, text);
  return file;
}

it('reads the 16 hex digits, without the NUL the device tree ends them with', async () => {
  const file = await deviceTree('10000000A1B2C3D4\0');
  await expect(readSerial(file)).resolves.toBe('10000000a1b2c3d4');
});

it('is null for anything else, and off a Pi', async () => {
  const file = await deviceTree('not a serial\0');
  await expect(readSerial(file)).resolves.toBeNull();
  await expect(readSerial(`${file}-missing`)).resolves.toBeNull();
});
