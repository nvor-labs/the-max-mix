import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  applyTouchRule,
  didUpdate,
  environmentFile,
  knownScreen,
  rotationSetting,
  scaleSetting,
  screenSetup,
  touchRule
} from './screen-setup.ts';

/** An empty drm folder for one test, removed after it. */
async function drmFolder(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'screen-setup-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function connector(drm: string, name: string, status: string, modes: string[]): Promise<void> {
  await mkdir(path.join(drm, name));
  await writeFile(path.join(drm, name, 'status'), `${status}\n`);
  await writeFile(path.join(drm, name, 'modes'), modes.map(mode => `${mode}\n`).join(''));
}

/** the-max-mix-4's /sys/class/drm on 2026-11-22: a Pi 5 with the 10.1 inch Touch Display 2 on DSI-2. */
async function touchDisplay2(): Promise<string> {
  const drm = await drmFolder();
  await connector(drm, 'card0-DSI-2', 'connected', ['1200x1920']);
  await connector(drm, 'card2-HDMI-A-1', 'disconnected', []);
  await connector(drm, 'card2-HDMI-A-2', 'disconnected', []);
  await connector(drm, 'card2-Writeback-1', 'unknown', []);
  return drm;
}

describe('screenSetup', () => {
  it('turns the 10.1 inch Touch Display 2 to landscape and draws it 1.5 times as big', async () => {
    expect(await screenSetup(await touchDisplay2())).toEqual({
      name: 'Raspberry Pi Touch Display 2, 10.1 inch',
      rotation: 90,
      scale: 1.5
    });
  });

  it('leaves a screen it does not know as it is', async () => {
    const drm = await drmFolder();
    await connector(drm, 'card1-HDMI-A-2', 'connected', ['1280x800', '1920x1080']);

    expect(await screenSetup(drm)).toEqual({ rotation: 0, scale: 1 });
  });

  it('leaves the screen as it is when none is connected', async () => {
    expect(await screenSetup(await drmFolder())).toEqual({ rotation: 0, scale: 1 });
  });

  it("lets the role's settings win over the known screen's", async () => {
    expect(await screenSetup(await touchDisplay2(), { rotation: 270 })).toMatchObject({ rotation: 270, scale: 1.5 });
    expect(await screenSetup(await touchDisplay2(), { rotation: 0, scale: 1 })).toMatchObject({
      rotation: 0,
      scale: 1
    });
  });
});

describe('knownScreen', () => {
  it('needs the connector type and the mode to match', () => {
    expect(knownScreen({ connector: 'DSI-1', width: 1200, height: 1920 })?.rotation).toBe(90);
    expect(knownScreen({ connector: 'HDMI-A-1', width: 1200, height: 1920 })).toBeUndefined();
    expect(knownScreen({ connector: 'DSI-1', width: 1280, height: 800 })).toMatchObject({ rotation: 180, scale: 1 });
    expect(knownScreen({ connector: 'HDMI-A-1', width: 1280, height: 800 })).toBeUndefined();
    expect(knownScreen({ connector: 'DSI-1', width: 1920, height: 1200 })).toBeUndefined();
    expect(knownScreen(null)).toBeUndefined();
  });
});

describe('settings', () => {
  it('reads an empty setting as none, so the screen decides', () => {
    expect(rotationSetting('')).toBeUndefined();
    expect(rotationSetting(undefined)).toBeUndefined();
    expect(scaleSetting('')).toBeUndefined();
  });

  it('reads the rotations and scales the kiosk can use', () => {
    expect(rotationSetting('0')).toBe(0);
    expect(rotationSetting('270')).toBe(270);
    expect(rotationSetting('45')).toBeUndefined();
    expect(scaleSetting('1.5')).toBe(1.5);
    expect(scaleSetting('0')).toBeUndefined();
    expect(scaleSetting('big')).toBeUndefined();
  });
});

describe('files', () => {
  it('writes the environment kiosk.service and kiosk-server read', () => {
    expect(environmentFile({ rotation: 90, scale: 1.5 })).toBe('KIOSK_SCREEN_ROTATION=90\nKIOSK_SCREEN_SCALE=1.5\n');
  });

  it("turns the touches as the picture, as the-max-mix-4's hand-set rule did", () => {
    expect(touchRule({ rotation: 90, scale: 1.5 })).toContain(
      'ENV{ID_INPUT_TOUCHSCREEN}=="1", ENV{LIBINPUT_CALIBRATION_MATRIX}="0 -1 1 1 0 0"\n'
    );
    expect(touchRule({ rotation: 0, scale: 1 })).toContain('ENV{LIBINPUT_CALIBRATION_MATRIX}="1 0 0 0 1 0"');
  });
});

describe('applyTouchRule', () => {
  it('has udev apply the rule now, each step in a limited time', async () => {
    const run = vi.fn(() => Promise.resolve());
    await applyTouchRule(run);
    expect(run.mock.calls).toEqual([
      ['/usr/bin/udevadm', ['control', '--reload'], { timeout: 15_000 }],
      ['/usr/bin/udevadm', ['trigger', '--subsystem-match=input', '--action=change'], { timeout: 15_000 }],
      ['/usr/bin/udevadm', ['settle', '--timeout=10'], { timeout: 15_000 }]
    ]);
  });
});

describe('didUpdate', () => {
  it('writes the file, readable by everyone, in a folder it makes, and leaves nothing else there', async () => {
    const folder = path.join(await drmFolder(), 'the-max-mix');
    const file = path.join(folder, 'screen.env');

    expect(await didUpdate(file, 'KIOSK_SCREEN_ROTATION=90\n')).toBe(true);

    expect(await readFile(file, 'utf8')).toBe('KIOSK_SCREEN_ROTATION=90\n');
    expect((await stat(file)).mode & 0o777).toBe(0o644);
    expect(await readdir(folder)).toEqual(['screen.env']);
  });

  it('leaves a file that holds the content already as it is', async () => {
    const file = path.join(await drmFolder(), 'screen.env');
    await writeFile(file, 'same\n');

    expect(await didUpdate(file, 'same\n')).toBe(false);
  });

  it('replaces a link in its place instead of writing to what it points at', async () => {
    const root = await drmFolder();
    const target = path.join(root, 'elsewhere');
    await writeFile(target, 'keep\n');
    const file = path.join(root, 'screen.env');
    await symlink(target, file);

    expect(await didUpdate(file, 'KIOSK_SCREEN_SCALE=1.5\n')).toBe(true);

    expect(await readFile(target, 'utf8')).toBe('keep\n');
    expect((await lstat(file)).isFile()).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('KIOSK_SCREEN_SCALE=1.5\n');
  });

  it('writes over a temporary file a crash left behind', async () => {
    const root = await drmFolder();
    const file = path.join(root, 'screen.env');
    await writeFile(`${file}.tmp`, 'half');

    expect(await didUpdate(file, 'whole\n')).toBe(true);

    expect(await readFile(file, 'utf8')).toBe('whole\n');
    expect(await readdir(root)).toEqual(['screen.env']);
  });
});
