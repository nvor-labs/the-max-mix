// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readText } from './image-update-io.ts';
import { detectScreen, WAVESHARE_CONFIG } from './kiosk-detect-screen.ts';
import type { Run } from './run-command.ts';

const WAVESHARE = ['0x45', '0x14'];
const TOUCH_DISPLAY_2 = ['0x45', '0x5d'];
const FIRST_TOUCH_DISPLAY = ['0x45', '0x38'];

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

/**
 * A Pi with `answering` on CAM/DISP 0's I2C bus (null: a Pi 4, which has no such bus) and no screen connected, until
 * `connectsAfter` seconds when given. `fails` is the program that does not work.
 */
async function pi({
  answering = [],
  connectsAfter,
  own,
  fails
}: {
  answering?: string[] | null;
  connectsAfter?: number;
  own?: string;
  fails?: string;
} = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), 'detect-screen-'));
  folders.push(folder);
  const drm = path.join(folder, 'drm');
  const i2c = path.join(folder, 'i2c');
  const ownConfig = path.join(folder, 'data/the-max-mix/config.txt');
  await mkdir(path.join(drm, 'card1-HDMI-A-1'), { recursive: true });
  const connect = async (status: string) => {
    await writeFile(path.join(drm, 'card1-HDMI-A-1/status'), `${status}\n`);
    await writeFile(path.join(drm, 'card1-HDMI-A-1/modes'), status === 'connected' ? '1280x800\n' : '');
  };
  await connect(connectsAfter === 0 ? 'connected' : 'disconnected');
  // An HDMI port's bus, CAM/DISP 1's and a device on it, and CAM/DISP 0's under the number the kernel gives it.
  await mkdir(path.join(i2c, 'i2c-1'), { recursive: true });
  const nodes = { 'i2c-4': 'i2c@80000', '4-0036': 'ov5647@36', ...(answering && { 'i2c-10': 'i2c@88000' }) };
  await Promise.all(
    Object.entries(nodes).map(async ([name, node]) => {
      await mkdir(path.join(folder, 'tree', node), { recursive: true });
      await mkdir(path.join(i2c, name), { recursive: true });
      await symlink(path.join(folder, 'tree', node), path.join(i2c, name, 'of_node'));
    })
  );
  if (own !== undefined) {
    await mkdir(path.dirname(ownConfig), { recursive: true });
    await writeFile(ownConfig, own);
  }

  const ran: string[] = [];
  const run: Run = argv => {
    const command = argv.map(word => path.basename(word)).join(' ');
    ran.push(command);
    const [program = '', , bus, address = ''] = argv;
    const isFailing = fails !== undefined && command.includes(fails);
    const isAbsent = program === 'i2cget' && !(bus === '10' && answering?.includes(address));
    return Promise.resolve({ code: isFailing || isAbsent ? 1 : 0, stdout: '', stderr: isFailing ? 'broken' : '' });
  };
  let slept = 0;
  const sleep = async () => {
    slept += 1;
    if (slept === connectsAfter) await connect('connected');
  };
  return {
    detect: () => detectScreen({ ownConfig, drm, i2c, run, sleep }),
    ran,
    config: () => readText(ownConfig)
  };
}

const probes = (ran: string[]) => ran.filter(command => command.startsWith('i2cget'));
const REBOOT = 'systemctl reboot';

describe('detectScreen', () => {
  it("writes the Waveshare's lines for every slot and for this one, then reboots", async () => {
    const { detect, ran, config } = await pi({ answering: WAVESHARE });
    await expect(detect()).resolves.toMatch(/Waveshare/);
    await expect(config()).resolves.toBe(WAVESHARE_CONFIG);
    expect(WAVESHARE_CONFIG).toContain('\ndtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0\n');
    expect(ran[0]).toBe('modprobe i2c-dev');
    expect(ran.slice(-2)).toEqual([expect.stringMatching(/ kiosk-update\.ts boot-config$/), REBOOT]);
  });

  it.each([
    ['a Touch Display 2', TOUCH_DISPLAY_2],
    ['the first Touch Display', FIRST_TOUCH_DISPLAY],
    ['a panel whose touch chip is not known', ['0x45']],
    ['another device where the touch chip would be', ['0x14']],
    ['both touch chips, which no one panel has', ['0x45', '0x14', '0x5d']],
    ['nothing', []]
  ])('does nothing when what answers is %s', async (_, answering) => {
    const { detect, ran, config } = await pi({ answering });
    await detect();
    expect(probes(ran)).not.toEqual([]);
    expect(ran).not.toContain(REBOOT);
    await expect(config()).resolves.toBeNull();
  });

  it.each([0, 3])('leaves the bus alone when a screen is connected after %i s', async connectsAfter => {
    const { detect, ran, config } = await pi({ answering: WAVESHARE, connectsAfter });
    await detect();
    expect(ran).toEqual([]);
    await expect(config()).resolves.toBeNull();
  });

  it('leaves a Pi with config.txt lines of its own alone, so it never reboots twice', async () => {
    const { detect, ran, config } = await pi({ answering: WAVESHARE, own: 'dtoverlay=mine\n' });
    await detect();
    expect(ran).toEqual([]);
    await expect(config()).resolves.toBe('dtoverlay=mine\n');
  });

  it('does nothing on a Pi without that bus, such as a Pi 4', async () => {
    const { detect, ran } = await pi({ answering: null });
    await detect();
    expect(ran).toEqual([]);
  });

  it("does not reboot, and tries again on the next boot, when this slot's config.txt cannot be written", async () => {
    const { detect, ran, config } = await pi({ answering: WAVESHARE, fails: 'boot-config' });
    await expect(detect()).rejects.toThrow(/broken/);
    expect(ran).not.toContain(REBOOT);
    await expect(config()).resolves.toBeNull();
  });
});
