import { useEffect } from 'react';
import { debugLog } from '../utils/debugLog';

/** Writes `message` to the debug log each time it changes to a new, non-empty value. */
export function useLogChanges(message: string | null | undefined, source: string) {
  useEffect(() => {
    if (message) debugLog('error', source, message);
  }, [message, source]);
}
