import { useEffect, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import type { BikePosition, DepartureStop, NearbyStopResult, SetupPostcodeAnswer, SetupSaved } from 'countdown-api';
import type { StringId } from '../i18n/strings';
import { useT } from '../i18n/translate';
import { findPostcode, locationInUs, postcodesNear, saveLocation, skipLocation } from './api';
import type { Found, Problem } from './api';
import { Tick, Waiting } from './parts';
import {
  busRoutes,
  distanceText,
  hasBullets,
  hasLaMetro,
  isPlain,
  isZipCode,
  isZipCodes,
  lineChips,
  offered,
  stationName,
  stopsKind
} from './stops';

/** Long enough for a phone indoors to find itself by Wi-Fi, short enough that waiting never feels stuck. */
export const LOCATE_TIMEOUT_MS = 15_000;
/** A position a minute old will do: the owner is standing by the touchscreen. */
export const LOCATE_MAXIMUM_AGE_MS = 60_000;

/**
 * The step's pages: the start, the postcodes nearest the phone, the box to type one in, the wait while the server finds
 * the stops near it (a few seconds), those stops, the end.
 * `phone` is where the phone found itself, kept once found, typed postcode or not: the touchscreen's bike map is at
 * the phone, and a postcode typed where none was found near it (Norway's, say) needn't be near it at all.
 */
type Page =
  | { name: 'start' }
  | { name: 'postcodes'; best: string; others: string[]; phone: BikePosition }
  | { name: 'type'; typed: string; phone: BikePosition | null; note?: StringId; error?: StringId }
  | { name: 'finding'; postcode: string }
  | { name: 'stops'; stops: SetupPostcodeAnswer; phone: BikePosition | null }
  | { name: 'done'; saved: SetupSaved };

/** What was wrong with a postcode, in the box's words. */
export const PROBLEMS: Record<Problem['problem'], StringId> = {
  not_a_postcode: 'wizard.not_a_postcode',
  unknown: 'wizard.unknown',
  unavailable: 'wizard.failed'
};

/** What a postcode is called, for the words (strings.ts): a ZIP code in the US. */
export const codeOf = (isUs: boolean) => (isUs ? 'zip' : 'postcode');

/** What the box starts with, why it is asked for and what was wrong with the last postcode. */
export type TypePage = Pick<Extract<Page, { name: 'type' }>, 'typed' | 'note' | 'error'>;

/** The box to type a postcode in, with why it is asked for, or what was wrong with the last one. */
export function TypePostcode({
  page,
  isUs,
  isBusy,
  onUse
}: Readonly<{
  page: TypePage;
  isUs: boolean;
  isBusy: boolean;
  onUse: (typed: string) => void;
}>) {
  const t = useT();
  const [typed, setTyped] = useState(page.typed);
  const code = codeOf(isUs);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onUse(typed);
  };
  return (
    <>
      <h2 className="lead">{t('wizard.ask_code', { code })}</h2>
      {page.note && <p className="note">{t(page.note, { code })}</p>}
      {page.error && (
        <p className="problem" role="alert">
          {t(page.error, { code })}
        </p>
      )}
      <form className="panel" onSubmit={submit}>
        <input
          type="text"
          name="postcode"
          className="input is-postcode"
          maxLength={10}
          autoComplete="postal-code"
          autoCapitalize="characters"
          spellCheck={false}
          aria-label={t('wizard.code_label', { code })}
          required
          // The page is this box: whoever is here came to type in it.
          autoFocus
          value={typed}
          onChange={event => setTyped(event.target.value)}
        />
        <button type="submit" className="button" disabled={isBusy}>
          {t('wizard.use')}
        </button>
      </form>
    </>
  );
}

/** A station as the server found it (stops.ts draws it): its name, its lines in their colours, and how far it is. */
function StationCard({ stop }: Readonly<{ stop: NearbyStopResult }>) {
  const chip = hasBullets(stop) ? 'chip is-bullet' : 'chip';
  return (
    <>
      <span className="stop-name">{stationName(stop)}</span>
      <span className="stop-lines">
        {lineChips(stop).map(line => (
          <span key={line.name} className={chip} style={{ background: line.background, color: line.text }}>
            {line.name}
          </span>
        ))}
      </span>
      <span className="stop-distance">{distanceText(stop.distance)}</span>
    </>
  );
}

/** A bus stop as the server found it: its letter and name, its first routes with the rest counted, and how far it is. */
function BusStopCard({ stop }: Readonly<{ stop: NearbyStopResult }>) {
  const plain = isPlain(stop);
  const { routes, more } = busRoutes(stop);
  return (
    <>
      <span className="stop-name">
        {stop.letter && <span className={plain ? 'stop-letter is-plain' : 'stop-letter'}>{stop.letter}</span>}
        {stop.name}
      </span>
      <span className="stop-lines">
        {routes.map(route => (
          <span key={route} className={plain ? 'chip is-plain' : 'chip is-bus'}>
            {route}
          </span>
        ))}
        {more > 0 && <span className="chip is-more">+{more}</span>}
      </span>
      <span className="stop-distance">{distanceText(stop.distance)}</span>
    </>
  );
}

/** The stations and bus stops near the postcode, each a card to tick. */
function Stops({
  stops,
  isBusy,
  onSave
}: Readonly<{ stops: SetupPostcodeAnswer; isBusy: boolean; onSave: (ticked: DepartureStop[]) => void }>) {
  const t = useT();
  // The ticked results, in the order they were ticked: a save sends each one's `value`.
  const [ticked, setTicked] = useState<readonly NearbyStopResult[]>([]);
  const tick = (stop: NearbyStopResult, isTicked: boolean) =>
    setTicked(current => (isTicked ? [...current, stop] : current.filter(other => other.id !== stop.id)));
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onSave(ticked.map(stop => stop.value));
  };
  const card = (stop: NearbyStopResult, content: React.ReactNode) => (
    <label key={stop.id} className="stop">
      <input
        type="checkbox"
        checked={ticked.some(other => other.id === stop.id)}
        onChange={event => tick(stop, event.target.checked)}
      />
      {content}
    </label>
  );
  return (
    <>
      <h2 className="lead">{t('wizard.stops_lead', { kind: stopsKind(stops) })}</h2>
      <p className="note">{t('wizard.stops_note')}</p>
      <form className="stops" onSubmit={submit}>
        {stops.stations.length > 0 && <h3 className="stops-title">{t('wizard.stations')}</h3>}
        {stops.stations.map(stop => card(stop, <StationCard stop={stop} />))}
        {stops.bus_stops.length > 0 && <h3 className="stops-title">{t('wizard.bus_stops')}</h3>}
        {stops.bus_stops.map(stop => card(stop, <BusStopCard stop={stop} />))}
        {hasLaMetro(stops) && <p className="note credit">{t('wizard.lametro_credit')}</p>}
        <button type="submit" className="button" disabled={isBusy}>
          {t('common.continue')}
        </button>
      </form>
    </>
  );
}

/**
 * The location step: where the touchscreen is, for its weather, notices and departures. The phone finds its own
 * position on a tap of "Use my location", never before, and the server lists the postcodes nearest it; or the owner
 * types theirs; then they tick the stops near it, and the server saves it all, which ends the step. If the browser has
 * no location to give, or the owner refuses, or it takes too long, they type the postcode instead.
 *
 * `onSaved` says the step has saved and shows what it set, `onContinue` that the owner has read that, `onSkipped`
 * that they left it for later, and `onMoved` that the server says the setup isn't at this step. `isQuiet` is that
 * the server hasn't answered for a while, which the first page says.
 */
export default function Location({
  deviceId,
  onSaved,
  onContinue,
  onSkipped,
  onMoved,
  isQuiet,
  isAlone = false
}: Readonly<{
  deviceId: string;
  isQuiet: boolean;
  /** The step on its own, after the setup (the touchscreen's Set location): it has no Skip, as there is nothing to skip to. */
  isAlone?: boolean;
  onSaved: () => void;
  onContinue: () => void;
  onSkipped: () => void;
  onMoved: () => void;
}>) {
  const t = useT();
  const [page, setPage] = useState<Page>({ name: 'start' });
  const [isUs, setIsUs] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  // What the server said of where the touchscreen seems to be, for when nothing found since says otherwise.
  const seemsInUsRef = useRef(false);
  // Which tap of Use my location is the one still wanted: typing the postcode, or leaving the step, wants none.
  const locateRef = useRef(0);
  const isLeftRef = useRef(false);
  useEffect(() => {
    isLeftRef.current = false;
    return () => {
      locateRef.current += 1;
      isLeftRef.current = true;
    };
  }, []);
  const code = codeOf(isUs);

  useEffect(() => {
    let isCurrent = true;
    void locationInUs(deviceId).then(answer => {
      if (!isCurrent || !answer) return;
      seemsInUsRef.current = true;
      setIsUs(true);
    });
    return () => {
      isCurrent = false;
    };
  }, [deviceId]);

  /** Runs a call to the server with the buttons off, so nothing is sent twice. */
  const busy = async <T,>(call: () => Promise<T>): Promise<T> => {
    setIsBusy(true);
    try {
      return await call();
    } finally {
      setIsBusy(false);
    }
  };
  const typeIt = (typed: string, problem: Problem, phone: BikePosition | null) => {
    if (problem.us !== undefined) setIsUs(problem.us);
    setPage({ name: 'type', typed, phone, error: PROBLEMS[problem.problem] });
  };
  const saved = (answer: SetupSaved) => {
    setPage({ name: 'done', saved: answer });
    onSaved();
  };
  const take = (typed: string, answer: Found, phone: BikePosition | null) => {
    switch (answer.kind) {
      case 'stops': {
        setIsUs(isZipCode(answer.stops));
        setPage({ name: 'stops', stops: answer.stops, phone });
        break;
      }
      case 'saved': {
        saved(answer.saved);
        break;
      }
      case 'not_at_step': {
        onMoved();
        break;
      }
      case 'problem': {
        typeIt(typed, answer, phone);
        break;
      }
    }
  };
  const findStops = async (typed: string, phone: BikePosition | null) => {
    const postcode = typed.trim();
    const asking = page;
    setPage({ name: 'finding', postcode: postcode.toUpperCase() });
    const answer = await findPostcode(deviceId, postcode, phone);
    if (isLeftRef.current) return;
    // The step is about to go, or else asks again: never a wait for an answer that has come.
    if (answer.kind === 'not_at_step') setPage(asking);
    take(typed, answer, phone);
  };
  const save = async ({ postcode }: SetupPostcodeAnswer, ticked: DepartureStop[], phone: BikePosition | null) => {
    const answer = await busy(() => saveLocation(deviceId, postcode, ticked, phone));
    if (!isLeftRef.current) take(postcode.postcode, answer, phone);
  };
  const skip = async () => {
    const isSkipped = await busy(() => skipLocation(deviceId));
    if (isSkipped && !isLeftRef.current) onSkipped();
  };
  const near = async (coords: GeolocationCoordinates, ask: number) => {
    const phone = { latitude: coords.latitude, longitude: coords.longitude };
    const answer = await postcodesNear(deviceId, { ...phone, accuracy: coords.accuracy });
    if (ask !== locateRef.current) return;
    setIsLocating(false);
    switch (answer.kind) {
      case 'postcodes': {
        const offer = offered(answer.postcodes);
        // With none found, they say nothing of the country: it is where the touchscreen seems to be.
        setIsUs(isZipCodes(answer.postcodes) ?? seemsInUsRef.current);
        // With no postcode near it (outside the UK, say), or the lookup down, the owner types theirs.
        setPage(
          offer ? { name: 'postcodes', ...offer, phone } : { name: 'type', typed: '', phone, note: 'wizard.none_near' }
        );
        break;
      }
      case 'no_position': {
        setPage({ name: 'type', typed: '', phone: null, note: 'wizard.no_position' });
        break;
      }
      case 'not_at_step': {
        onMoved();
        break;
      }
      case 'problem': {
        setPage({ name: 'type', typed: '', phone, error: 'wizard.failed' });
        break;
      }
    }
  };
  const locate = () => {
    locateRef.current += 1;
    const ask = locateRef.current;
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      position => {
        if (ask === locateRef.current) void near(position.coords, ask);
      },
      () => {
        if (ask !== locateRef.current) return;
        setIsLocating(false);
        setPage({ name: 'type', typed: '', phone: null, note: 'wizard.no_position' });
      },
      { enableHighAccuracy: true, timeout: LOCATE_TIMEOUT_MS, maximumAge: LOCATE_MAXIMUM_AGE_MS }
    );
  };

  const skipButton = !isAlone && (
    <button type="button" className="button is-quiet" disabled={isBusy} onClick={() => void skip()}>
      {t('wizard.skip')}
    </button>
  );
  const typeButton = (label: StringId, phone: BikePosition | null) => (
    <button
      type="button"
      className="button is-quiet"
      onClick={() => {
        // The owner types it instead: where the phone is, found later, is not wanted.
        locateRef.current += 1;
        setIsLocating(false);
        setPage({ name: 'type', typed: '', phone });
      }}
    >
      {t(label, { code })}
    </button>
  );

  switch (page.name) {
    case 'start': {
      return (
        <>
          <h2 className="lead">{t('wizard.location_lead')}</h2>
          <p className="note">{t('wizard.location_note')}</p>
          {/* Only where the browser can say where the phone is. */}
          {'geolocation' in navigator && (
            <button type="button" className="button" disabled={isLocating} onClick={locate}>
              {t('wizard.locate')}
            </button>
          )}
          {isLocating && (
            <p className="note" role="status">
              {t('wizard.locating')}
            </p>
          )}
          <div className="actions">
            {typeButton('wizard.type_code', null)}
            {skipButton}
          </div>
          {isQuiet && (
            <p className="note" role="status">
              {t('wizard.offline')}
            </p>
          )}
        </>
      );
    }
    case 'postcodes': {
      return (
        <>
          <h2 className="lead">{t('wizard.is_this', { code })}</h2>
          <div className="postcodes">
            <button
              type="button"
              className="postcode is-best"
              disabled={isBusy}
              onClick={() => void findStops(page.best, page.phone)}
            >
              <span className="postcode-tag">{t('wizard.best_guess')}</span> {page.best}
            </button>
            {page.others.length > 0 && (
              <>
                <p className="note">{t('wizard.or_nearby')}</p>
                <div className="postcode-grid">
                  {page.others.map(other => (
                    <button
                      key={other}
                      type="button"
                      className="postcode"
                      disabled={isBusy}
                      onClick={() => void findStops(other, page.phone)}
                    >
                      {other}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="actions">
            {typeButton('wizard.not_here', page.phone)}
            {skipButton}
          </div>
        </>
      );
    }
    case 'type': {
      return (
        <>
          {/* A new box for each reason to type, so what was typed before a problem is what it starts with. */}
          <TypePostcode
            key={`${page.typed}:${page.error ?? ''}`}
            page={page}
            isUs={isUs}
            isBusy={isBusy}
            onUse={typed => void findStops(typed, page.phone)}
          />
          <div className="actions">
            <button type="button" className="button is-quiet" onClick={() => setPage({ name: 'start' })}>
              {t('common.back')}
            </button>
            {skipButton}
          </div>
        </>
      );
    }
    case 'finding': {
      return <Waiting>{t('wizard.finding_stops', { postcode: page.postcode })}</Waiting>;
    }
    case 'stops': {
      return <Stops stops={page.stops} isBusy={isBusy} onSave={ticked => void save(page.stops, ticked, page.phone)} />;
    }
    case 'done': {
      return (
        <>
          <Tick />
          <h2 className="lead">{t('wizard.all_set')}</h2>
          <ul className="summary">
            <li>{page.saved.postcode}</li>
            {page.saved.place && <li>{page.saved.place}</li>}
            <li>{t('wizard.stop_count', { count: page.saved.stop_count })}</li>
          </ul>
          <p className="note">{t('wizard.change_later')}</p>
          <button type="button" className="button" onClick={onContinue}>
            {t('common.continue')}
          </button>
        </>
      );
    }
  }
}
