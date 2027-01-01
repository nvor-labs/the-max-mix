// What the first-time setup's wizards (SetupWizard.tsx, GuidedWizard.tsx) and the one for each later sign-in and phone
// pairing (PersonWizard.tsx) share: the chapters down the left and the page on the right, and the pages both have.
import { useEffect, useState } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { AudioLines, Bluetooth, Check, KeyRound, LoaderCircle, MapPin, UserRound, Wifi } from 'lucide-react';
import { BRAND_NAME } from '../../brand';
import { usePhonePairing } from '../../hooks/usePhonePairing';
import { useT } from '../../i18n/translate';
import type { PersonOnKiosk } from '../../spotify/auth';
import PersonFace from '../PersonFace';
import PhonePairingView from '../PhonePairingView';
import SpotifyIcon from '../SpotifyIcon';
import OpenBluetooth from './OpenBluetooth';

export type Chapter = 'wifi' | 'account' | 'spotify' | 'soloist' | 'location' | 'presence';

const CHAPTER_ICONS: Record<Chapter, ReactNode> = {
  wifi: <Wifi className="w-6 h-6 shrink-0" aria-hidden="true" />,
  account: <UserRound className="w-6 h-6 shrink-0" aria-hidden="true" />,
  spotify: <SpotifyIcon className="w-6 h-6 shrink-0" />,
  soloist: <KeyRound className="w-6 h-6 shrink-0" aria-hidden="true" />,
  location: <MapPin className="w-6 h-6 shrink-0" aria-hidden="true" />,
  presence: <Bluetooth className="w-6 h-6 shrink-0" aria-hidden="true" />
};

/** The kiosk's logo and name, with whatever goes on it (the first-time setup's hidden hold). */
export function Brand(props: Readonly<HTMLAttributes<HTMLDivElement>>) {
  return (
    <div className="setup-wizard-brand" {...props}>
      <span className="setup-wizard-mark" aria-hidden="true">
        <AudioLines className="lucide" />
      </span>
      <span className="setup-wizard-name">{BRAND_NAME}.</span>
    </div>
  );
}

/**
 * Settings' two columns over the whole screen: the kiosk's name and the `chapters` down the left, each ticked once it is
 * `done` and the `current` one lit, then anything `below` them; and the current chapter's page on the right. `brand`
 * goes on the kiosk's name, for the first-time setup's hidden hold.
 */
export function ChapterLayout({
  label,
  chapters,
  current,
  done,
  below,
  brand,
  children
}: Readonly<{
  label: string;
  chapters: readonly Chapter[];
  current: Chapter;
  done: Partial<Record<Chapter, boolean>>;
  below?: ReactNode;
  brand?: HTMLAttributes<HTMLDivElement>;
  children: ReactNode;
}>) {
  const t = useT();
  return (
    <>
      <nav className="settings-nav" aria-label={label}>
        <Brand {...brand} />
        <ol className="settings-nav-list">
          {chapters.map(chapter => {
            const isDone = done[chapter] === true;
            return (
              <li
                key={chapter}
                aria-current={chapter === current ? 'step' : undefined}
                className={`settings-nav-item setup-wizard-chapter${isDone ? ' is-done' : ''}`}
              >
                {isDone ? <Check className="w-6 h-6 shrink-0" aria-hidden="true" /> : CHAPTER_ICONS[chapter]}
                <span className="truncate">{t(`setup.chapter_${chapter}`)}</span>
              </li>
            );
          })}
        </ol>
        {below}
      </nav>
      <section className="settings-content" aria-label={t(`setup.chapter_${current}`)}>
        <div className="settings-content-body setup-wizard-body" key={current}>
          {children}
        </div>
      </section>
    </>
  );
}

/** A wait, and what for when there is something to say of it. */
export function Waiting({ lead }: Readonly<{ lead?: string }>) {
  return (
    <div className="setup-wizard-center">
      {lead !== undefined && <p className="setup-wizard-lead">{lead}</p>}
      <LoaderCircle className="w-10 h-10 animate-spin text-accent" aria-hidden="true" />
    </div>
  );
}

/**
 * The end: the person's face when there is one, that it is complete (`title`, or that the setup is), that the app
 * restarts (unless `restarts` is false), and Done.
 */
export function Complete({
  person,
  title,
  restarts = true,
  onDone
}: Readonly<{
  person: PersonOnKiosk | undefined;
  title?: string | undefined;
  restarts?: boolean;
  onDone: () => void;
}>) {
  const t = useT();
  return (
    <div className="setup-wizard-center">
      {person && (
        <div className="pair-phone-face">
          <PersonFace name={person.name} imageUrl={person.imageUrl} className="pair-phone-face-picture" />
          <Check className="pair-phone-face-tick" aria-hidden="true" />
        </div>
      )}
      <p className="setup-wizard-complete">{title ?? t('setup.complete')}</p>
      {restarts && <p className="setup-wizard-lead">{t('setup.restart')}</p>}
      <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={onDone}>
        {t('common.done')}
      </button>
    </div>
  );
}

/**
 * The Presence chapter: what to do on the phone, with a drawing of it, then (once OK'd) the phones the Pi hears, then
 * Complete (with `title` and `restarts`) and Done.
 */
export function Presence({
  person,
  isPaired,
  title,
  restarts = true,
  onPaired,
  onDone
}: Readonly<{
  person: PersonOnKiosk;
  isPaired: boolean;
  title?: string | undefined;
  restarts?: boolean;
  onPaired: () => void;
  onDone: () => void;
}>) {
  const t = useT();
  const [isLooking, setIsLooking] = useState(false);
  const { pairing, error, pick, retry } = usePhonePairing(person.spotifyId, isLooking && !isPaired);
  const justPaired = pairing.state === 'paired';
  useEffect(() => {
    if (justPaired) onPaired();
  }, [justPaired, onPaired]);
  if (isPaired) return <Complete person={person} title={title} restarts={restarts} onDone={onDone} />;
  if (!isLooking) {
    return (
      <div className="setup-wizard-center">
        <p className="setup-wizard-lead">
          {t('setup.presence')}
          <span className="setup-wizard-aside">{t('setup.presence_open')}</span>
        </p>
        <OpenBluetooth />
        <button
          type="button"
          className="button search-dialog-confirm setup-wizard-button"
          onClick={() => setIsLooking(true)}
        >
          {t('common.ok')}
        </button>
      </div>
    );
  }
  if (error) {
    return (
      <div className="setup-wizard-center">
        <p role="alert" className="settings-error status-danger">
          {error}
        </p>
        <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={retry}>
          {t('common.try_again')}
        </button>
      </div>
    );
  }
  return (
    <div className="setup-wizard-presence">
      <PhonePairingView pairing={pairing} onPick={pick}>
        <p className="setup-wizard-lead">{t('setup.presence_pick')}</p>
      </PhonePairingView>
    </div>
  );
}
