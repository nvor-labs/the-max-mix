// Whether the kiosk's setup is guided by Claude, which the debug console switches. It is kept on /data rather than in the
// browser, so that a factory reset, which starts the setup it is about, does not forget it (kiosk-first-boot.ts
// RESET_KEEPS). tmpfiles.d makes the file, for the kiosk user to write in place: the folder is root's. The app is told
// in the page it is served (app-files.ts).
import { readFile, writeFile } from 'node:fs/promises';

/** Where it is kept (DATA_PATHS.claudeSetup on the data partition). */
export const CLAUDE_SETUP_FILE = '/data/the-max-mix/claude-setup';

/** The setting, kept in `file`: off until it is switched on. */
export function claudeSetupFile(file: string): {
  read: () => Promise<boolean>;
  write: (isOn: boolean) => Promise<void>;
} {
  return {
    read: async () => {
      try {
        return (await readFile(file, 'utf8')).trim() === 'on';
      } catch {
        return false;
      }
    },
    write: isOn => writeFile(file, isOn ? 'on\n' : 'off\n')
  };
}
