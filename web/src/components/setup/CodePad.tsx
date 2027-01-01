import { useRef } from 'react';
import { Check, Delete } from 'lucide-react';
import { useT } from '../../i18n/translate';
import { pressCodeKey } from '../../utils/kioskWindow';

/**
 * Number keys for the code Spotify sent, for whoever has no phone at hand: each tap goes straight into the box in the
 * window beside them (server/src/spotify-login.ts), which shows what has been typed. The code is never kept here.
 */
export default function CodePad() {
  const t = useT();
  // Each key waits for the one before it, so quick taps arrive in order.
  const lastRef = useRef(Promise.resolve());
  const press = (key: string) => {
    lastRef.current = lastRef.current.then(() => pressCodeKey(key));
  };
  const digits = (from: string) =>
    Array.from(from, digit => (
      <button key={digit} type="button" onClick={() => press(digit)}>
        {digit}
      </button>
    ));
  return (
    <div className="code-pad" role="group" aria-label={t('setup.code_pad')}>
      {digits('123')}
      <button type="button" aria-label={t('keyboard.delete')} onClick={() => press('Backspace')}>
        <Delete aria-hidden="true" />
      </button>
      {digits('456')}
      <button type="button" className="is-enter" aria-label={t('common.ok')} onClick={() => press('Enter')}>
        <Check aria-hidden="true" />
      </button>
      {digits('7890')}
    </div>
  );
}
