import { useCallback, useEffect, useReducer } from 'react';
import type { SetupPhoneRequest, SetupSaved, SetupStatus } from 'countdown-api';
import { Tablet } from 'lucide-react';
import type { StringId } from '../i18n/strings';
import { useT } from '../i18n/translate';
import Done from './Done';
import GuidedLocation from './GuidedLocation';
import { GuidedKnownEmail, GuidedLogin } from './GuidedLogin';
import { follow, START } from './guidedView';
import type { Arrived as ArrivedView } from './guidedView';
import { Tick, Waiting } from './parts';
import { useSetupPolling } from './useSetupPolling';

/** How long the phone says that something arrived, before it says to look at the touchscreen. */
export const ARRIVED_MS = 5000;

type Kind = SetupPhoneRequest['kind'];

const HEADINGS: Record<Kind, StringId> = {
  spotify_email: 'setup.chapter_spotify',
  spotify_email_known: 'setup.chapter_spotify',
  spotify_code: 'setup.chapter_spotify',
  location: 'setup.chapter_location'
};

const ARRIVED: Record<Kind, StringId> = {
  spotify_email: 'wizard.guided_email_arrived',
  spotify_email_known: 'wizard.guided_email_arrived',
  spotify_code: 'wizard.guided_code_arrived',
  location: 'wizard.location_saved'
};

/** What the phone is asked for. */
function Request({
  deviceId,
  kind,
  onLeft
}: Readonly<{ deviceId: string; kind: Kind; onLeft: (saved?: SetupSaved) => void }>) {
  switch (kind) {
    case 'spotify_email': {
      return <GuidedLogin deviceId={deviceId} kind="email" onLeft={onLeft} />;
    }
    case 'spotify_email_known': {
      return <GuidedKnownEmail deviceId={deviceId} onLeft={onLeft} />;
    }
    case 'spotify_code': {
      return <GuidedLogin deviceId={deviceId} kind="code" onLeft={onLeft} />;
    }
    case 'location': {
      return <GuidedLocation deviceId={deviceId} onLeft={onLeft} />;
    }
  }
}

/** What was asked for is there: for a location, the postcode and the town too, as the phone found them. */
function Arrived({ arrived }: Readonly<{ arrived: ArrivedView }>) {
  const t = useT();
  return (
    <>
      <Tick />
      <h2 className="lead" role="status">
        {t(ARRIVED[arrived.kind])}
      </h2>
      {arrived.saved && (
        <ul className="summary">
          <li>{arrived.saved.postcode}</li>
          {arrived.saved.place && <li>{arrived.saved.place}</li>}
        </ul>
      )}
    </>
  );
}

/** Nothing is asked for here: the setup goes on, on the touchscreen. */
function LookAtTouchscreen() {
  const t = useT();
  return (
    <>
      <div className="mark is-touchscreen" aria-hidden="true">
        <Tablet strokeWidth={1.75} />
      </div>
      <h2 className="lead" role="status">
        {t('wizard.guided_look')}
      </h2>
      <p className="note">{t('wizard.guided_look_note')}</p>
    </>
  );
}

/**
 * The phone's half of a setup that Claude runs on the touchscreen: the one thing it is asked for (guidedView.ts), which
 * takes the place of whatever was there, and otherwise to look at the touchscreen. `onGuided` says when the setup isn't
 * one that Claude runs any more.
 */
export default function GuidedSetup({
  deviceId,
  onGuided
}: Readonly<{ deviceId: string; onGuided: (isGuided: boolean) => void }>) {
  const t = useT();
  const [{ isDone, request, arrived }, dispatch] = useReducer(follow, START);
  const onStatus = useCallback(
    (status: SetupStatus) => {
      if (status.guided) dispatch({ type: 'status', status });
      else onGuided(false);
    },
    [onGuided]
  );
  // `done` is the end: nothing follows it.
  const { isQuiet, refresh } = useSetupPolling(deviceId, !isDone, onStatus);
  const id = request?.id;
  const leave = useCallback(
    (saved?: SetupSaved) => {
      if (id === undefined) return;
      dispatch({ type: 'left', id, saved: saved ?? null });
      refresh();
    },
    [id, refresh]
  );

  useEffect(() => {
    if (arrived === null) return;
    const timer = setTimeout(() => dispatch({ type: 'said' }), ARRIVED_MS);
    return () => clearTimeout(timer);
  }, [arrived]);

  const title = t(isDone ? 'wizard.done_page' : 'wizard.title');
  useEffect(() => {
    document.title = title;
  }, [title]);

  let heading: StringId = 'wizard.title';
  let content;
  if (isDone) {
    heading = 'wizard.done_title';
    content = <Done />;
  } else if (request) {
    heading = HEADINGS[request.kind];
    // A page of its own for each request, so nothing of the last one stays in it.
    content = <Request key={request.id} deviceId={deviceId} kind={request.kind} onLeft={leave} />;
  } else if (arrived) {
    content = <Arrived arrived={arrived} />;
  } else {
    content = request === undefined ? <Waiting /> : <LookAtTouchscreen />;
  }
  return (
    <main className="page">
      <h1 className="page-title">{t(heading)}</h1>
      <div className="step">
        {content}
        {isQuiet && !request && (
          <p className="note" role="status">
            {t('wizard.offline')}
          </p>
        )}
      </div>
    </main>
  );
}
