import { useCallback, useEffect, useRef, useState } from 'react';
import type { TouchscreenConfig } from 'countdown-api';
import { loadDeviceConfig, saveConfigSection } from '../countdown/config';
import type { ConfigSection } from '../countdown/config';

/** How long a section waits after a change before it saves, so a run of quick taps sends only the last one. */
export const SAVE_DEBOUNCE_MS = 500;

/**
 * How often the kiosk asks the server for its config again while it runs, so a change made on the settings site reaches
 * the screen.
 */
export const CONFIG_REFRESH_MS = 5 * 60_000;

/**
 * `next`, with each section that hasn't changed since `before` kept as the same object, and `before` itself when
 * nothing has: what reads a section (the Dashboard's stops, place and postcode) then only acts on a real change.
 */
function keepUnchanged(before: TouchscreenConfig | null, next: TouchscreenConfig): TouchscreenConfig {
  if (!before) return next;
  let changed = false;
  const kept: Record<string, unknown> = { ...next };
  for (const [key, value] of Object.entries(next)) {
    const old = (before as unknown as Record<string, unknown>)[key];
    if (JSON.stringify(old) === JSON.stringify(value)) kept[key] = old;
    else changed = true;
  }
  return changed ? (kept as unknown as TouchscreenConfig) : before;
}

/** How long the Saved tick, or the message for a change that didn't save, stays up. */
const SAVE_NOTE_MS = 2500;

/** Where the last save stands, for the Settings tab's Saved tick and its message when a change didn't save. */
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed';

export interface DeviceConfig {
  /**
   * The config as the kiosk shows it: the server's, with any change not yet saved already in it. Null until the kiosk
   * has one, which is once someone owns it: the kiosk keeps its device ID only once someone has scanned its pairing QR
   * code and signed in.
   */
  config: TouchscreenConfig | null;
  /** Whether changes go to the server: once someone owns the kiosk. Before that the kiosk's settings are its own. */
  owned: boolean;
  /** Changes one section at once and saves it a moment later; a failed save puts the section back as it was. */
  save: <K extends ConfigSection>(section: K, value: NonNullable<TouchscreenConfig[K]>) => void;
  status: SaveStatus;
  /** Gets the config from the server again (the Settings tab does, each time it opens). */
  reload: () => void;
}

/**
 * The kiosk's config from countdown-server: loaded at start, every few minutes after and whenever asked, and saved a
 * section at a time from the Settings tab. Each change shows at once and saves in the background; a failed save undoes it, and a save the server
 * calls out of date loads the latest config instead.
 */
export function useDeviceConfig(): DeviceConfig {
  const [config, setConfig] = useState<TouchscreenConfig | null>(null);
  const [status, setStatus] = useState<SaveStatus>('idle');
  // The config as the server last gave it, which a failed save goes back to.
  const savedRef = useRef<TouchscreenConfig | null>(null);
  // Loads and saves are numbered as they go out: savedRef keeps the answer to the last one sent that has answered, as
  // an answer to an older one, coming after it, says what the server had before.
  const sentRef = useRef(0);
  const savedFromRef = useRef(0);
  const keepSaved = useCallback((sent: number, saved: TouchscreenConfig) => {
    if (sent < savedFromRef.current) return;
    savedFromRef.current = sent;
    savedRef.current = saved;
  }, []);
  // The config as shown, changes and all, which the next change builds on.
  const shownRef = useRef<TouchscreenConfig | null>(null);
  // The sections waiting to save.
  const timersRef = useRef(new Map<ConfigSection, ReturnType<typeof setTimeout>>());
  // How many saves of each section are still waiting for the server's answer. Saves go one at a time, so a section
  // changed again while its save is out can have two.
  const savingRef = useRef(new Map<ConfigSection, number>());
  // How many times each section has been changed, so the answer to a save can tell whether a newer change came since.
  const editsRef = useRef(new Map<ConfigSection, number>());
  const mountedRef = useRef(true);

  const show = useCallback((next: TouchscreenConfig | null) => {
    shownRef.current = next;
    setConfig(next);
  }, []);

  const reload = useCallback(() => {
    // The sections changed and not yet saved: waiting to save or waiting for the server's answer.
    const unsaved = () => new Set<ConfigSection>([...timersRef.current.keys(), ...savingRef.current.keys()]);
    // A section unsaved as the request goes out, or changed while it is out, keeps what the kiosk shows: the answer may
    // be from before that change was saved.
    const kept = unsaved();
    const edits = new Map(editsRef.current);
    const sent = ++sentRef.current;
    void loadDeviceConfig().then(loaded => {
      if (!loaded || !mountedRef.current) return;
      keepSaved(sent, loaded);
      for (const key of unsaved()) kept.add(key);
      for (const [key, count] of editsRef.current) if (edits.get(key) !== count) kept.add(key);
      const shown = shownRef.current;
      let next = loaded;
      if (shown) for (const key of kept) next = { ...next, [key]: shown[key] };
      next = keepUnchanged(shown, next);
      if (next !== shown) show(next);
    });
  }, [keepSaved, show]);

  useEffect(() => {
    mountedRef.current = true;
    const timers = timersRef.current;
    reload();
    const refresh = setInterval(reload, CONFIG_REFRESH_MS);
    return () => {
      mountedRef.current = false;
      clearInterval(refresh);
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [reload]);

  useEffect(() => {
    if (status !== 'saved' && status !== 'failed') return;
    const timer = setTimeout(() => {
      setStatus('idle');
    }, SAVE_NOTE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [status]);

  const save = useCallback(
    <K extends ConfigSection>(section: K, value: NonNullable<TouchscreenConfig[K]>) => {
      const shown = shownRef.current;
      if (!shown) return;
      show({ ...shown, [section]: value });
      const edit = (editsRef.current.get(section) ?? 0) + 1;
      editsRef.current.set(section, edit);
      const timers = timersRef.current;
      const saving = savingRef.current;
      clearTimeout(timers.get(section));
      timers.set(
        section,
        setTimeout(() => {
          timers.delete(section);
          saving.set(section, (saving.get(section) ?? 0) + 1);
          setStatus('saving');
          const sent = ++sentRef.current;
          void saveConfigSection(section, value).then(result => {
            const left = (saving.get(section) ?? 1) - 1;
            if (left > 0) saving.set(section, left);
            else saving.delete(section);
            if (!mountedRef.current) return;
            // A newer change to the section since this one is shown already and saves after it, so this answer
            // neither shows the section nor puts it back.
            const isLatest = editsRef.current.get(section) === edit;
            if ('saved' in result) {
              keepSaved(sent, result.saved);
              if (!isLatest) return;
              const current = shownRef.current ?? result.saved;
              // Another section changed meanwhile keeps its change; this one takes the server's answer.
              show({ ...current, [section]: result.saved[section] });
              setStatus('saved');
              return;
            }
            if (isLatest) setStatus('failed');
            if (result.error === 'conflict') {
              reload();
              return;
            }
            const before = savedRef.current;
            const current = shownRef.current;
            if (isLatest && before && current) show({ ...current, [section]: before[section] });
          });
        }, SAVE_DEBOUNCE_MS)
      );
    },
    [keepSaved, reload, show]
  );

  return { config, owned: config !== null, save, status, reload };
}
