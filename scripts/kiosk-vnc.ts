// Shows a kiosk's touchscreen over VNC on your computer, and takes clicks and keys from it:
// `npm run kiosk-vnc -- [host] [port]`. The host defaults to the-max-mix.local (the nikolai account's SSH login, so a
// Tailscale name works too) and the port on your computer to 5901, as macOS's own Screen Sharing may hold 5900. It runs
// `sudo kiosk-vnc` on the kiosk over SSH, which has wayvnc show the screen on the kiosk's 127.0.0.1 alone, and forwards
// the port to it through that SSH session. Ctrl-C ends the session, and wayvnc on the kiosk with it. On the tailnet
// there is no need for this: a VNC viewer connects to the kiosk's name there (image/README.md).
import { spawn } from 'node:child_process';

/** Where kiosk-vnc has wayvnc listen, on the kiosk: 5900 there is the tailnet's (kiosk-vnc.socket). */
const KIOSK_PORT = 5901;

/**
 * Runs kiosk-vnc on the kiosk until ssh ends, with the port forwarded, and gives ssh's exit status. It is the ssh on
 * your PATH, with your own SSH config and keys. It gets this terminal's input, which stays open until you end it:
 * kiosk-vnc stops when its input closes. Without the forwarded port there is nothing to open, so that fails it.
 */
async function show(host: string, port: number): Promise<number> {
  const forward = `${port}:127.0.0.1:${KIOSK_PORT}`;
  // ControlPath=none: a connection shared through ControlMaster would keep the forwarded port after this one ended.
  const options = ['-o', 'ExitOnForwardFailure=yes', '-o', 'ControlPath=none', '-L', forward];
  const command = [...options, `nikolai@${host}`, 'sudo', '/usr/local/sbin/kiosk-vnc'];
  // eslint-disable-next-line sonarjs/no-os-command-from-path
  const ssh = spawn('ssh', command, { stdio: 'inherit' });
  // Ctrl-C reaches ssh too, as it is in this terminal: wait for it to end rather than end before it.
  process.on('SIGINT', () => {
    console.log('Ending the session.');
  });
  // Any other way this is told to end reaches only this process: pass it on, so that the session ends with it.
  for (const signal of ['SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => ssh.kill(signal));
  }
  return new Promise((resolve, reject) => {
    ssh.once('error', reject);
    ssh.once('close', (code, signal) => {
      resolve(signal === 'SIGINT' ? 0 : (code ?? 1));
    });
  });
}

const host = process.argv[2] ?? 'the-max-mix.local';
const port = Number(process.argv[3] ?? 5901);
if (Number.isSafeInteger(port) && port >= 1024 && port <= 65_535) {
  console.log(`Open vnc://localhost:${port} once the kiosk says it is showing the screen. Ctrl-C ends it.`);
  try {
    process.exitCode = await show(host, port);
  } catch (error) {
    console.error(`kiosk-vnc: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
} else {
  console.error(`kiosk-vnc: not a port for your computer (1024 to 65535): ${process.argv[3]}`);
  process.exitCode = 2;
}
