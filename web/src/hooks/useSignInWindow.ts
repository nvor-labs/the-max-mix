import { useCallback, useEffect, useRef, useState } from 'react';
import { KIOSK_SERVICE } from '../utils/kioskService';
import { usePhoneSignIn } from './usePhoneSignIn';

/** How often the kiosk is asked where the window stands; it closes a window nobody asks after (server/src/popup.ts). */
export const WINDOW_POLL_MS = 1000;

/** What the window shows: nothing yet, a page (its address and title), or no window. */
export type SignInWindowPage = 'opening' | 'closed' | (string & {});

const post = async (path: string, body: object = {}): Promise<boolean> => {
  try {
    const response = await fetch(`${KIOSK_SERVICE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      // The page may be about to go.
      keepalive: true
    });
    return response.ok;
  } catch {
    return false;
  }
};

/** What the window shows, or null when the kiosk did not answer. */
async function askPage(): Promise<SignInWindowPage | null> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}/popup`);
    if (!response.ok) return null;
    const status = (await response.json()) as { url: string; title: string } | null;
    if (!status) return 'closed';
    return status.url ? `${status.url} ${status.title}` : 'opening';
  } catch {
    return null;
  }
}

/**
 * Spotify's sign-in in a window over the kiosk's page: the same sign-in a phone is handed (usePhoneSignIn), opened in a
 * browser window of the kiosk's own. It opens by itself, moves to a new sign-in when the last one lapses, and closes once
 * someone is signed in (then `onSignedIn` is called) or this is no longer shown. `page` says what is in it. Closed by
 * whoever is there, or because Spotify signed nobody in (`error` says why), it stays closed until `open`.
 */
export function useSignInWindow(onSignedIn: () => void): {
  page: SignInWindowPage;
  error: string | null;
  open: () => void;
} {
  const [page, setPage] = useState<SignInWindowPage>('opening');
  const [isWanted, setIsWanted] = useState(true);
  const onSignedInRef = useRef(onSignedIn);
  useEffect(() => {
    onSignedInRef.current = onSignedIn;
  }, [onSignedIn]);
  const finish = useCallback(() => {
    void post('/popup/close').then(() => onSignedInRef.current());
  }, []);
  const { code, error } = usePhoneSignIn(finish);
  const url = typeof code === 'object' ? code.pageUrl : null;
  const isUnavailable = code === 'unavailable';
  // The sign-in after one that signed nobody in waits to be asked for: opened by itself, it would hide the error.
  const [lastUrl, setLastUrl] = useState(url);
  if (url !== lastUrl) {
    setLastUrl(url);
    if (error !== null) {
      setIsWanted(false);
      setPage('closed');
    }
  }
  useEffect(() => {
    if (error !== null) void post('/popup/close');
  }, [error, url]);

  useEffect(() => {
    if (!isWanted || url === null) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const follow = async () => {
      const next = await askPage();
      if (!isCurrent) return;
      if (next !== null) setPage(next);
      if (next === 'closed') setIsWanted(false);
      else timer = setTimeout(() => void follow(), WINDOW_POLL_MS);
    };
    void post('/popup/open', { url }).then(isOpen => {
      if (!isCurrent) return;
      if (isOpen) {
        void follow();
      } else {
        setPage('closed');
        setIsWanted(false);
      }
    });
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [isWanted, url]);

  useEffect(() => () => void post('/popup/close'), []);

  const open = useCallback(() => {
    setPage('opening');
    setIsWanted(true);
  }, []);
  return { page: isUnavailable ? 'closed' : page, error, open };
}
