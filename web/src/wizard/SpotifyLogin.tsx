import { useState } from 'react';
import type { SyntheticEvent } from 'react';
import type { StringId } from '../i18n/strings';
import { useT } from '../i18n/translate';
import { leaveSpotifyLogin } from './api';
import type { LoginKind, Saved } from './api';

/** Whether what is typed is a whole code, which goes without a tap. */
export const isWholeCode = (typed: string): boolean => /^\d{6}$/.test(typed.trim());

interface Words {
  lead: StringId;
  note: StringId;
  label: StringId;
  invalid: StringId;
  send: StringId;
}

/** What each page of the sign-in says. */
export const LOGIN_WORDS: Record<LoginKind, Words> = {
  email: {
    lead: 'wizard.login_email_lead',
    note: 'wizard.login_email_note',
    label: 'wizard.login_email',
    invalid: 'wizard.login_email_invalid',
    send: 'common.continue'
  },
  code: {
    lead: 'wizard.login_code_lead',
    note: 'wizard.login_code_note',
    label: 'wizard.login_code',
    invalid: 'wizard.login_code_invalid',
    send: 'wizard.login_code_send'
  }
};

/** The box for the email or the code, which the phone can fill in with what belongs in it. */
export function LoginField({
  kind,
  value,
  isSending,
  onChange
}: Readonly<{ kind: LoginKind; value: string; isSending: boolean; onChange: (typed: string) => void }>) {
  const t = useT();
  return (
    <div className="field">
      <label htmlFor={kind}>{t(LOGIN_WORDS[kind].label)}</label>
      <input
        {...(kind === 'email'
          ? { type: 'email', autoComplete: 'email' }
          : { type: 'text', autoComplete: 'one-time-code', inputMode: 'numeric' })}
        id={kind}
        name={kind}
        className="input"
        value={value}
        readOnly={isSending}
        onChange={event => onChange(event.target.value)}
      />
    </div>
  );
}

/**
 * Signing in to Spotify on the touchscreen's own screen, from the phone: the owner's Spotify email (`email`, the one they
 * are signed in here with, to begin with), then the code Spotify sends them, which this page's boxes let the phone fill
 * in. Each is left for the touchscreen, which types it into Spotify's page. The code goes as soon as it is whole, and
 * another can follow it, for one Spotify didn't take. `onPhone` signs in on this phone instead.
 */
export default function SpotifyLogin({
  deviceId,
  email = '',
  onPhone
}: Readonly<{ deviceId: string; email?: string | undefined; onPhone: () => void }>) {
  const t = useT();
  const [kind, setKind] = useState<LoginKind>('email');
  const [value, setValue] = useState(email);
  const [problem, setProblem] = useState<Exclude<Saved, 'saved'> | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isCodeSent, setIsCodeSent] = useState(false);
  const words = LOGIN_WORDS[kind];
  const isOffered = kind === 'email' && email !== '' && value === email;

  const show = (next: LoginKind) => {
    setKind(next);
    setValue(next === 'email' ? email : '');
    setProblem(null);
    setIsCodeSent(false);
  };
  const send = async (typed: string) => {
    setIsSending(true);
    const result = await leaveSpotifyLogin(deviceId, kind, typed);
    setIsSending(false);
    if (result !== 'saved') {
      setProblem(result);
    } else if (kind === 'email') {
      show('code');
    } else {
      setProblem(null);
      setValue('');
      setIsCodeSent(true);
    }
  };
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    void send(value);
  };
  const change = (typed: string) => {
    setValue(typed);
    if (kind === 'code' && isWholeCode(typed)) void send(typed);
  };

  return (
    <>
      <h2 className="lead">{t(isOffered ? 'wizard.login_email_offered' : words.lead)}</h2>
      <p className="note">{t(words.note)}</p>
      {problem !== null && (
        <p className="problem" role="alert">
          {t(problem === 'invalid' ? words.invalid : 'wizard.failed')}
        </p>
      )}
      {isCodeSent && (
        <p className="note" role="status">
          {t('wizard.login_code_sent')}
        </p>
      )}
      {/* A box of its own for each, so the phone offers what belongs in it. The server says what is wrong with one. */}
      <form key={kind} className="panel" noValidate onSubmit={submit}>
        <LoginField kind={kind} value={value} isSending={isSending} onChange={change} />
        <div className="actions">
          <button type="submit" className="button" disabled={isSending}>
            {t(words.send)}
          </button>
          {kind === 'code' && (
            <button type="button" className="button is-quiet" disabled={isSending} onClick={() => show('email')}>
              {t('wizard.login_other_email')}
            </button>
          )}
        </div>
      </form>
      <button type="button" className="button is-quiet" onClick={onPhone}>
        {t('wizard.login_on_phone')}
      </button>
    </>
  );
}
