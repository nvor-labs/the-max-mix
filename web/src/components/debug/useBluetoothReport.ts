import { useCallback, useEffect, useState } from 'react';
import { readBluetoothReport } from '../../utils/bluetoothMonitor';
import type { BluetoothReport } from '../../utils/bluetoothMonitor';
import { errorMessage } from '../../utils/errorMessage';

const POLL_MS = 2000;

export interface BluetoothReading {
  report: BluetoothReport | null;
  /** Why the last read failed, or null when it didn't. */
  error: string | null;
  /** When the report was read (ms since 1970). */
  now: number;
  /** Shows a change to the report before the Pi's next one has it. */
  change: (part: Partial<BluetoothReport>) => void;
}

/** Reads the Pi's Bluetooth report every POLL_MS while mounted; never when not `enabled`, as off the kiosk. */
export function useBluetoothReport(enabled: boolean): BluetoothReading {
  const [report, setReport] = useState<BluetoothReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const read = async () => {
      try {
        const next = await readBluetoothReport();
        if (cancelled) return;
        setReport(next);
        setError(null);
        setNow(Date.now());
      } catch (caught) {
        if (!cancelled) setError(errorMessage(caught));
      }
    };
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled]);
  const change = useCallback((part: Partial<BluetoothReport>) => {
    setReport(current => current && { ...current, ...part });
  }, []);
  return { report, error, now, change };
}
