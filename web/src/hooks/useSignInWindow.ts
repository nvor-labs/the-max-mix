import { useCallback, useEffect, useRef, useState } from 'react';
import { deviceSecret } from '../countdown/registration';
import { countdownApi } from '../countdown/server';
import { askWindowPage, closeWindow, openWindow, typeSpotifyLogin, WINDOW_POLL_MS } from '../utils/kioskWindow';
import type { WindowPage } from '../utils/kioskWindow';
import { usePhoneSignIn } from './usePhoneSignIn';

/** Spotify's own login page, the one the kiosk types into. */
const LOGIN_PAGE = 'https://accounts.spotify.com/';

/**
 * Spotify's sign-in in a window over the kiosk's page: the same sign-in a phone is handed (usePhoneSignIn), opened in a
 * browser window of the kiosk's own. It opens by itself, moves to a new sign-in when the last one lapses, and closes once
 * this is no longer shown. Once someone is signed in, `onSignedIn` is called (the page reloads): the window is left open
 * and signed in, so the next chapter can read the Soloist key off the dashboard in its background (useSoloistKeyWindow).
 * While it shows Spotify's login page the kiosk types what their phone left for it there; `isCodeWanted` is whether that
 * page has a box for the code. `page` says what is in it. Closed by whoever is there, or because Spotify signed nobody in
 * (`error` says why), it stays closed until `open`.
 */
export function useSignInWindow(onSignedIn: () => void): {
  page: WindowPage;
  error: string | null;
  isCodeWanted: boolean;
  open: () => void;
} {
  const [page, setPage] = useState<WindowPage>('opening');
  const [isWanted, setIsWanted] = useState(true);
  const [isCodeWanted, setIsCodeWanted] = useState(false);
  const onSignedInRef = useRef(onSignedIn);
  useEffect(() => {
    onSignedInRef.current = onSignedIn;
  }, [onSignedIn]);
  const finish = useCallback(() => {
    onSignedInRef.current();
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
    if (error !== null) void closeWindow();
  }, [error, url]);

  useEffect(() => {
    if (!isWanted || url === null) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const follow = async () => {
      const next = await askWindowPage();
      const server = countdownApi();
      const box = server && next?.startsWith(LOGIN_PAGE) ? await typeSpotifyLogin(server, deviceSecret()) : null;
      if (!isCurrent) return;
      if (next !== null) setPage(next);
      setIsCodeWanted(box === 'code');
      if (next === 'closed') setIsWanted(false);
      else timer = setTimeout(() => void follow(), WINDOW_POLL_MS);
    };
    void openWindow(url).then(isOpen => {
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

  useEffect(() => () => void closeWindow(), []);

  const open = useCallback(() => {
    setPage('opening');
    setIsWanted(true);
  }, []);
  return { page: isUnavailable ? 'closed' : page, error, isCodeWanted, open };
}
