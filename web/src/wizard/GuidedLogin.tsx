import { useEffect, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { useT } from '../i18n/translate';
import { leaveSpotifyLogin, ownerEmail } from './api';
import type { LoginKind, Saved } from './api';
import { Waiting } from './parts';
import { isWholeCode, LOGIN_WORDS, LoginField } from './SpotifyLogin';

type Problem = Exclude<Saved, 'saved'>;

/**
 * What the touchscreen signs in to Spotify with, typed: the owner's Spotify email, or the code Spotify sent them, which
 * goes as soon as it is whole. `email` and `failed` are what the box starts with and what was wrong with it, for one
 * that couldn't be left by itself. `onLeft` says it has reached the server.
 */
export function GuidedLogin({
  deviceId,
  kind,
  email = '',
  failed = null,
  onLeft
}: Readonly<{ deviceId: string; kind: LoginKind; email?: string; failed?: Problem | null; onLeft: () => void }>) {
  const t = useT();
  const [value, setValue] = useState(email);
  const [problem, setProblem] = useState(failed);
  const [isSending, setIsSending] = useState(false);
  const words = LOGIN_WORDS[kind];
  const send = async (typed: string) => {
    setIsSending(true);
    const result = await leaveSpotifyLogin(deviceId, kind, typed);
    setIsSending(false);
    if (result === 'saved') onLeft();
    else setProblem(result);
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
      <h2 className="lead">{t(words.lead)}</h2>
      <p className="note">{t(kind === 'email' ? words.note : 'wizard.guided_code_note')}</p>
      {problem !== null && (
        <p className="problem" role="alert">
          {t(problem === 'invalid' ? words.invalid : 'wizard.failed')}
        </p>
      )}
      <form className="panel" noValidate onSubmit={submit}>
        <LoginField kind={kind} value={value} isSending={isSending} onChange={change} />
        <button type="submit" className="button" disabled={isSending}>
          {t(words.send)}
        </button>
      </form>
    </>
  );
}

/**
 * The owner said on the touchscreen that the email they are signed in here with is their Spotify one: the phone leaves
 * it by itself. They type it where the login doesn't say it, or it couldn't be left.
 */
export function GuidedKnownEmail({ deviceId, onLeft }: Readonly<{ deviceId: string; onLeft: () => void }>) {
  const t = useT();
  const [typing, setTyping] = useState<{ email: string; failed: Problem | null } | null>(null);
  useEffect(() => {
    let isAsked = true;
    // Read through a call, so each step sees whether something else has been asked for meanwhile.
    const stillAsked = () => isAsked;
    const leave = async () => {
      const email = await ownerEmail(deviceId);
      if (!stillAsked()) return;
      const result = email === null ? null : await leaveSpotifyLogin(deviceId, 'email', email);
      if (!stillAsked()) return;
      if (result === 'saved') onLeft();
      else setTyping({ email: email ?? '', failed: result });
    };
    void leave();
    return () => {
      isAsked = false;
    };
  }, [deviceId, onLeft]);
  return typing === null ? (
    <Waiting>{t('wizard.guided_email_sending')}</Waiting>
  ) : (
    <GuidedLogin deviceId={deviceId} kind="email" {...typing} onLeft={onLeft} />
  );
}
