// The language the tablet speaks: its config's (countdown-api's TouchscreenConfig.language), English until the kiosk has
// a config, and the locale its dates are written in, which follows the country too (en-US in the US).

import { createContext, use } from 'react';
import type { TouchscreenConfig } from 'countdown-api';

/** English (en) or Norwegian Bokmål (nb). */
export type Language = TouchscreenConfig['language'];

/** The language until countdown-server says otherwise, and for a config from before it had one. */
export const DEFAULT_LANGUAGE: Language = 'en';

/** Each language's locale, for Intl: British English, as the tablet has always written dates, or Norwegian Bokmål. */
const LOCALES: Readonly<Record<Language, string>> = { en: 'en-GB', nb: 'nb-NO' };

/** English's locale in the US, where dates are written its way ("Thu, Nov 26"). */
const US_ENGLISH = 'en-US';

// The country the tablet is in: its config's notice_board.country, set by the app's shell (TabletView) as it reads the
// config. Null until then, and for a tablet with no postcode.
let country: string | null = null;

/** Says which country the tablet is in (its notice board's), which picks English's locale. */
export function setCountry(code: string | null): void {
  country = code;
}

/** Whether the tablet is in the US, which writes its temperatures in °F. */
export function inUs(code: string | null = country): boolean {
  return code === 'US';
}

/** The locale `language` is written in, for Intl: American English in the US, else the language's own (LOCALES). */
export function localeOf(language: Language, code: string | null = country): string {
  return language === 'en' && inUs(code) ? US_ENGLISH : LOCALES[language];
}

/** The language the page was last drawn in (its `lang`), for what shows when the shell that knows the config has failed. */
export function pageLanguage(): Language {
  return document.documentElement.lang.startsWith('nb') ? 'nb' : DEFAULT_LANGUAGE;
}

export const LanguageContext = createContext<Language>(DEFAULT_LANGUAGE);

/** The tablet's language, from the nearest LanguageContext. */
export function useLanguage(): Language {
  return use(LanguageContext);
}
