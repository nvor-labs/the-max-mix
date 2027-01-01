import { useEffect, useRef, useState } from 'react';
import type { BikePosition, SetupSaved } from 'countdown-api';
import { MapPin } from 'lucide-react';
import { useT } from '../i18n/translate';
import { findPostcode, locationInUs, saveLocation, savePosition } from './api';
import { codeOf, LOCATE_MAXIMUM_AGE_MS, LOCATE_TIMEOUT_MS, PROBLEMS, TypePostcode } from './Location';
import type { TypePage } from './Location';
import { Waiting } from './parts';

/** How long finding the phone may take before its owner is offered to type their postcode instead. */
export const SLOW_MS = 5000;

/**
 * Where the touchscreen is, for a setup that Claude runs: one button, which shares where this phone is on a tap, never
 * before. They type their postcode when the browser won't say where it is, takes long, or no postcode is near. It can't
 * be left for later, and the stops near it are for the touchscreen to ask about. `onLeft` says what was saved.
 */
export default function GuidedLocation({
  deviceId,
  onLeft
}: Readonly<{ deviceId: string; onLeft: (saved: SetupSaved) => void }>) {
  /**
   * The button to share where the phone is, the box to type a postcode in instead, and the wait while that is saved.
   * `phone` is where the phone found itself, kept with a postcode typed because none was found near it: the
   * touchscreen's weather and bikes are at the phone.
   */
  type Page = { name: 'share' } | ({ name: 'type'; phone: BikePosition | null } & TypePage) | { name: 'saving' };

  const t = useT();
  const canShare = 'geolocation' in navigator;
  const [page, setPage] = useState<Page>(canShare ? { name: 'share' } : { name: 'type', typed: '', phone: null });
  const [isUs, setIsUs] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [isSlow, setIsSlow] = useState(false);
  // Which tap of the button is the one still wanted: typing the postcode instead wants none.
  const shareRef = useRef(0);

  useEffect(() => {
    let isCurrent = true;
    void locationInUs(deviceId).then(answer => {
      if (isCurrent && answer) setIsUs(true);
    });
    return () => {
      isCurrent = false;
    };
  }, [deviceId]);
  useEffect(() => {
    if (!isSharing) return;
    const timer = setTimeout(() => setIsSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setIsSlow(false);
    };
  }, [isSharing]);

  const type = (why: Partial<TypePage> = {}, phone: BikePosition | null = null) => {
    shareRef.current += 1;
    setIsSharing(false);
    setPage({ name: 'type', typed: '', phone, ...why });
  };
  const save = async ({ latitude, longitude, accuracy }: GeolocationCoordinates, tap: number) => {
    const answer = await savePosition(deviceId, { latitude, longitude, accuracy });
    if (tap !== shareRef.current) return;
    const phone = { latitude, longitude };
    switch (answer.kind) {
      case 'saved': {
        onLeft(answer.saved);
        break;
      }
      case 'no_postcode': {
        type({ note: 'wizard.none_near' }, phone);
        break;
      }
      case 'no_position': {
        type({ note: 'wizard.no_position' });
        break;
      }
      default: {
        type({ error: 'wizard.failed' }, phone);
      }
    }
  };
  const share = () => {
    shareRef.current += 1;
    const tap = shareRef.current;
    setIsSharing(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (tap === shareRef.current) void save(coords, tap);
      },
      () => {
        if (tap === shareRef.current) type({ note: 'wizard.no_position' });
      },
      { enableHighAccuracy: true, timeout: LOCATE_TIMEOUT_MS, maximumAge: LOCATE_MAXIMUM_AGE_MS }
    );
  };
  const take = async (typed: string, phone: BikePosition | null) => {
    setPage({ name: 'saving' });
    let answer = await findPostcode(deviceId, typed.trim(), phone);
    // With stops near it nothing is saved yet: it is saved with none, as the touchscreen asks which they use.
    if (answer.kind === 'stops') answer = await saveLocation(deviceId, answer.stops.postcode, [], phone);
    switch (answer.kind) {
      case 'saved': {
        onLeft(answer.saved);
        break;
      }
      case 'problem': {
        if (answer.us !== undefined) setIsUs(answer.us);
        type({ typed, error: PROBLEMS[answer.problem] }, phone);
        break;
      }
      default: {
        type({ typed, error: 'wizard.failed' }, phone);
      }
    }
  };

  switch (page.name) {
    case 'share': {
      return (
        <>
          <h2 className="lead">{t('wizard.location_lead')}</h2>
          <p className="note">{t('wizard.location_note')}</p>
          <button type="button" className="button is-share" disabled={isSharing} onClick={share}>
            <MapPin aria-hidden="true" />
            {t('wizard.guided_share')}
          </button>
          {isSharing && (
            <p className="note" role="status">
              {t('wizard.locating')}
            </p>
          )}
          {isSlow && (
            <button type="button" className="button is-quiet" onClick={() => type()}>
              {t('wizard.type_code', { code: codeOf(isUs) })}
            </button>
          )}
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
            isBusy={false}
            onUse={typed => void take(typed, page.phone)}
          />
          {canShare && (
            <button type="button" className="button is-quiet" onClick={() => setPage({ name: 'share' })}>
              {t('common.back')}
            </button>
          )}
        </>
      );
    }
    case 'saving': {
      return <Waiting />;
    }
  }
}
