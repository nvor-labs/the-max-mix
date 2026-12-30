// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { perform } from './actions.ts';

describe('perform', () => {
  it('runs one fixed command for each systemd or screen action', async () => {
    const commands: string[][] = [];
    const run = (argv: string[]) => {
      commands.push(argv);
      return Promise.resolve();
    };
    await perform('restart', { run });
    await perform('reboot', { run });
    await perform('reset', { run });
    await perform('wake', { run });
    await perform('session', { run });
    await perform('tailscale-join', { run });
    await perform('bonds-save', { run });
    await perform('bonds-restore', { run });
    await perform('bonds-forget', { run });
    expect(commands).toEqual([
      ['/usr/bin/systemctl', 'start', '--no-block', 'kiosk-restart.service'],
      ['/usr/bin/systemctl', 'reboot'],
      ['/usr/bin/systemctl', 'start', '--no-block', 'kiosk-reset.service'],
      ['/usr/local/bin/kiosk-display', 'on'],
      ['/usr/bin/systemctl', 'restart', '--no-block', 'kiosk.service'],
      ['/usr/bin/systemctl', 'start', '--no-block', 'kiosk-tailscale-join.service'],
      ['/usr/bin/systemctl', 'start', '--no-block', 'kiosk-bonds@save.service'],
      ['/usr/bin/systemctl', 'start', 'kiosk-bonds@restore.service'],
      ['/usr/bin/systemctl', 'start', '--no-block', 'kiosk-bonds@forget.service']
    ]);
  });
});
