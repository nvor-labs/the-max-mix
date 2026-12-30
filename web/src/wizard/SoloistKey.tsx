import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { SOLOIST_KEY_PAGE } from '../../../shared/src/soloist';
import { useT } from '../i18n/translate';
import { saveSoloistKey } from './api';
import type { KeySave } from './api';
import { Line } from './parts';

/**
 * Where the owner pastes the touchscreen's one Spotify Soloist API key, which the server saves for it over any it had.
 * Where the browser lets a page read the clipboard, Paste
 * takes the key from it and saves it in one tap, and Save key steps back to being the way for a key pasted or typed
 * by hand. `onSaved` says the key is saved.
 */
export default function SoloistKey({ deviceId, onSaved }: Readonly<{ deviceId: string; onSaved: () => void }>) {
  const t = useT();
  const [key, setKey] = useState('');
  const [problem, setProblem] = useState<Exclude<KeySave, 'saved'> | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isClipboardRefused, setIsClipboardRefused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Only on a secure page, in a browser that lets a page read the clipboard at all.
  const canPaste = typeof (navigator as Partial<Navigator>).clipboard?.readText === 'function';

  const save = async (value: string) => {
    setIsSaving(true);
    const result = await saveSoloistKey(deviceId, value.trim());
    setIsSaving(false);
    if (result === 'saved') onSaved();
    else setProblem(result);
  };
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    void save(key);
  };
  const paste = async () => {
    let text = '';
    try {
      const pasted = await navigator.clipboard.readText();
      text = pasted.trim();
    } catch {
      // Refused (the browser's own Paste prompt dismissed, or no permission): the box still takes one by hand.
    }
    setIsClipboardRefused(text === '');
    if (!text) {
      inputRef.current?.focus();
      return;
    }
    setKey(text);
    // Straight on: the key is in the box, and there is nothing to check before saving it.
    await save(text);
  };

  return (
    <>
      <h2 className="lead">{t('wizard.key_lead')}</h2>
      <p className="note">
        <Line
          id="wizard.key_note"
          name="dashboard"
          part={
            <a href={SOLOIST_KEY_PAGE} target="_blank" rel="noopener noreferrer">
              {t('wizard.key_dashboard')}
            </a>
          }
        />
      </p>
      {problem !== null && (
        <p className="problem" role="alert">
          {t(problem === 'invalid' ? 'wizard.key_invalid' : 'wizard.failed')}
        </p>
      )}
      <form className="panel" autoComplete="off" onSubmit={submit}>
        <div className="field">
          <label htmlFor="api_key">{t('wizard.key_label')}</label>
          <input
            ref={inputRef}
            type="password"
            id="api_key"
            name="api_key"
            className="input"
            autoComplete="off"
            required
            value={key}
            onChange={event => setKey(event.target.value)}
          />
          {isClipboardRefused && (
            <p className="problem" role="status">
              {t('wizard.key_clipboard')}
            </p>
          )}
          <p className="hint">{t('wizard.key_hint')}</p>
        </div>
        <div className="actions">
          {canPaste && (
            <button type="button" className="button" disabled={isSaving} onClick={() => void paste()}>
              {t('wizard.key_paste')}
            </button>
          )}
          <button type="submit" className={canPaste ? 'button is-quiet' : 'button'} disabled={isSaving}>
            {t('wizard.key_save')}
          </button>
        </div>
      </form>
    </>
  );
}
