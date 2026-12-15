// kiosk-health.service, run as root once each boot: settles a tried update (image-update.ts afterBoot), then gives the
// kiosk five minutes to come up (health.ts). Healthy: `rauc status mark-good`, which on a new slot's first boot makes
// it the slot every boot starts. Not healthy on that first boot: mark it bad and reboot into the old slot. Any error
// (RAUC or D-Bus not answering, too) exits 1, and kiosk-health-fallback.service then reboots a new slot's first boot.
import { healthIO } from './health-io.ts';
import { waitForHealth } from './health.ts';
import { updateIO } from './image-update-io.ts';
import { afterBoot, giveUp, keep } from './image-update.ts';
import { useJournalPriorities } from './journal.ts';
import { raucOverDbus } from './rauc.ts';
import type { Rauc } from './rauc.ts';
import { ignoreFailure } from './system-bus.ts';

useJournalPriorities();
let rauc: Rauc | undefined;
try {
  rauc = await raucOverDbus();
  const io = updateIO(rauc);
  const boot = await afterBoot(io);
  const wrong = await waitForHealth(healthIO);
  if (wrong === null) await keep(io, boot);
  else await giveUp(io, boot, wrong);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  // The work is done (or failed) by now, so a bus that does not close cleanly changes nothing.
  if (rauc) await ignoreFailure(rauc.close());
}
