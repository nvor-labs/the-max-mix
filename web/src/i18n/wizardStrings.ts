// The words of the phone's half of the setup wizard (web/src/wizard/), which strings.ts spreads into the tablet's own.
// The wizard's build (vite.wizard.config.ts) reads this module in place of strings.ts, so the owner's phone downloads
// these strings alone rather than every tab's in both languages. An id the wizard shows must be here: a test
// (wizard/strings.test.ts) walks the wizard's imports and fails on any id it uses that is missing.

import type { Language } from './language';

export const STRINGS = {
  // Words of the kiosk's own that the wizard shows too: its buttons, its chapters' names and the drawings it shares with
  // the kiosk (components/setup/OpenBluetooth.tsx and PickInSpotify.tsx).
  'common.back': { en: 'Back', nb: 'Tilbake' },
  'common.close': { en: 'Close', nb: 'Lukk' },
  'common.continue': { en: 'Continue', nb: 'Fortsett' },
  'pair.settings': { en: 'Settings', nb: 'Innstillinger' },
  'pair.bluetooth': { en: 'Bluetooth', nb: 'Bluetooth' },
  'setup.chapter_wifi': { en: 'Wi-Fi', nb: 'Wi-Fi' },
  'setup.chapter_spotify': { en: 'Spotify', nb: 'Spotify' },
  'setup.chapter_location': { en: 'Location', nb: 'Sted' },
  'setup.this_phone': { en: 'This phone', nb: 'Denne telefonen' },

  // The wizard's own: the same steps as the kiosk shows beside it, in the words of the pages it had there ("the
  // touchscreen", "this phone"), kept as they were. `code` picks what a postcode is called: a ZIP code (zip) in the US,
  // a postcode anywhere else.
  'wizard.title': { en: 'Setting up', nb: 'Setter opp' },
  'wizard.wait': { en: 'One moment…', nb: 'Et øyeblikk …' },
  'wizard.offline': {
    en: 'Waiting for the touchscreen. Check that it is switched on and online.',
    nb: 'Venter på berøringsskjermen. Sjekk at den er slått på og koblet til nettet.'
  },
  'wizard.failed': { en: 'Something went wrong there. Try again?', nb: 'Noe gikk galt der. Vil du prøve igjen?' },
  'wizard.login_email_lead': { en: 'What is your Spotify email?', nb: 'Hva er e-postadressen din hos Spotify?' },
  'wizard.login_email_offered': { en: 'Is this your Spotify email?', nb: 'Er dette e-postadressen din hos Spotify?' },
  'wizard.login_email_note': {
    en: 'The touchscreen signs in with it. Spotify then sends you a code.',
    nb: 'Berøringsskjermen logger inn med den. Deretter sender Spotify deg en kode.'
  },
  'wizard.login_email': { en: 'Email', nb: 'E-post' },
  'wizard.login_email_invalid': { en: 'Check the email address.', nb: 'Sjekk e-postadressen.' },
  'wizard.login_code_lead': { en: 'Enter the code from Spotify', nb: 'Skriv inn koden fra Spotify' },
  'wizard.login_code_note': {
    en: 'If the touchscreen shows anything other than a box for a code, finish it there.',
    nb: 'Viser berøringsskjermen noe annet enn et felt for en kode, fullfører du der.'
  },
  'wizard.login_code': { en: 'Code', nb: 'Kode' },
  'wizard.login_code_invalid': { en: 'The code is six digits.', nb: 'Koden er på seks sifre.' },
  'wizard.login_code_send': { en: 'Send code', nb: 'Send koden' },
  'wizard.login_code_sent': {
    en: "Sent to the touchscreen. If Spotify didn't take it, enter the newest code.",
    nb: 'Sendt til berøringsskjermen. Godtok ikke Spotify den, skriver du inn den nyeste koden.'
  },
  'wizard.login_other_email': { en: 'Use a different email', nb: 'Bruk en annen e-postadresse' },
  'wizard.login_on_phone': { en: 'Sign in on this phone instead', nb: 'Logg inn på denne telefonen i stedet' },
  'wizard.key_title': { en: 'Your Spotify Soloist key', nb: 'Din Spotify Soloist-nøkkel' },
  'wizard.key_lead': { en: 'Paste your key', nb: 'Lim inn nøkkelen din' },
  'wizard.key_note': {
    en: "The touchscreen plays your music with Spotify Soloist, which needs a key of your own. Make one in your {dashboard} (Spotify Premium is required), and paste it here. Don't use anyone else's.",
    nb: 'Berøringsskjermen spiller musikken din med Spotify Soloist, som trenger en nøkkel som er din egen. Lag en i {dashboard} (krever Spotify Premium), og lim den inn her. Ikke bruk andres.'
  },
  'wizard.key_dashboard': { en: 'Spotify for Developers dashboard', nb: 'Spotify for Developers-dashbordet ditt' },
  'wizard.key_invalid': { en: 'Paste the key from your dashboard.', nb: 'Lim inn nøkkelen fra dashbordet ditt.' },
  'wizard.key_label': { en: 'API key', nb: 'API-nøkkel' },
  'wizard.key_clipboard': {
    en: "Couldn't read the clipboard. Paste into the box instead.",
    nb: 'Kunne ikke lese utklippstavlen. Lim inn i feltet i stedet.'
  },
  'wizard.key_hint': {
    en: 'It is kept for this touchscreen only. If you stop using the touchscreen, revoke the key in the dashboard.',
    nb: 'Den lagres bare for denne berøringsskjermen. Slutter du å bruke berøringsskjermen, trekker du tilbake nøkkelen i dashbordet.'
  },
  'wizard.key_paste': { en: 'Paste', nb: 'Lim inn' },
  'wizard.key_save': { en: 'Save key', nb: 'Lagre nøkkelen' },
  'wizard.key_saved': { en: 'Key saved', nb: 'Nøkkelen er lagret' },
  'wizard.key_saved_note': {
    en: 'The touchscreen plays with it from now on. You can close this page.',
    nb: 'Berøringsskjermen spiller med den fra nå av. Du kan lukke denne siden.'
  },
  'wizard.sign_in_lead': {
    en: 'The touchscreen now needs to sign in to Spotify for the first time.',
    nb: 'Berøringsskjermen må nå logge inn på Spotify for første gang.'
  },
  'wizard.pick_named': {
    en: 'In your Spotify app, select {device} as the speaker. Then come back to this page.',
    nb: 'Velg {device} som høyttaler i Spotify-appen. Kom så tilbake til denne siden.'
  },
  'wizard.pick': {
    en: 'Open Spotify on this phone and pick the touchscreen in the device list. Then come back to this page.',
    nb: 'Åpne Spotify på denne telefonen og velg berøringsskjermen i enhetslisten. Kom så tilbake til denne siden.'
  },
  'wizard.touchscreen': { en: 'the touchscreen', nb: 'berøringsskjermen' },
  'wizard.open_spotify': { en: 'Open Spotify', nb: 'Åpne Spotify' },
  'wizard.successful': { en: 'Successful', nb: 'Vellykket' },
  'wizard.signed_in': {
    en: 'The touchscreen is signed in to Spotify.',
    nb: 'Berøringsskjermen er logget inn på Spotify.'
  },
  'wizard.location_lead': { en: 'Where is your touchscreen?', nb: 'Hvor står berøringsskjermen din?' },
  'wizard.location_note': {
    en: 'It shows the weather, local notices and live departures for where it is.',
    nb: 'Den viser været, lokale oppslag og avganger i sanntid for stedet den står.'
  },
  'wizard.locate': { en: 'Use my location', nb: 'Bruk posisjonen min' },
  'wizard.locating': { en: 'Finding where you are…', nb: 'Finner ut hvor du er …' },
  'wizard.type_code': {
    en: 'Type my {code, select, zip {ZIP code} other {postcode}}',
    nb: 'Skriv inn {code, select, zip {ZIP-koden min} other {postnummeret mitt}}'
  },
  'wizard.skip': { en: 'Skip for now', nb: 'Hopp over nå' },
  'wizard.is_this': {
    en: 'Is this your {code, select, zip {ZIP code} other {postcode}}?',
    nb: 'Er dette {code, select, zip {ZIP-koden din} other {postnummeret ditt}}?'
  },
  'wizard.best_guess': { en: 'Our best guess', nb: 'Vårt beste forslag' },
  'wizard.or_nearby': { en: 'Or one of these nearby?', nb: 'Eller ett av disse i nærheten?' },
  'wizard.not_here': { en: 'Not here? Type it in', nb: 'Ikke her? Skriv det inn' },
  'wizard.finding_stops': {
    en: 'Finding stops near {postcode}…',
    nb: 'Finner holdeplasser i nærheten av {postcode} …'
  },
  'wizard.ask_code': {
    en: "What's your {code, select, zip {ZIP code} other {postcode}}?",
    nb: 'Hva er {code, select, zip {ZIP-koden din} other {postnummeret ditt}}?'
  },
  'wizard.code_label': {
    en: '{code, select, zip {ZIP code} other {Postcode}}',
    nb: '{code, select, zip {ZIP-kode} other {Postnummer}}'
  },
  'wizard.use': { en: 'Use', nb: 'Bruk' },
  'wizard.no_position': {
    en: "We couldn't get this phone's location. Type your {code, select, zip {ZIP code} other {postcode}} instead.",
    nb: 'Vi fikk ikke tak i posisjonen til denne telefonen. Skriv inn {code, select, zip {ZIP-koden din} other {postnummeret ditt}} i stedet.'
  },
  'wizard.none_near': {
    en: "We couldn't find a {code, select, zip {ZIP code} other {postcode}} near you. Type it in instead.",
    nb: 'Vi fant ikke {code, select, zip {noen ZIP-kode} other {noe postnummer}} i nærheten av deg. Skriv det inn i stedet.'
  },
  'wizard.unknown': {
    en: "Hmm, we couldn't find that {code, select, zip {ZIP code} other {postcode}}.",
    nb: 'Hm, vi fant ikke {code, select, zip {den ZIP-koden} other {det postnummeret}}.'
  },
  'wizard.not_a_postcode': {
    en: "That doesn't look like a UK or Norwegian postcode, or a US ZIP code.",
    nb: 'Det ser ikke ut som et britisk eller norsk postnummer, eller en amerikansk ZIP-kode.'
  },
  'wizard.stops_lead': {
    en: 'The touchscreen can show live {kind, select, subway {subway} metro {Metro} other {bus and Tube}} times',
    nb: 'Berøringsskjermen kan vise sanntidsavganger for {kind, select, subway {T-banen} metro {Metro} other {buss og T-bane}}'
  },
  'wizard.stops_note': { en: 'Tap the stops you use most.', nb: 'Trykk på holdeplassene du bruker mest.' },
  'wizard.stations': { en: 'Stations', nb: 'Stasjoner' },
  'wizard.bus_stops': { en: 'Bus stops', nb: 'Bussholdeplasser' },
  // Metro's terms: its data credited where its stops are shown.
  'wizard.lametro_credit': { en: 'Data: LA Metro', nb: 'Data: LA Metro' },
  'wizard.all_set': { en: "You're all set!", nb: 'Alt er klart!' },
  'wizard.stop_count': {
    en: '{count, plural, =0 {No stops yet} one {# stop} other {# stops}}',
    nb: '{count, plural, =0 {Ingen holdeplasser ennå} one {# holdeplass} other {# holdeplasser}}'
  },
  'wizard.change_later': {
    en: "You can change these, or add more stops, in the touchscreen's settings whenever you like.",
    nb: 'Du kan endre disse, eller legge til flere holdeplasser, i innstillingene til berøringsskjermen når du vil.'
  },
  'wizard.presence_lead': {
    en: 'Next, the touchscreen pairs with this phone over Bluetooth.',
    nb: 'Nå pares berøringsskjermen med denne telefonen over Bluetooth.'
  },
  'wizard.presence_note': {
    en: 'Open Settings, then Bluetooth, on this phone, and tap OK on the touchscreen. Select your phone there when it appears.',
    nb: 'Åpne Innstillinger og så Bluetooth på denne telefonen, og trykk OK på berøringsskjermen. Velg telefonen din der når den dukker opp.'
  },
  'wizard.done_page': { en: 'Screen added', nb: 'Skjermen er lagt til' },
  'wizard.done_title': { en: 'All set', nb: 'Alt klart' },
  'wizard.done_lead': { en: 'Your screen is ready.', nb: 'Skjermen din er klar.' },
  'wizard.done_note': { en: 'You can close this page.', nb: 'Du kan lukke denne siden.' },
  // The location step alone, after the setup (the touchscreen's Set location).
  'wizard.location_saved': { en: 'Location saved', nb: 'Stedet er lagret' },
  'wizard.location_saved_note': {
    en: 'The touchscreen uses it from now on. You can close this page.',
    nb: 'Berøringsskjermen bruker det fra nå av. Du kan lukke denne siden.'
  },
  'wizard.location_refused': {
    en: "The touchscreen's location can't be changed right now. Try Set location in its settings again later.",
    nb: 'Stedet til berøringsskjermen kan ikke endres akkurat nå. Prøv Angi sted i innstillingene igjen senere.'
  },
  // The setup that Claude runs (wizard/GuidedSetup.tsx), which asks for one thing at a time.
  'wizard.guided_look': { en: 'Look at the touchscreen', nb: 'Se på berøringsskjermen' },
  'wizard.guided_look_note': {
    en: 'Keep this page open. When you need to do something here, it shows up by itself.',
    nb: 'La denne siden være åpen. Når du skal gjøre noe her, dukker det opp av seg selv.'
  },
  'wizard.guided_email_sending': {
    en: 'Sending your email to the touchscreen…',
    nb: 'Sender e-postadressen din til berøringsskjermen …'
  },
  'wizard.guided_email_arrived': { en: 'Got your email', nb: 'E-postadressen er mottatt' },
  'wizard.guided_code_note': {
    en: 'Spotify has emailed it to you. It is six digits.',
    nb: 'Spotify har sendt den til deg på e-post. Den er på seks sifre.'
  },
  'wizard.guided_code_arrived': { en: 'Got the code', nb: 'Koden er mottatt' },
  'wizard.guided_share': { en: 'Share my location', nb: 'Del posisjonen min' }
} as const satisfies Record<string, Readonly<Record<Language, string>>>;
