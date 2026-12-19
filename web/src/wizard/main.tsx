// The phone's half of a touchscreen's setup, which countdown-server serves on its settings site at
// /wizard/<release>/?device=<id>: a small app of its own (web/wizard/index.html, vite.wizard.config.ts), not part of
// the kiosk's. It is the pages countdown-server had for the phone, moved here as they were, so that each release of
// the kiosk brings the phone's half that goes with it. With `&step=soloist_key` it is the key step alone, where the
// settings site's page for a set-up touchscreen's new Soloist key (soloistKeyPage) sends the owner's phone. It speaks
// the language `&lang=` names, else the first of the phone's that it knows, else English.
import React from 'react';
import ReactDOM from 'react-dom/client';
import { DEFAULT_LANGUAGE, LanguageContext } from '../i18n/language';
import type { Language } from '../i18n/language';
import { goTo } from './browser';
import Wizard from './Wizard';
import './wizard.css';

/** The language a tag such as `nb-NO` is in, where the wizard speaks it: any Norwegian as Bokmål. */
function languageOf(tag: string): Language | null {
  const [primary] = tag.toLowerCase().split('-', 1);
  if (primary === 'en') return 'en';
  if (primary === 'nb' || primary === 'no' || primary === 'nn') return 'nb';
  return null;
}

const query = new URLSearchParams(location.search);
const deviceId = query.get('device');
const root = document.querySelector('#root');
if (deviceId && root) {
  const language =
    [query.get('lang') ?? '', ...navigator.languages].map(tag => languageOf(tag)).find(known => known !== null) ??
    DEFAULT_LANGUAGE;
  document.documentElement.lang = language;
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <LanguageContext value={language}>
        <Wizard deviceId={deviceId} step={query.get('step')} />
      </LanguageContext>
    </React.StrictMode>
  );
} else {
  // No touchscreen named: the settings site knows which screens are theirs.
  goTo('/device');
}
