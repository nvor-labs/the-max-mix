import { useCallback, useEffect, useState } from 'react';
import { SOLOIST_KEY_PAGE } from '../../../shared/src/soloist';
import { deviceSecret } from '../countdown/registration';
import { countdownApi } from '../countdown/server';
import { askWindowPage, grabSoloistKey, openWindow, takeSoloistKey, WINDOW_POLL_MS } from '../utils/kioskWindow';
import type { WindowPage } from '../utils/kioskWindow';

/** How long to wait after countdown-server did not take the key. */
export const SAVE_RETRY_MS = 5000;
/** How many times the key is looked for in the background before the window is surfaced for them to finish by hand. */
export const BACKGROUND_TRIES = 8;

/**
 * The kiosk's one Soloist key, in the window Spotify's sign-in left open there (useSignInWindow), where its owner is
 * still signed in. The key is first read off Spotify's page for it in a background page of that window, with nothing
 * shown (`isBackground`): the kiosk saves the one that appears and closes the window. Only when none comes within the
 * wait (a fresh account with terms to accept, or an account signed in on the phone) is the window surfaced, as it is by
 * `open` when there is none there, and the kiosk saves the key its page shows as today. `page` says what the surfaced
 * window shows, `opening` while the key is read or saved; `hasFailed` that the key could not be saved, which is tried
 * again.
 */
export function useSoloistKeyWindow(): {
  page: WindowPage;
  hasFailed: boolean;
  isBackground: boolean;
  open: () => void;
} {
  const [page, setPage] = useState<WindowPage>('opening');
  const [hasFailed, setHasFailed] = useState(false);
  const [isGrabbing, setIsGrabbing] = useState(true);
  const [isFollowing, setIsFollowing] = useState(false);

  // Surfaces the window on Spotify's page for the key: the fallback, and the manual way when there is no window.
  const open = useCallback(() => {
    setIsGrabbing(false);
    setPage('opening');
    void openWindow(SOLOIST_KEY_PAGE).then(isOpen => {
      if (isOpen) setIsFollowing(true);
      else setPage('closed');
    });
  }, []);

  // Reads the key off the dashboard in the background, and surfaces the window when it does not come.
  useEffect(() => {
    if (!isGrabbing) return;
    const controller = new AbortController();
    const stopped = () => controller.signal.aborted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const grab = async () => {
      const server = countdownApi();
      const key = server ? await grabSoloistKey(server, deviceSecret()) : 'none';
      if (stopped()) return;
      setHasFailed(key === 'failed');
      if (key === 'saved') {
        setPage('opening');
        setIsGrabbing(false);
      } else if (key === 'none' && (tries += 1) >= BACKGROUND_TRIES) {
        open();
      } else {
        timer = setTimeout(() => void grab(), key === 'failed' ? SAVE_RETRY_MS : WINDOW_POLL_MS);
      }
    };
    void grab();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [isGrabbing, open]);

  // Follows the surfaced window, saving the key as soon as its page shows it.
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

  return { page, hasFailed, isBackground: !isFollowing, open };
}
