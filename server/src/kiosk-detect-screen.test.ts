// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readText } from './image-update-io.ts';
import { configWithOwn } from './image-update.ts';
import { detectScreen, WAVESHARE_CONFIG } from './kiosk-detect-screen.ts';
import type { Run } from './run-command.ts';

const WAVESHARE = ['0x45', '0x14'];
const TOUCH_DISPLAY_2 = ['0x45', '0x5d'];
const FIRST_TOUCH_DISPLAY = ['0x45', '0x38'];
/** The slot's config.txt as the image has it. */
const IMAGE_CONFIG = '[all]\ndisplay_auto_detect=1\n';

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

/**
 * A Pi with `answering` on CAM/DISP 0's I2C bus (null: a Pi 4, which has no such bus) and no screen connected, until
 * `connectsAfter` seconds when given. `own` is its own config.txt lines, and `broken` the address the bus cannot be
 * asked about. Each `detect` is a boot.
 */
async function pi({
  answering = [],
  connectsAfter,
  own,
  broken,
  isTrial = false
}: {
  answering?: string[] | null;
  connectsAfter?: number;
  own?: string;
  broken?: string;
  isTrial?: boolean;
} = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), 'detect-screen-'));
  folders.push(folder);
  const drm = path.join(folder, 'drm');
  const i2c = path.join(folder, 'i2c');
  const firmware = path.join(folder, 'firmware');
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
  await mkdir(firmware);
  await writeFile(path.join(firmware, 'config.txt'), IMAGE_CONFIG);
  if (own !== undefined) {
    await mkdir(path.dirname(ownConfig), { recursive: true });
    await writeFile(ownConfig, own);
  }

  const ran: string[] = [];
  const run: Run = argv => {
    ran.push(argv.join(' '));
    const [program, , bus, address = ''] = argv;
    if (program !== 'i2cget') return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    // As i2cget ends: 1 when it cannot ask the bus, 2 when nothing answers there.
    if (address === broken) return Promise.resolve({ code: 1, stdout: '', stderr: 'Error: Could not open file' });
    const isThere = bus === '10' && answering?.includes(address);
    return Promise.resolve(
      isThere ? { code: 0, stdout: '0x00\n', stderr: '' } : { code: 2, stdout: '', stderr: 'Error: Read failed' }
    );
  };
  const said: Record<'log' | 'warn', string[]> = { log: [], warn: [] };
  const detect = async () => {
    let slept = 0;
    await detectScreen({
      ownConfig,
      firmware,
      drm,
      i2c,
      run,
      sleep: async () => {
        slept += 1;
        if (slept === connectsAfter) await connect('connected');
      },
      isTrialBoot: () => Promise.resolve(isTrial),
      tryboot: () => {
        ran.push(TRYBOOT);
        return Promise.resolve();
      },
      log: line => {
        said.log.push(line);
      },
      warn: line => {
        said.warn.push(line);
      }
    });
  };
  return {
    detect,
    ran,
    said,
    firmware,
    config: () => readText(ownConfig),
    slotConfig: () => readText(path.join(firmware, 'config.txt'))
  };
}

const probes = (ran: string[]) => ran.filter(command => command.startsWith('i2cget'));
const REBOOT = 'systemctl reboot';
const TRYBOOT = 'reboot with tryboot';
const WITH_WAVESHARE = configWithOwn(IMAGE_CONFIG, WAVESHARE_CONFIG);

describe('detectScreen', () => {
  it("writes the Waveshare's lines for every slot and for this one, then reboots", async () => {
    const { detect, ran, said, config, slotConfig } = await pi({ answering: WAVESHARE });
    await detect();
    await expect(config()).resolves.toBe(WAVESHARE_CONFIG);
    await expect(slotConfig()).resolves.toBe(WITH_WAVESHARE);
    expect(WITH_WAVESHARE).toContain('\ndtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0\n');
    expect(ran[0]).toBe('modprobe i2c-dev');
    expect(ran.at(-1)).toBe(REBOOT);
    expect(said.log.join('\n')).toMatch(/Waveshare/);
  });

  it('reboots once: the next boot finds everything written', async () => {
    const { detect, ran } = await pi({ answering: WAVESHARE });
    await detect();
    ran.length = 0;
    await detect();
    expect(ran).toEqual([]);
  });

  it("finishes on the next boot when the power went before this slot's config.txt was written", async () => {
    const { detect, ran, slotConfig } = await pi({ answering: WAVESHARE, own: WAVESHARE_CONFIG });
    await detect();
    await expect(slotConfig()).resolves.toBe(WITH_WAVESHARE);
    expect(ran).toEqual([REBOOT]);
  });

  it("does not reboot when this slot's config.txt cannot be written, and finishes on a boot where it can", async () => {
    const { detect, ran, firmware, slotConfig } = await pi({ answering: WAVESHARE });
    await rm(path.join(firmware, 'config.txt'));
    await expect(detect()).rejects.toThrow(/config\.txt is missing/);
    expect(ran).not.toContain(REBOOT);
    await writeFile(path.join(firmware, 'config.txt'), IMAGE_CONFIG);
    await detect();
    await expect(slotConfig()).resolves.toBe(WITH_WAVESHARE);
    expect(ran.at(-1)).toBe(REBOOT);
  });

  it('starts a slot on trial again as a trial, as an ordinary reboot would go back to the old one', async () => {
    const { detect, ran } = await pi({ answering: WAVESHARE, isTrial: true });
    await detect();
    expect(ran.at(-1)).toBe(TRYBOOT);
    expect(ran).not.toContain(REBOOT);
  });

  it.each([
    ['a Touch Display 2', TOUCH_DISPLAY_2],
    ['the first Touch Display', FIRST_TOUCH_DISPLAY],
    ['a panel whose touch chip is not known', ['0x45']],
    ['another device where the touch chip would be', ['0x14']],
    ['both touch chips, which no one panel has', ['0x45', '0x14', '0x5d']]
  ])('warns and does nothing when what answers is %s', async (_, answering) => {
    const { detect, ran, said, config } = await pi({ answering });
    await detect();
    expect(ran).not.toContain(REBOOT);
    await expect(config()).resolves.toBeNull();
    expect(said.warn).toEqual([expect.stringContaining(answering.join(' and '))]);
  });

  it('does not warn about a Pi with no screen at all', async () => {
    const { detect, ran, said, config } = await pi();
    await detect();
    expect(probes(ran)).toHaveLength(4);
    expect(ran).not.toContain(REBOOT);
    await expect(config()).resolves.toBeNull();
    expect(said.warn).toEqual([]);
  });

  it.each(['0x45', '0x14', '0x5d', '0x38'])(
    'fails, and sets nothing up, when the bus cannot be asked about %s',
    async broken => {
      const { detect, ran, config } = await pi({ answering: WAVESHARE, broken });
      await expect(detect()).rejects.toThrow(/Could not open file/);
      expect(ran).not.toContain(REBOOT);
      await expect(config()).resolves.toBeNull();
    }
  );

  it.each([0, 3])('leaves the bus alone when a screen is connected after %i s', async connectsAfter => {
    const { detect, ran, config } = await pi({ answering: WAVESHARE, connectsAfter });
    await detect();
    expect(ran).toEqual([]);
    await expect(config()).resolves.toBeNull();
  });

  it('leaves a Pi with config.txt lines of its own alone', async () => {
    const { detect, ran, config, slotConfig } = await pi({ answering: WAVESHARE, own: 'dtoverlay=mine\n' });
    await detect();
    expect(ran).toEqual([]);
    await expect(config()).resolves.toBe('dtoverlay=mine\n');
    await expect(slotConfig()).resolves.toBe(IMAGE_CONFIG);
  });

  it('does nothing on a Pi without that bus, such as a Pi 4', async () => {
    const { detect, ran } = await pi({ answering: null });
    await detect();
    expect(ran).toEqual([]);
  });
});
