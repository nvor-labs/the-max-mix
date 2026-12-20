import { useEffect, useMemo, useState } from 'react';
import { describeStop, learnStopNames } from './search';

/** How long after looking for a station's lines they are looked for again, when they weren't found. */
export const ASK_AGAIN_MS = 60 * 60_000;

// When each station's lines were last looked for: a board comes round every few seconds.
const askedAt = new Map<string, number>();

/**
 * The lines that stop at the saved New York station `id` ("MTA:902"), as the kiosk keeps them with its name; undefined
 * for no station, or while they aren't known, when they are looked for.
 */
export function useStationLines(id: string | undefined): string[] | undefined {
  const [learnt, setLearnt] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- learnt: the lines kept changed.
  const lines = useMemo(() => (id ? describeStop({ source: 'mta', id }).lines : undefined), [id, learnt]);
  const lacking = lines ? undefined : id;
  useEffect(() => {
    if (!lacking || Date.now() - (askedAt.get(lacking) ?? -Infinity) < ASK_AGAIN_MS) return;
    askedAt.set(lacking, Date.now());
    let cancelled = false;
    void learnStopNames().then(found => {
      if (found && !cancelled) setLearnt(count => count + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [lacking]);
  return lines;
}
