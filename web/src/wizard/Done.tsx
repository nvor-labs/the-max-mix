import { useEffect, useState } from 'react';
import type { StringId } from '../i18n/strings';
import { useT } from '../i18n/translate';
import { closePage } from './browser';
import { Tick } from './parts';

/** How long Close waits for the browser to close the page before it takes it that it won't. */
export const CLOSE_WAIT_MS = 300;

/** What the end page says is done: the whole setup, or one step done alone after it. */
type Finished = 'setup' | 'key' | 'location';

const FINISHED: Record<Finished, { lead: StringId; note: StringId }> = {
  setup: { lead: 'wizard.done_lead', note: 'wizard.done_note' },
  key: { lead: 'wizard.key_saved', note: 'wizard.key_saved_note' },
  location: { lead: 'wizard.location_saved', note: 'wizard.location_saved_note' }
};

/**
 * The end: the screen is ready (or, with `finished`, its Soloist key or its location is). It closes the page if the browser lets it, at
 * once and on Close: browsers close only a tab a script opened, so for one a camera's QR scan opened both may do
 * nothing, and the page stays as the end of the visit. Close is a tap of its own, which some browsers count; still here
 * after it, the button goes.
 */
export default function Done({ finished = 'setup' }: Readonly<{ finished?: Finished }>) {
  const t = useT();
  const [isClosing, setIsClosing] = useState(false);
  const [canClose, setCanClose] = useState(true);
  useEffect(() => {
    closePage();
  }, []);
  useEffect(() => {
    if (!isClosing) return;
    const timer = setTimeout(() => setCanClose(false), CLOSE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [isClosing]);
  return (
    <>
      <Tick />
      <h2 className="lead">{t(FINISHED[finished].lead)}</h2>
      <p className="note">{t(FINISHED[finished].note)}</p>
      {canClose && (
        <button
          type="button"
          className="button"
          onClick={() => {
            closePage();
            setIsClosing(true);
          }}
        >
          {t('common.close')}
        </button>
      )}
    </>
  );
}
