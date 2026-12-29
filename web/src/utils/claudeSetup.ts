// Whether this kiosk's setup is guided by Claude once it is on a network, rather than by the ordinary wizard. Off by
// default, and switched in the debug console. It is kept in the browser, so it outlives Register again, which starts the
// setup over, but not a factory reset. The wizard does not act on it yet. Storage can be unavailable: every access
// tolerates that.

const CLAUDE_SETUP_KEY = 'maxmix.claudeSetup';

export function getClaudeSetup(): boolean {
  try {
    return localStorage.getItem(CLAUDE_SETUP_KEY) === 'on';
  } catch {
    return false;
  }
}

export function setClaudeSetup(on: boolean): void {
  try {
    if (on) localStorage.setItem(CLAUDE_SETUP_KEY, 'on');
    else localStorage.removeItem(CLAUDE_SETUP_KEY);
  } catch {
    // Not remembered: the next setup is the ordinary one.
  }
}
