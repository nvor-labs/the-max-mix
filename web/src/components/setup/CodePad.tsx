import { useRef } from 'react';
import { Check, Delete, X } from 'lucide-react';
import { useT } from '../../i18n/translate';
import { pressCodeKey } from '../../utils/kioskWindow';

/**
 * Number keys for the code Spotify sent, for whoever has no phone at hand: each tap goes straight into the box in the
 * window beside them (server/src/spotify-login.ts), which shows what has been typed. The code is never kept here.
 */
export default function CodePad({ onClose }: Readonly<{ onClose: () => void }>) {
  const t = useT();
  // Each key waits for the one before it, so quick taps arrive in order.
  const lastRef = useRef(Promise.resolve());
  const press = (key: string) => {
    lastRef.current = lastRef.current.then(() => pressCodeKey(key));
  };
  return (
    <div className="code-pad" role="group" aria-label={t('setup.code_pad')}>
      {Array.from('123456789', digit => (
        <button key={digit} type="button" onClick={() => press(digit)}>
          {digit}
        </button>
      ))}
      <button type="button" aria-label={t('keyboard.delete')} onClick={() => press('Backspace')}>
        <Delete aria-hidden="true" />
      </button>
      <button type="button" onClick={() => press('0')}>
        0
      </button>
      <button type="button" className="is-enter" aria-label={t('common.ok')} onClick={() => press('Enter')}>
        <Check aria-hidden="true" />
      </button>
      <button type="button" className="code-pad-close" onClick={onClose}>
        <X aria-hidden="true" />
        {t('common.close')}
      </button>
    </div>
  );
}
