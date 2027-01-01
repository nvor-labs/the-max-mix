import type { HTMLAttributes } from 'react';
import { AudioLines } from 'lucide-react';
import { BRAND_NAME } from '../../brand';
import { useT } from '../../i18n/translate';
import { loadThemeColour } from '../../utils/themeColour';

/** A new kiosk's first page: its name, what setup involves, and Start. `brand` goes on the logo, for its hidden hold. */
export default function Welcome({
  brand,
  onStart
}: Readonly<{ brand: HTMLAttributes<HTMLDivElement>; onStart: () => void }>) {
  const t = useT();
  return (
    <div className="tablet-container" data-colour={loadThemeColour()}>
      <main className="app-modal-panel setup-welcome select-none" aria-label={t('setup.welcome')}>
        <div className="setup-welcome-logo" aria-hidden="true" {...brand}>
          <span className="setup-wizard-mark setup-welcome-mark">
            <AudioLines className="lucide" />
          </span>
          <span className="setup-wizard-name setup-welcome-name">{BRAND_NAME}.</span>
        </div>
        <h1 className="setup-welcome-title">{t('setup.welcome')}</h1>
        <p className="setup-welcome-text">{t('setup.welcome_text')}</p>
        <button type="button" className="button search-dialog-confirm setup-wizard-button" onClick={onStart}>
          {t('setup.start')}
        </button>
      </main>
    </div>
  );
}
