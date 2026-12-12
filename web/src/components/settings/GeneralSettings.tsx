import { useEffect, useState } from 'react';
import type { TouchscreenConfig } from 'countdown-api';
import { MapPin } from 'lucide-react';
import { useClock } from '../../hooks/useClock';
import type { DeviceConfig } from '../../hooks/useDeviceConfig';
import { formatClockTime } from '../../utils/clockFormat';
import { useT } from '../../i18n/translate';
import type { StringId } from '../../i18n/strings';
import CountryFlag from './CountryFlag';
import LocationDialog from './LocationDialog';
import { noticeBoardPlace, postcodeLabel } from './noticeBoard';
import SettingsSection from './SettingsSection';

const CLOCK_FORMATS: readonly { id: TouchscreenConfig['clock_format']; label: StringId }[] = [
  { id: '24h', label: 'general.24h' },
  { id: '12h', label: 'general.12h' }
];

// Each language by its own name, whichever the tablet is in, so someone who can't read the other one finds theirs, with
// the flag of the country it is spoken in.
const LANGUAGES: readonly { id: TouchscreenConfig['language']; name: string; lang: string; country: 'GB' | 'NO' }[] = [
  { id: 'en', name: 'English', lang: 'en', country: 'GB' },
  { id: 'nb', name: 'Norsk', lang: 'nb', country: 'NO' }
];

/** How often the config is asked for again while Set location is open, so the phone's save shows soon after. */
export const LOCATION_POLL_MS = 2000;

/** What a location save changes, to tell when one has landed: the postcode, the weather's town, the stops, the bikes. */
function locationOf(config: TouchscreenConfig): string {
  return JSON.stringify([config.notice_board, config.weather, config.arrivals, config.bikes]);
}

/**
 * What applies across the whole tablet: its language, the time format of the header clock and the Countdown's times,
 * and where it is. They are kept on countdown-server, so the page shows once someone owns the kiosk; the language and
 * the time format save as soon as they change.
 *
 * Where it is (its postcode, and the town its weather is for) is only shown: Set location moves it, from the owner's
 * phone (LocationDialog), which saves the postcode, the town, the stops and the bike map's position together, so they
 * never disagree. While that is open the config is asked for again every couple of seconds (`onReload`), and once the
 * location in it has changed, the dialog closes.
 */
export default function GeneralSettings({
  config,
  onSave,
  onReload
}: Readonly<{ config: TouchscreenConfig; onSave: DeviceConfig['save']; onReload: () => void }>) {
  const t = useT();
  // The location as Set location opened on, or null while it is closed.
  const [settingFrom, setSettingFrom] = useState<string | null>(null);
  const location = locationOf(config);
  if (settingFrom !== null && location !== settingFrom) setSettingFrom(null);
  const isSetting = settingFrom !== null;
  useEffect(() => {
    if (!isSetting) return;
    const poll = setInterval(onReload, LOCATION_POLL_MS);
    return () => clearInterval(poll);
  }, [isSetting, onReload]);
  const notices = noticeBoardPlace(config.notice_board);
  // A ZIP code in the US, a postcode elsewhere.
  const postcode = postcodeLabel(config);
  const now = useClock();

  return (
    <div className="settings-stack">
      <SettingsSection id="language-label" title={t('general.language')}>
        <div className="settings-choices" role="group" aria-labelledby="language-label">
          {LANGUAGES.map(choice => (
            <button
              type="button"
              key={choice.id}
              lang={choice.lang}
              aria-pressed={config.language === choice.id}
              onClick={() => onSave('language', choice.id)}
              className="settings-choice"
            >
              <span aria-hidden="true">
                <CountryFlag country={choice.country} className="settings-choice-flag" />
              </span>
              <span className="settings-choice-name">{choice.name}</span>
            </button>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection id="clock-format-label" title={t('general.time_format')}>
        <div className="settings-choices" role="group" aria-labelledby="clock-format-label">
          {CLOCK_FORMATS.map(choice => (
            <button
              type="button"
              key={choice.id}
              aria-pressed={config.clock_format === choice.id}
              onClick={() => onSave('clock_format', choice.id)}
              className="settings-choice is-stacked"
            >
              <span className="settings-choice-clock" aria-hidden="true">
                {formatClockTime(now, choice.id)}
              </span>
              <span className="settings-choice-note">{t(choice.label)}</span>
            </button>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection id="location-label" title={t('general.location')}>
        <div className="settings-location">
          <dl className="settings-location-values">
            <div>
              <dt>{t(postcode)}</dt>
              <dd>
                {notices ? (
                  <>
                    <CountryFlag country={notices.country} />
                    {notices.postcode}
                  </>
                ) : (
                  <span className="text-muted">{t('general.not_set')}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('general.location')}</dt>
              <dd className="truncate">
                {config.weather.key ? (
                  config.weather.location
                ) : (
                  <span className="text-muted">{t('general.not_set')}</span>
                )}
              </dd>
            </div>
          </dl>
          <button
            type="button"
            onClick={() => setSettingFrom(location)}
            className="button settings-location-set shrink-0"
          >
            <MapPin className="w-6 h-6 shrink-0" aria-hidden="true" />
            {t('general.set_location')}
          </button>
        </div>
      </SettingsSection>

      {isSetting && <LocationDialog onClose={() => setSettingFrom(null)} />}
    </div>
  );
}
