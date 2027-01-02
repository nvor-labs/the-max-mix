// kiosk-detect-screen.service, run as root on each boot: finds the Waveshare RPI-HMI-101D, which the boot firmware does
// not find by itself as it does Raspberry Pi's own screens, so that every Pi can start from the same flash image. When
// no screen is connected and the Waveshare answers on the I2C bus of the Pi 5's CAM/DISP 0 connector, its config.txt
// lines become the Pi's own (OWN_CONFIG, from where the updater writes them into every later slot), go into the slot the
// Pi runs from, and the Pi reboots, once, to start with them. When the power goes in between, the next boot finishes it.
//
// What answers is all there is to go by: the Waveshare's driver reads nothing that says what it is. The addresses are
// from the overlays in Raspberry Pi's kernel (arch/arm/boot/dts/overlays). Each of these panels has a controller at 0x45, so
// it is the touch chip that tells them apart:
//   0x14  Waveshare's (vc4-kms-dsi-waveshare-panel)
//   0x5d  Touch Display 2's (vc4-kms-dsi-ili9881-7inch)
//   0x38  the first Touch Display's (edt-ft5406)
// Waveshare's other DSI panels answer as this one does, and are taken for it. Such a Pi needs lines of its own in
// OWN_CONFIG, and this leaves a Pi that has any alone.
import { mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { writeAtomic } from './atomic-file.ts';
import { BOOTED_FIRMWARE, didWriteOwnConfig, isTrialBoot, readText, tryboot } from './image-update-io.ts';
import { OWN_CONFIG } from './image-update.ts';
import { useJournalPriorities } from './journal.ts';
import { runCommand } from './run-command.ts';
import type { Result, Run } from './run-command.ts';
import { connectedScreen } from './screen.ts';

export const WAVESHARE_CONFIG = `# Waveshare RPI-HMI-101D on DSI0, found by kiosk-detect-screen
dtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0
`;

/** CAM/DISP 0's I2C bus in the Pi 5's device tree, which image/boot/config.txt turns on. No other Pi has it. */
const BUS_NODE = 'i2c@88000';
const PANEL = '0x45';
const WAVESHARE_TOUCH = '0x14';
const OTHER_TOUCH = ['0x5d', '0x38'];
/** How long the display driver gets to find a screen. */
const SETTLE_SECONDS = 10;

/** How i2cget ends when nothing answers at an address. It ends with 1 when it could not ask, as with no such bus. */
const NO_ANSWER = 2;

interface Options {
  ownConfig?: string;
  firmware?: string;
  drm?: string;
  i2c?: string;
  run?: Run;
  sleep?: (ms: number) => Promise<unknown>;
  isTrialBoot?: () => Promise<boolean>;
  tryboot?: () => Promise<void>;
  log?: (line: string) => void;
  /** A line at warning priority, which the health report has too. */
  warn?: (line: string) => void;
}

/** Looks for the screen, and sets the Pi up for it and reboots when it is there. Logs what it found. */
export async function detectScreen({
  ownConfig = OWN_CONFIG,
  firmware = BOOTED_FIRMWARE,
  drm,
  i2c = '/sys/bus/i2c/devices',
  run = runCommand,
  sleep = delay,
  isTrialBoot: isTrial = isTrialBoot,
  tryboot: rebootTrial = tryboot,
  log = line => {
    console.log(line);
  },
  warn = line => {
    console.warn(line);
  }
}: Options = {}): Promise<void> {
  const useWaveshare = async () => {
    if (!(await didWriteOwnConfig(firmware, ownConfig))) {
      log("This slot's config.txt has the Waveshare's lines already.");
      return;
    }
    log('Rebooting to start with the Waveshare RPI-HMI-101D.');
    // A new slot that is being tried starts again as a trial: an ordinary reboot goes back to the old slot, and the
    // update would count as failed.
    if (await isTrial()) await rebootTrial();
    else await must(run, ['systemctl', 'reboot']);
  };

  const own = await readText(ownConfig);
  // Written here on an earlier boot, which may have ended before this slot got them.
  if (own === WAVESHARE_CONFIG) {
    await useWaveshare();
    return;
  }
  if (own?.trim()) {
    log(`${ownConfig} has this Pi's config.txt lines already.`);
    return;
  }
  for (let seconds = 0; ; seconds += 1) {
    // eslint-disable-next-line no-await-in-loop -- one look a second
    const screen = await connectedScreen(drm);
    if (screen) {
      log(`The screen on ${screen.connector} was found without help.`);
      return;
    }
    if (seconds === SETTLE_SECONDS) break;
    // eslint-disable-next-line no-await-in-loop
    await sleep(1000);
  }
  const bus = await busNumber(i2c);
  if (bus === null) {
    log('No screen is connected, and this Pi has no I2C bus to look for one on.');
    return;
  }
  await must(run, ['modprobe', 'i2c-dev']);
  const answering = await whatAnswers(run, bus);
  if (answering.length === 0) {
    log(`No screen is connected, and nothing answers on CAM/DISP 0 (i2c-${bus}).`);
    return;
  }
  const answered = `On CAM/DISP 0 (i2c-${bus}) ${answering.join(' and ')} answered`;
  if (answering.join(' ') !== `${PANEL} ${WAVESHARE_TOUCH}`) {
    warn(`No screen is connected. ${answered}, which is not how the Waveshare RPI-HMI-101D answers.`);
    return;
  }
  log(`${answered}: a Waveshare RPI-HMI-101D.`);
  await mkdir(path.dirname(ownConfig), { recursive: true });
  await writeAtomic(ownConfig, WAVESHARE_CONFIG, { mode: 0o644 });
  await useWaveshare();
}

/** Which of the addresses answer. Rejects when the bus cannot be asked, which says nothing about what is there. */
async function whatAnswers(run: Run, bus: string): Promise<string[]> {
  const answering: string[] = [];
  for (const address of [PANEL, WAVESHARE_TOUCH, ...OTHER_TOUCH]) {
    // One byte read, which changes nothing on any of them.
    const argv = ['i2cget', '-y', bus, address];
    // eslint-disable-next-line no-await-in-loop -- one bus, one question at a time
    const result = await run(argv);
    if (result.code === 0) answering.push(address);
    else if (result.code !== NO_ANSWER) throw failure(argv, result);
  }
  return answering;
}

/** The number the kernel gave CAM/DISP 0's I2C bus, or null when there is none. */
async function busNumber(i2c: string): Promise<string | null> {
  const devices = await readdir(i2c);
  for (const device of devices) {
    const number = /^i2c-(\d+)$/.exec(device)?.[1];
    if (number === undefined) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- a handful of links
      if (path.basename(await realpath(path.join(i2c, device, 'of_node'))) === BUS_NODE) return number;
    } catch {
      // A bus that is not in the device tree, such as an HDMI port's.
    }
  }
  return null;
}

async function must(run: Run, argv: string[]): Promise<void> {
  const result = await run(argv);
  if (result.code !== 0) throw failure(argv, result);
}

const failure = (argv: string[], { code, stderr }: Result) =>
  new Error(`${argv.join(' ')} failed (${code}): ${stderr.trim()}`);

async function main(): Promise<void> {
  useJournalPriorities();
  try {
    await detectScreen();
  } catch (error) {
    // Through console.error, for its priority: the health report leaves out a line without one.
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
