import { useCallback, useEffect, useState } from 'react';
import { SOLOIST_KEY_PAGE } from '../../../shared/src/soloist';
import { deviceSecret } from '../countdown/registration';
import { countdownApi } from '../countdown/server';
import { askWindowPage, openWindow, takeSoloistKey, WINDOW_POLL_MS } from '../utils/kioskWindow';
import type { WindowPage } from '../utils/kioskWindow';

/** How long to wait after countdown-server did not take the key. */
export const SAVE_RETRY_MS = 5000;

/**
 * Spotify's page for the kiosk's Soloist key, in the window Spotify's sign-in left open there (useSignInWindow), where its
 * owner is still signed in. While it is open the kiosk looks for the key on it, saves the one that appears and closes the
 * window. `page` says what is in it, `opening` once the key is saved, while the setup moves on; `hasFailed` that the key
 * could not be saved, which is tried again. With no window there (they signed in on the phone, or closed it), `open`
 * opens one.
 */
export function useSoloistKeyWindow(): { page: WindowPage; hasFailed: boolean; open: () => void } {
  const [page, setPage] = useState<WindowPage>('opening');
  const [hasFailed, setHasFailed] = useState(false);
  const [isFollowing, setIsFollowing] = useState(true);

  useEffect(() => {
    if (!isFollowing) return;
    const controller = new AbortController();
    // A function, so each await's check reads the signal again rather than what an earlier check narrowed it to.
    const stopped = () => controller.signal.aborted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const follow = async () => {
      const server = countdownApi();
      const next = await askWindowPage();
      if (stopped()) return;
      if (next !== null) setPage(next);
      if (next === 'closed') {
        setIsFollowing(false);
        return;
      }
      const key = server ? await takeSoloistKey(server, deviceSecret()) : 'none';
      if (stopped()) return;
      setHasFailed(key === 'failed');
      if (key === 'saved') setPage('opening');
      else timer = setTimeout(() => void follow(), key === 'failed' ? SAVE_RETRY_MS : WINDOW_POLL_MS);
    };
    void follow();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [isFollowing]);

  const open = useCallback(() => {
    setPage('opening');
    void openWindow(SOLOIST_KEY_PAGE).then(isOpen => {
      if (isOpen) setIsFollowing(true);
      else setPage('closed');
    });
  }, []);
  return { page, hasFailed, open };
}
