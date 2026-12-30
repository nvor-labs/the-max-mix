// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { forgetBonds, restoreBonds, saveBonds } from './kiosk-bonds.ts';

const ADAPTER = 'D8:3A:DD:00:00:01';
const PHONE = '1C:3C:78:F2:61:1D';
const SPEAKER = 'AA:BB:CC:DD:EE:FF';
const bond = (key: string) => `[General]\nName=x\n\n[LinkKey]\nKey=${key}\n`;

async function pi() {
  const root = await mkdtemp(path.join(tmpdir(), 'kiosk-bonds-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const calls: string[] = [];
  const io = {
    bluez: path.join(root, 'bluetooth'),
    file: path.join(root, 'test-bonds.json'),
    run: (argv: string[]) => {
      calls.push(argv.join(' '));
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    }
  };
  const info = (device: string) => path.join(io.bluez, ADAPTER, device, 'info');
  const pair = async (device: string, content: string) => {
    await mkdir(path.dirname(info(device)), { recursive: true });
    await writeFile(info(device), content);
  };
  await mkdir(io.bluez);
  return { io, calls, info, pair };
}

it('puts back the keys of the devices the wiped Pi is not paired with, while BlueZ is stopped', async () => {
  const { io, calls, info, pair } = await pi();
  await pair(PHONE, bond('PHONE'));
  await pair(SPEAKER, bond('SPEAKER'));
  await pair('11:22:33:44:55:66', '[General]\nName=only seen\n');
  await saveBonds(io);
  expect((await stat(io.file)).mode & 0o777).toBe(0o600);

  await rm(io.bluez, { recursive: true });
  // This run has paired the speaker afresh, and only seen the phone.
  await pair(SPEAKER, bond('NEW'));
  await pair(PHONE, '[General]\nName=only seen\n');
  await restoreBonds(io);
  expect(await readFile(info(PHONE), 'utf8')).toBe(bond('PHONE'));
  expect(await readFile(info(SPEAKER), 'utf8')).toBe(bond('NEW'));
  await expect(stat(info('11:22:33:44:55:66'))).rejects.toThrow('ENOENT');
  expect(calls).toEqual(['systemctl stop bluetooth.service', 'systemctl start bluetooth.service']);
});

it('keeps the keys it has when a wiped Pi is saved, and leaves BlueZ running with none to put back', async () => {
  const { io, calls, info, pair } = await pi();
  await restoreBonds(io);
  await pair(PHONE, bond('PHONE'));
  await saveBonds(io);
  await restoreBonds(io);
  expect(calls).toEqual([]);
  await rm(io.bluez, { recursive: true });
  await saveBonds(io);
  await restoreBonds(io);
  expect(await readFile(info(PHONE), 'utf8')).toBe(bond('PHONE'));
});

it('forgets them', async () => {
  const { io, calls, pair } = await pi();
  await pair(PHONE, bond('PHONE'));
  await saveBonds(io);
  await forgetBonds(io);
  await rm(io.bluez, { recursive: true });
  await restoreBonds(io);
  expect(calls).toEqual([]);
});
