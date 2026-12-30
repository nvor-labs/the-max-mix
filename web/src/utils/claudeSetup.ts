// Whether this kiosk's setup is guided by Claude once it is on a network, rather than by the ordinary wizard. Off by
// default, and switched in the debug console. The Pi keeps it (server/src/claude-setup.ts), so that it outlives Set
// up again from Account and a factory reset, which both start the setup over, and says so in the page it serves.
import { kioskPost } from './kioskService';

const META = 'meta[name="claude-setup"]';

export function getClaudeSetup(): boolean {
  return document.querySelector(META)?.getAttribute('content') === 'on';
}

/** Has the Pi keep it, and changes it for the page that is open. */
export function setClaudeSetup(on: boolean): void {
  let meta = document.querySelector(META);
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'claude-setup');
    document.head.append(meta);
  }
  meta.setAttribute('content', on ? 'on' : 'off');
  kioskPost('/setup/claude', { on });
}
