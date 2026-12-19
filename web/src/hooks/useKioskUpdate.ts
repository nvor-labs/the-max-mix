import { useCallback, useEffect, useRef, useState } from 'react';
import { debugLog } from '../utils/debugLog';
import { getDismissedOffer, isRelease, piVersion, restartKiosk, setDismissedOffer } from '../utils/kiosk';
import type { PiVersion } from '../utils/kiosk';
import { fetchUpdateStatus, openUpdateStream } from '../utils/kioskService';
import type { UpdateStatus } from '../utils/kioskService';

/** Give up following an update after this long; an install over a slow connection can take minutes. */
const GIVE_UP_MS = 20 * 60 * 1000;
/** How often the kiosk asks its service where its software stands. The answer comes from the Pi's disk, so it is cheap. */
export const STATUS_EVERY_MS = 30_000;
/** Logged by the Pi's updater (server/src/image-update.ts) as RAUC installs. */
const INSTALL_PROGRESS = /Update progress: (\d+)%/;
/** How long the percentage may stand still before the bar shows only that the install is still at work. */
export const STALLED_AFTER_MS = 8000;

/** What is known before the kiosk service has said anything. */
const NO_STATUS: UpdateStatus = {
  channel: null,
  current: null,
  installed: null,
  failed: null,
  busy: false,
  offeredAt: null
};

/** The Pi's version, `<ref>+<commit>`, as the ref and commit the settings show. */
function parseVersion(value: string | null): PiVersion | null {
  const plus = value?.indexOf('+') ?? -1;
  return value && plus > 0 ? { ref: value.slice(0, plus), commit: value.slice(plus + 1, plus + 8) } : null;
}

/** How a version is named on screen: the release tag, or for a build that is no release its name and short commit. */
export function versionLabel(value: string): string {
  const version = parseVersion(value);
  if (!version) return value;
  return isRelease(version.ref) ? version.ref : `${version.ref} ${version.commit}`;
}

/**
 * Where an update someone started (Check for updates) has got, or how it ended. `version` is `<ref>+<commit>` when the
 * kiosk said which.
 */
type UpdateProgress =
  | { state: 'checking' }
  | { state: 'installing'; version: string | null }
  | { state: 'installed'; version: string | null }
  | { state: 'done' }
  /** The kiosk could not check: it did not reach the channel, or has no network. */
  | { state: 'unreachable' }
  | { state: 'failed'; message: string | null }
  /** The connection ended before the update did. */
  | { state: 'lost' }
  /** The kiosk service never took the connection. */
  | { state: 'unanswered' }
  /** The update took longer than anyone waits for it. */
  | { state: 'gave-up' };

/** The kiosk's software: what it runs, what waits for a restart, and how an update someone started is going. */
export interface KioskUpdate {
  version: PiVersion | null;
  release: boolean;
  /** The channel the Pi follows (stable or beta), or null until it says. */
  channel: string | null;
  /** A version installed and waiting for a restart (`<ref>+<commit>`), or null. */
  installed: string | null;
  /** The newest version on the channel, when it failed to start here before and so is not installed. */
  failed: string | null;
  /** True while the Pi installs an update in the background, such as the nightly one. */
  busy: boolean;
  /** True from the moment someone starts an update until it ends. */
  isUpdating: boolean;
  /** Where the update someone started has got, or how it ended; null until one has started. */
  progress: UpdateProgress | null;
  /** How far the install has got, in percent, for the progress bar; null until said. */
  percent: number | null;
  /**
   * The percentage has stood still for a while: the kiosk reports none while it copies the system image, the longest
   * step of an install, so the bar shows that it is still at work rather than how far it is.
   */
  isStalled: boolean;
  /** Whether the "Restarting to update" countdown shows: an installed update was offered and not put off. */
  countdown: boolean;
  /** Checks the channel and installs anything newer, in the background; the countdown follows an install. */
  start: () => void;
  /** Restarts into the installed update (when the countdown runs out). */
  restartNow: () => void;
  /** "Not now": the update stays installed and starts in the next nightly window; this offer is not made again. */
  notNow: () => void;
}

/**
 * Follows the Pi's software. Off the kiosk (`enabled` false) it does nothing. On the kiosk it reads where the software
 * stands every STATUS_EVERY_MS: the Pi checks its channel by itself every night and installs in the background, then
 * offers to restart, which the countdown shows. Starting an update does the same at once, and writes every line it
 * prints to the debug console.
 */
export function useKioskUpdate(enabled: boolean): KioskUpdate {
  const [version] = useState(() => (enabled ? piVersion() : null));
  const [isUpdating, setIsUpdating] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  // The percentage that stood still for STALLED_AFTER_MS; it counts only while it is still the one shown.
  const [stalledAt, setStalledAt] = useState<number | null>(null);
  // The kiosk service's answer to GET /update/status; null until it has given one.
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  // When the offer last put off with "Not now" was made, and whether an update just installed here offers it at once
  // (before the next answer carries its offeredAt).
  const [dismissed, setDismissed] = useState(getDismissedOffer);
  const [offeredHere, setOfferedHere] = useState(false);

  // The connection that carries the update: opening it starts the update, and the kiosk sends the journal lines as they
  // are written. Closed when the page lets go of it, so no update outlives the hook's listening.
  const streamRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      streamRef.current?.();
    },
    []
  );

  useEffect(() => {
    if (!isUpdating || percent === null) return;
    const timer = setTimeout(() => {
      setStalledAt(percent);
    }, STALLED_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [isUpdating, percent]);

  // Gives up waiting for an update that never ends.
  useEffect(() => {
    if (!isUpdating) return;
    const timer = setTimeout(() => {
      streamRef.current?.();
      streamRef.current = null;
      setProgress({ state: 'gave-up' });
      setIsUpdating(false);
    }, GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [isUpdating]);

  // Read at once, every STATUS_EVERY_MS after, and again at once whenever refresh is called. An answer that could not be
  // had (the service not answering) does not throw away an earlier one that could.
  const [refreshes, setRefreshes] = useState(0);
  const refresh = useCallback(() => setRefreshes(count => count + 1), []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const read = () => {
      void fetchUpdateStatus(controller.signal).then(found => {
        if (found && !controller.signal.aborted) setStatus(found);
      });
    };
    read();
    const timer = setInterval(read, STATUS_EVERY_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [enabled, refreshes]);

  const shown = (status && parseVersion(status.current)) ?? version;
  const release = Boolean(shown && isRelease(shown.ref));
  const installed = status?.installed ?? null;
  const offeredAt = status?.offeredAt ?? null;

  const start = useCallback(() => {
    streamRef.current?.();
    setProgress({ state: 'checking' });
    setPercent(null);
    setStalledAt(null);
    setIsUpdating(true);
    let isOpen = false;
    let isEnded = false;
    streamRef.current = openUpdateStream({
      onOpen: () => {
        isOpen = true;
      },
      onEvent: event => {
        if (event.type === 'status') {
          switch (event.state) {
            case 'installing': {
              setProgress({ state: 'installing', version: event.message ?? null });
              break;
            }
            case 'installed': {
              isEnded = true;
              const ready = event.message ?? null;
              setProgress({ state: 'installed', version: ready });
              if (ready) setStatus(previous => ({ ...(previous ?? NO_STATUS), installed: ready, busy: false }));
              setOfferedHere(true);
              setIsUpdating(false);
              refresh();
              break;
            }
            case 'done': {
              // A "done" after "installed" does not take back that something waits for a restart.
              if (!isEnded) setProgress({ state: 'done' });
              isEnded = true;
              setIsUpdating(false);
              break;
            }
            case 'unreachable': {
              isEnded = true;
              setProgress({ state: 'unreachable' });
              setIsUpdating(false);
              break;
            }
            case 'failed': {
              isEnded = true;
              setProgress({ state: 'failed', message: event.message ?? null });
              setIsUpdating(false);
              break;
            }
            default:
          }
          return;
        }
        const counted = event.type === 'log' ? INSTALL_PROGRESS.exec(event.line) : null;
        if (counted) {
          // Drives the bar only: a line for every step would bury the debug console.
          setPercent(Number(counted[1]));
          return;
        }
        debugLog(event.type === 'error' ? 'error' : 'info', 'update', event.line);
      },
      onClose: () => {
        streamRef.current = null;
        refresh();
        if (isEnded) return;
        setProgress({ state: isOpen ? 'lost' : 'unanswered' });
        setIsUpdating(false);
      }
    });
  }, [refresh]);

  const notNow = useCallback(() => {
    // The Pi and its browser share a clock, so now is never before the offer being put off, even one made here that
    // the service has not said when yet.
    const at = Math.max(offeredAt ?? 0, Date.now());
    setDismissed(at);
    setDismissedOffer(at);
    setOfferedHere(false);
  }, [offeredAt]);

  const offered = offeredHere || (offeredAt !== null && (dismissed === null || offeredAt > dismissed));

  return {
    version: shown,
    release,
    channel: status?.channel ?? null,
    installed,
    failed: status?.failed ?? null,
    busy: status?.busy ?? false,
    isUpdating,
    progress,
    percent,
    isStalled: isUpdating && percent !== null && stalledAt === percent,
    countdown: enabled && installed !== null && !isUpdating && offered,
    start,
    restartNow: restartKiosk,
    notNow
  };
}
