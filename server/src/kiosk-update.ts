// The updater on image Pis (image-update.ts), run as root:
//   node kiosk-update.ts run [--nightly]     check, install anything newer in the background, and offer the restart
//                                            into it (kiosk-update.service: Check for updates; 04:30 passes --nightly,
//                                            which restarts the kiosk instead when nothing waits)
//   node kiosk-update.ts check               print what the channel has, as JSON
//   node kiosk-update.ts apply               reboot into an installed update now, if one waits (one that changed
//                                            only the app: change over to it and restart the kiosk, with no reboot)
//   node kiosk-update.ts restart             into an installed update when one waits, else restart the kiosk
//                                            (the restart countdown's end, Restart)
//   node kiosk-update.ts rollback            go back to the other slot's version now, or to the app before this one
//                                            when the running app came on its own (kiosk-rollback)
//   node kiosk-update.ts post-install        RAUC's post-install handler: points the new slot's cmdline.txt at its
//                                            own root partition, and writes the screen's video=, the Pi's machine
//                                            ID (machine-id.ts) and its own config.txt lines
//                                            (/data/the-max-mix/config.txt) into the slot
//   node kiosk-update.ts boot-config         write the Pi's own config.txt lines into the slot it runs from, after
//                                            they changed; they count from the next boot
import path from 'node:path';
import { writeAtomic } from './atomic-file.ts';
import { readText, runProgram, updateIO, withMounted } from './image-update-io.ts';
import {
  apply,
  check,
  cmdlineWithRoot,
  configWithOwn,
  exitStatus,
  installedBootDevice,
  installedRootLabel,
  KIOSK_ENV,
  OWN_CONFIG,
  parseEnv,
  restart,
  rollback,
  run
} from './image-update.ts';
import { useJournalPriorities } from './journal.ts';
import { didWriteMachineId } from './machine-id.ts';
import { raucOverDbus } from './rauc.ts';

const USAGE =
  'Usage: kiosk-update.ts run [--nightly] | check | apply | restart | rollback | post-install | boot-config';
/** The boot partition of the slot the Pi runs from. */
const BOOTED_FIRMWARE = '/boot/firmware';

/**
 * Writes the Pi's own config.txt lines into the boot partition mounted at `folder`. Says whether it changed the file.
 * A Pi whose screen needs them shows nothing without them, and then fails the new slot's health check.
 */
async function didWriteOwnConfig(folder: string): Promise<boolean> {
  const file = path.join(folder, 'config.txt');
  const config = await readText(file);
  if (config === null) throw new Error(`${file} is missing.`);
  const next = configWithOwn(config, (await readText(OWN_CONFIG)) ?? '');
  if (next === config) return false;
  await writeAtomic(file, next, { mode: 0o644 });
  return true;
}

/**
 * Points the boot slot RAUC just installed at its own root partition, and writes the screen's video= mode and the Pi's
 * machine ID into it, so its first boot already has them.
 */
async function postInstall(): Promise<void> {
  const device = installedBootDevice(process.env);
  if (!device) return;
  const videoMode = parseEnv((await readText(KIOSK_ENV)) ?? '')['KIOSK_VIDEO_MODE'];
  await withMounted(device, async mountPoint => {
    const cmdline = path.join(mountPoint, 'cmdline.txt');
    const root = installedRootLabel(process.env);
    if (!root) throw new Error('RAUC wrote a boot slot without its root slot.');
    // Not caught: a slot that would boot the other slot's root must fail the install.
    await writeAtomic(cmdline, cmdlineWithRoot((await readText(cmdline)) ?? '', root), { mode: 0o644 });
    try {
      await didWriteOwnConfig(mountPoint);
    } catch (error) {
      console.warn(`Could not write the Pi's own config.txt lines into the new slot: ${String(error)}`);
    }
    try {
      // An empty --mode is the screen's own (EDID) mode; screen-mode.ts rewrites only the video= words.
      await runProgram([
        process.execPath,
        path.join(import.meta.dirname, 'screen-mode.ts'),
        '--cmdline',
        cmdline,
        '--mode',
        videoMode ?? ''
      ]);
    } catch (error) {
      // Most screens start without it; the kiosk's own start sets the mode again.
      console.warn(`Could not set the new slot's screen mode: ${String(error)}`);
    }
    try {
      await didWriteMachineId(cmdline);
    } catch (error) {
      // It then boots with another ID, and the kiosk's own start writes this one again.
      console.warn(`Could not write the machine ID into the new slot: ${String(error)}`);
    }
  });
}

async function main(command: string | undefined, option = ''): Promise<void> {
  if (command === 'post-install') {
    await postInstall();
    return;
  }
  if (command === 'boot-config') {
    const isChanged = await didWriteOwnConfig(BOOTED_FIRMWARE);
    console.log(
      isChanged ? `Wrote ${OWN_CONFIG} into this slot's config.txt. Reboot to use it.` : 'Nothing to change.'
    );
    return;
  }
  const rauc = await raucOverDbus();
  const io = updateIO(rauc);
  try {
    switch (command) {
      case 'run': {
        if (option === '--nightly') await run(io, 'nightly');
        else process.exitCode = exitStatus(await run(io, 'manual'));
        break;
      }
      case 'check': {
        console.log(JSON.stringify(await check(io), null, 2));
        break;
      }
      case 'apply': {
        if ((await apply(io)) === 'none') console.log('No installed update is waiting.');
        break;
      }
      case 'restart': {
        await restart(io);
        break;
      }
      case 'rollback': {
        await rollback(io);
        break;
      }
      default: {
        console.error(USAGE);
        process.exitCode = 2;
      }
    }
  } finally {
    await rauc.close();
  }
}

useJournalPriorities();
try {
  await main(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
