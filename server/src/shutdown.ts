// How kiosk-server ends on SIGTERM or SIGINT: it takes down what it changed on the Pi (the setup hotspot, AirDrop,
// the tablet's stream) first, but never takes long, so systemd's stop does not wait on a slow nmcli.

/** The longest the service takes to end once it is asked to. */
export const SHUTDOWN_MS = 5000;

/** Runs `stop`, then `exit`: once `stop` settles, or after `deadlineMs`, whichever is sooner. */
export async function stopThenExit(
  stop: () => Promise<unknown>,
  exit: () => void,
  deadlineMs = SHUTDOWN_MS
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>(resolve => {
    timer = setTimeout(() => {
      console.warn(`shutdown: still stopping after ${deadlineMs / 1000} seconds, ending anyway`);
      resolve();
    }, deadlineMs);
  });
  try {
    const stopping = (async () => {
      try {
        await stop();
      } catch (error) {
        console.warn(`shutdown: ${String(error)}`);
      }
    })();
    await Promise.race([stopping, late]);
  } finally {
    clearTimeout(timer);
    exit();
  }
}
