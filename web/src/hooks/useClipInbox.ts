import { useCallback, useEffect, useRef, useState } from 'react';
import { clipInbox, deleteClip, markClipHeard } from '../countdown/clips';
import type { InboxClip } from '../countdown/clips';

/** How often the inbox is read, for the Messages tab's badge. */
export const CLIP_INBOX_POLL_MS = 30_000;

// Whether countdown-server last said this kiosk has clips, so the Messages tab is there at a start without the server.
const AVAILABLE_KEY = 'maxmix.clipsAvailable';

function storedAvailable(): boolean {
  try {
    return localStorage.getItem(AVAILABLE_KEY) === '1';
  } catch {
    return false;
  }
}

function storeAvailable(available: boolean): void {
  try {
    if (available) localStorage.setItem(AVAILABLE_KEY, '1');
    else localStorage.removeItem(AVAILABLE_KEY);
  } catch {
    // Storage is unavailable: the tab waits for the server's answer at the next start.
  }
}

export interface ClipInboxState {
  /** Whether the kiosk has clips: the server answered its inbox (and did not say it has none, or nobody owns it). */
  available: boolean;
  /** The clips sent here, newest first; null until the first answer. */
  clips: readonly InboxClip[] | null;
  /** How many of them haven't been played here. */
  unread: number;
  /** Reads the inbox again now. */
  refresh: () => void;
  /** Marks a clip played, here at once and on the server. */
  markHeard: (id: string) => void;
  /** Takes a clip out of the inbox, here at once and on the server. */
  remove: (id: string) => void;
}

/**
 * The kiosk's clip inbox, read from countdown-server every CLIP_INBOX_POLL_MS while `enabled`, and again each time
 * `open` (the Messages tab) turns true. While `paused` (the screen asleep) it reads nothing and keeps what it has, and
 * reads at once when it carries on. A missed answer keeps the last one.
 */
export function useClipInbox(enabled: boolean, open: boolean, paused = false): ClipInboxState {
  const [available, setAvailable] = useState(storedAvailable);
  const [clips, setClips] = useState<readonly InboxClip[] | null>(null);
  const [asked, setAsked] = useState(0);
  // Ones taken out here, which an answer already on its way would otherwise bring back.
  const removedRef = useRef(new Set<string>());

  const refresh = useCallback(() => setAsked(count => count + 1), []);

  useEffect(() => {
    if (!enabled || paused) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const answer = await clipInbox(controller.signal);
      if (controller.signal.aborted) return;
      if (typeof answer === 'string') {
        setAvailable(false);
        storeAvailable(false);
        setClips(null);
      } else if (answer !== null) {
        setAvailable(true);
        storeAvailable(true);
        setClips(answer.filter(clip => !removedRef.current.has(clip.id)));
      }
      timer = setTimeout(() => void read(), CLIP_INBOX_POLL_MS);
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
    // Opening the tab reads it again at once (closing it too, which does no harm).
  }, [enabled, open, paused, asked]);

  const markHeard = useCallback((id: string) => {
    setClips(current => current?.map(clip => (clip.id === id ? { ...clip, heard: true } : clip)) ?? null);
    void markClipHeard(id);
  }, []);

  const remove = useCallback((id: string) => {
    removedRef.current.add(id);
    setClips(current => current?.filter(clip => clip.id !== id) ?? null);
    void deleteClip(id);
  }, []);

  const unread = clips?.filter(clip => !clip.heard).length ?? 0;
  return { available: enabled && available, clips, unread, refresh, markHeard, remove };
}
