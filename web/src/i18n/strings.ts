// The tablet's own words, by id, in each language it speaks: ICU MessageFormat strings, read with t() (translate.ts).
// The notice board's words are countdown-api's (dashboard/messages.ts), shared with the e-paper screens; these are the
// tablet's alone. A language's name is always written in that language, so it is not here.

import type { Language } from './language';

export const STRINGS = {
  // The Settings tab's pages, by their id (components/settings/sections.ts).
  'settings.title': { en: 'Settings', nb: 'Innstillinger' },
  'settings.general': { en: 'General', nb: 'Generelt' },
  'settings.countdown': { en: 'Countdown', nb: 'Countdown' },
  'settings.notices': { en: 'Notices', nb: 'Oppslag' },
  'settings.screen': { en: 'Screen', nb: 'Skjerm' },
  'settings.appearance': { en: 'Appearance', nb: 'Utseende' },
  'settings.wifi': { en: 'Wi-Fi', nb: 'Wi-Fi' },
  'settings.spotify': { en: 'Spotify', nb: 'Spotify' },
  'settings.lyrics': { en: 'Synced lyrics', nb: 'Synkroniserte sangtekster' },
  'settings.about': { en: 'About', nb: 'Om' },
  'settings.saved': { en: 'Saved', nb: 'Lagret' },
  'settings.not_saved': { en: 'Not saved', nb: 'Ikke lagret' },

  // Words every page uses.
  'common.change': { en: 'Change', nb: 'Endre' },
  'common.cancel': { en: 'Cancel', nb: 'Avbryt' },
  'common.back': { en: 'Back', nb: 'Tilbake' },
  'common.save': { en: 'Save', nb: 'Lagre' },
  'common.on': { en: 'On', nb: 'På' },
  'common.off': { en: 'Off', nb: 'Av' },
  'common.results': { en: 'Results', nb: 'Resultater' },
  'common.added': { en: 'Added', nb: 'Lagt til' },
  'common.nothing_found': { en: 'Nothing found.', nb: 'Fant ingenting.' },

  // The Messages tab: voice and video clips between the friends' tablets.
  'messages.new': { en: 'New message', nb: 'Ny melding' },
  'messages.loading': { en: 'Loading messages…', nb: 'Henter meldinger …' },
  'messages.empty': {
    en: 'No messages yet. Voice and video messages sent to this tablet show here for 7 days.',
    nb: 'Ingen meldinger ennå. Tale- og videomeldinger sendt til dette nettbrettet vises her i 7 dager.'
  },
  'messages.voice_from': { en: 'Voice message from {name}', nb: 'Talemelding fra {name}' },
  'messages.video_from': { en: 'Video message from {name}', nb: 'Videomelding fra {name}' },
  'messages.unheard': { en: 'New', nb: 'Ny' },
  'messages.age_now': { en: 'Just now', nb: 'Akkurat nå' },
  'messages.age_minutes': { en: '{minutes} min ago', nb: '{minutes} min siden' },
  'messages.age_hours': {
    en: '{hours, plural, one {# hour ago} other {# hours ago}}',
    nb: '{hours, plural, one {# time siden} other {# timer siden}}'
  },
  'messages.age_days': {
    en: '{days, plural, one {Yesterday} other {# days ago}}',
    nb: '{days, plural, one {I går} other {# dager siden}}'
  },
  'messages.play': { en: 'Play', nb: 'Spill av' },
  'messages.pause': { en: 'Pause', nb: 'Pause' },
  'messages.delete': { en: 'Delete', nb: 'Slett' },
  'messages.delete_from': { en: 'Delete the message from {name}', nb: 'Slett meldingen fra {name}' },
  'messages.delete_confirm': { en: 'Tap again to delete', nb: 'Trykk igjen for å slette' },
  'messages.loading_clip': { en: 'Loading…', nb: 'Henter …' },
  'messages.media_failed': { en: 'This message couldn’t be loaded.', nb: 'Denne meldingen kunne ikke hentes.' },
  'messages.choose_kind': { en: 'What would you like to send?', nb: 'Hva vil du sende?' },
  'messages.voice': { en: 'Voice', nb: 'Tale' },
  'messages.video': { en: 'Video', nb: 'Video' },
  'messages.camera_picture': { en: 'What the camera sees', nb: 'Det kameraet ser' },
  'messages.record': { en: 'Record', nb: 'Ta opp' },
  'messages.stop': { en: 'Stop', nb: 'Stopp' },
  'messages.left': { en: '{time} left', nb: '{time} igjen' },
  'messages.mic_level': { en: 'Microphone level', nb: 'Mikrofonnivå' },
  'messages.no_microphone': {
    en: 'No microphone found. Plug one into the tablet and try again.',
    nb: 'Fant ingen mikrofon. Koble en til nettbrettet og prøv igjen.'
  },
  'messages.mic_not_allowed': {
    en: 'The tablet isn’t allowed to use the microphone.',
    nb: 'Nettbrettet har ikke lov til å bruke mikrofonen.'
  },
  'messages.mic_failed': { en: 'The microphone couldn’t be started.', nb: 'Mikrofonen kunne ikke startes.' },
  'messages.no_camera_picture': { en: 'The camera isn’t showing a picture.', nb: 'Kameraet viser ikke noe bilde.' },
  'messages.record_again': { en: 'Record again', nb: 'Ta opp på nytt' },
  'messages.next': { en: 'Choose who gets it', nb: 'Velg hvem som får den' },
  'messages.choose_recipients': { en: 'Send to', nb: 'Send til' },
  'messages.loading_tablets': { en: 'Finding the other tablets…', nb: 'Finner de andre nettbrettene …' },
  'messages.recipients_failed': {
    en: 'The other tablets couldn’t be found.',
    nb: 'Fant ikke de andre nettbrettene.'
  },
  'messages.no_recipients': {
    en: 'There are no other tablets to send to yet.',
    nb: 'Det er ingen andre nettbrett å sende til ennå.'
  },
  'messages.pick_all': { en: 'Everyone', nb: 'Alle' },
  'messages.pick_none': { en: 'No one', nb: 'Ingen' },
  'messages.send': {
    en: '{count, plural, =0 {Send} one {Send to 1 tablet} other {Send to # tablets}}',
    nb: '{count, plural, =0 {Send} one {Send til 1 nettbrett} other {Send til # nettbrett}}'
  },
  'messages.sending': { en: 'Sending…', nb: 'Sender …' },
  'messages.sent': { en: 'Sent to {names}', nb: 'Sendt til {names}' },
  'messages.send_failed': { en: 'The message couldn’t be sent.', nb: 'Meldingen kunne ikke sendes.' },
  'messages.send_too_big': {
    en: 'The message is too big to send. Record a shorter one.',
    nb: 'Meldingen er for stor til å sendes. Ta opp en kortere en.'
  },

  // The Lights tab.
  'lights.brightness': { en: 'Brightness of {name}', nb: 'Lysstyrke for {name}' },
  'lights.colour': { en: 'Colour of {name}', nb: 'Farge på {name}' },
  'lights.colour.warm_white': { en: 'Warm white', nb: 'Varmhvit' },
  'lights.colour.blue': { en: 'Blue', nb: 'Blå' },
  'lights.colour.red': { en: 'Red', nb: 'Rød' },
  'lights.colour.green': { en: 'Green', nb: 'Grønn' },
  'lights.colour.purple': { en: 'Purple', nb: 'Lilla' },
  'lights.colour.yellow': { en: 'Yellow', nb: 'Gul' },
  'lights.colour.magenta': { en: 'Magenta', nb: 'Magenta' },
  'lights.none': {
    en: 'No lights have been chosen for this screen yet.',
    nb: 'Ingen lys er valgt for denne skjermen ennå.'
  },
  'lights.signed_out': {
    en: 'This screen is not signed in to Home Assistant yet.',
    nb: 'Denne skjermen er ikke logget inn på Home Assistant ennå.'
  },
  'lights.sign_in': { en: 'Sign in to Home Assistant', nb: 'Logg inn på Home Assistant' },
  'lights.connecting': { en: 'Connecting to Home Assistant…', nb: 'Kobler til Home Assistant …' },
  'lights.unreachable': {
    en: 'Home Assistant can’t be reached. Trying again.',
    nb: 'Får ikke kontakt med Home Assistant. Prøver igjen.'
  },

  // Settings › General.
  'general.language': { en: 'Language', nb: 'Språk' },
  'general.time_format': { en: 'Time format', nb: 'Tidsformat' },
  'general.24h': { en: '24-hour', nb: '24 timer' },
  'general.12h': { en: '12-hour', nb: '12 timer' },
  'general.location': { en: 'Location', nb: 'Sted' },
  'general.postcode': { en: 'Postcode', nb: 'Postnummer' },
  'general.zip_code': { en: 'ZIP code', nb: 'ZIP-nummer' },
  'general.not_set': { en: 'Not set', nb: 'Ikke angitt' },
  'general.set_location': { en: 'Set location', nb: 'Angi sted' },
  'general.set_location_scan': {
    en: 'Scan the code with your phone. It finds where this screen is, then you pick your postcode and stops.',
    nb: 'Skann koden med telefonen. Den finner ut hvor skjermen er, og så velger du postnummer og holdeplasser.'
  },
  'general.set_location_code': {
    en: 'QR code to set the location on your phone',
    nb: 'QR-kode for å angi stedet på telefonen'
  },
  'general.set_location_unavailable': {
    en: "This screen's location can't be set from here right now.",
    nb: 'Stedet til denne skjermen kan ikke angis herfra akkurat nå.'
  },
  'general.screen_sleep': { en: 'Screen sleep', nb: 'Hvilemodus' },
  'general.never': { en: 'Never', nb: 'Aldri' },
  'general.minutes': { en: '{minutes} min', nb: '{minutes} min' },
  'general.brightness': { en: 'Brightness', nb: 'Lysstyrke' },
  'general.quiet_hours': { en: 'Quiet hours', nb: 'Stille timer' },
  'general.from': { en: 'From', nb: 'Fra' },
  'general.to': { en: 'To', nb: 'Til' },
  'quiet.caption': {
    en: 'Between these times the screen sleeps a minute after the last touch.',
    nb: 'Mellom disse tidene sovner skjermen et minutt etter siste berøring.'
  },
  'quiet.now_quiet': { en: 'quiet now', nb: 'stille nå' },
  'quiet.now_awake': { en: 'awake now, at {time}', nb: 'våken nå, klokken {time}' },
  'country.GB': { en: 'United Kingdom', nb: 'Storbritannia' },
  'country.NO': { en: 'Norway', nb: 'Norge' },
  'country.US': { en: 'United States', nb: 'USA' },

  // The tab bar.
  'tabs.screens': { en: 'Screens', nb: 'Skjermer' },
  'tabs.spotify': { en: 'Spotify', nb: 'Spotify' },
  'tabs.podcasts': { en: 'Podcasts', nb: 'Podkaster' },
  'tabs.dashboard': { en: 'Dashboard', nb: 'Oversikt' },
  'tabs.lights': { en: 'Lights', nb: 'Lys' },
  'tabs.bikes': { en: 'Bikes', nb: 'Sykler' },
  'tabs.messages': { en: 'Messages', nb: 'Meldinger' },
  'tabs.unread_messages': {
    en: '{count, plural, one {# new message} other {# new messages}}',
    nb: '{count, plural, one {# ny melding} other {# nye meldinger}}'
  },
  'tabs.settings': { en: 'Settings', nb: 'Innstillinger' },
  'tabs.choose_music': { en: 'Choose music', nb: 'Velg musikk' },
  'tabs.signed_in_as': { en: 'Signed in as {name}', nb: 'Logget inn som {name}' },

  // The Dashboard.
  // The bikes card among the boards: the shared bikes and scooters near the kiosk.
  'bikes.nearby': { en: 'Bikes nearby', nb: 'Sykler i nærheten' },
  'bikes.dockless': { en: '{vehicles} within {minutes} min', nb: '{vehicles} innen {minutes} min' },
  'bikes.kind.bike': {
    en: '{count, plural, one {# bike} other {# bikes}}',
    nb: '{count, plural, one {# sykkel} other {# sykler}}'
  },
  'bikes.kind.ebike': {
    en: '{count, plural, one {# e-bike} other {# e-bikes}}',
    nb: '{count, plural, one {# elsykkel} other {# elsykler}}'
  },
  'bikes.kind.scooter': {
    en: '{count, plural, one {# scooter} other {# scooters}}',
    nb: '{count, plural, one {# sparkesykkel} other {# sparkesykler}}'
  },
  'bikes.kind.cargo_bike': {
    en: '{count, plural, one {# cargo bike} other {# cargo bikes}}',
    nb: '{count, plural, one {# lastesykkel} other {# lastesykler}}'
  },
  'bikes.kind.moped': {
    en: '{count, plural, one {# moped} other {# mopeds}}',
    nb: '{count, plural, one {# moped} other {# mopeder}}'
  },
  'bikes.kind.other': {
    en: '{count, plural, one {# other vehicle} other {# other vehicles}}',
    nb: '{count, plural, one {# annet kjøretøy} other {# andre kjøretøy}}'
  },

  // The Bikes tab: a map of the bikes and scooters round home.
  'bikes.open': { en: 'Show the bikes on the map', nb: 'Vis syklene på kartet' },
  'bikes.closed': { en: '{name} is closed', nb: '{name} er stengt' },
  'bikes.map_credit': { en: 'Map: Protomaps © OpenStreetMap', nb: 'Kart: Protomaps © OpenStreetMap' },

  'dashboard.now_playing': { en: 'Now playing', nb: 'Spilles nå' },
  'dashboard.play': { en: 'Play', nb: 'Spill av' },
  'dashboard.pause': { en: 'Pause', nb: 'Pause' },
  'dashboard.next': { en: 'Next', nb: 'Neste' },
  'dashboard.close': { en: 'Close', nb: 'Lukk' },
  'dashboard.notice_board': { en: 'Notice board', nb: 'Oppslagstavle' },
  'dashboard.tube_status': { en: 'Tube status', nb: 'Status for Tube' },
  'dashboard.subway_status': { en: 'Subway status', nb: 'Status for T-banen' },
  'dashboard.disruptions': { en: 'Disruptions', nb: 'Avvik' },
  'dashboard.hourly_forecast': { en: 'Hourly forecast', nb: 'Time for time' },
  'dashboard.next_days': { en: 'Next days', nb: 'De neste dagene' },
  'board.due': { en: 'Due', nb: 'Nå' },
  'board.platform': { en: 'Platform {platform}', nb: 'Spor {platform}' },
  'board.stop': { en: 'Stop {letter}', nb: 'Plattform {letter}' },
  'board.credit': { en: 'Data: {source}', nb: 'Data: {source}' },

  // The weather.
  'weather.now': { en: 'Now', nb: 'Nå' },
  'weather.tomorrow': { en: 'Tomorrow', nb: 'I morgen' },
  'weather.clear': { en: 'Clear', nb: 'Klart' },
  'weather.mostly_clear': { en: 'Mostly clear', nb: 'Lettskyet' },
  'weather.partly_cloudy': { en: 'Partly cloudy', nb: 'Delvis skyet' },
  'weather.cloudy': { en: 'Cloudy', nb: 'Skyet' },
  'weather.fog': { en: 'Fog', nb: 'Tåke' },
  'weather.drizzle': { en: 'Drizzle', nb: 'Yr' },
  'weather.light_rain': { en: 'Light rain', nb: 'Lett regn' },
  'weather.rain': { en: 'Rain', nb: 'Regn' },
  'weather.heavy_rain': { en: 'Heavy rain', nb: 'Kraftig regn' },
  'weather.snow': { en: 'Snow', nb: 'Snø' },
  'weather.showers': { en: 'Showers', nb: 'Regnbyger' },
  'weather.snow_showers': { en: 'Snow showers', nb: 'Snøbyger' },
  'weather.thunderstorms': { en: 'Thunderstorms', nb: 'Tordenvær' },
  // The parcels on the notice board: one parcel, or how many.
  'parcel.out': {
    en: '{count, plural, one {Parcel out for delivery} other {# parcels out for delivery}}',
    nb: '{count, plural, one {Pakke ute for levering} other {# pakker ute for levering}}'
  },
  'parcel.held': {
    en: '{count, plural, one {Parcel needs attention} other {# parcels need attention}}',
    nb: '{count, plural, one {Pakke trenger oppfølging} other {# pakker trenger oppfølging}}'
  },
  'parcel.late': {
    en: '{count, plural, one {Parcel late} other {# parcels late}}',
    nb: '{count, plural, one {Pakke forsinket} other {# pakker forsinket}}'
  },
  'parcel.arriving': {
    en: '{count, plural, one {Parcel arriving {when}} other {# parcels arriving {when}}}',
    nb: '{count, plural, one {Pakke kommer {when}} other {# pakker kommer {when}}}'
  },
  'parcel.undated': {
    en: '{count, plural, one {Parcel on its way} other {# parcels on their way}}',
    nb: '{count, plural, one {Pakke på vei} other {# pakker på vei}}'
  },
  'parcel.delivered': {
    en: '{count, plural, one {Parcel delivered} other {# parcels delivered}}',
    nb: '{count, plural, one {Pakke levert} other {# pakker levert}}'
  },
  'parcel.order': { en: 'Order {number}', nb: 'Ordre {number}' },
  // Settings › Countdown.
  'countdown.add': { en: 'Add a station or stop', nb: 'Legg til en stasjon eller et stopp' },
  'countdown.saved': { en: 'Saved stops', nb: 'Lagrede stopp' },
  'countdown.none': { en: 'No stops yet.', nb: 'Ingen stopp ennå.' },
  'countdown.group_by_route': { en: 'Group by route', nb: 'Grupper etter linje' },
  'countdown.grouped_off': {
    en: 'A board with a row for each departure',
    nb: 'En tavle med én rad for hver avgang'
  },
  'countdown.grouped_on': {
    en: 'A board with a row for each route and its next departures',
    nb: 'En tavle med én rad for hver linje og dens neste avganger'
  },
  'countdown.transition': { en: 'Animation style', nb: 'Animasjonsstil' },
  'countdown.transition.flip': { en: 'Flip', nb: 'Vend' },
  'countdown.transition.slide': { en: 'Slide', nb: 'Skyv' },
  'countdown.transition.sinkRise': { en: 'Sink and rise', nb: 'Synk og stig' },
  'countdown.transition.none': { en: 'None', nb: 'Ingen' },
  'countdown.move': { en: 'Move {name}', nb: 'Flytt {name}' },
  'countdown.remove': { en: 'Remove {name}', nb: 'Fjern {name}' },
  'countdown.add_stops': { en: 'Add stops', nb: 'Legg til stopp' },
  'countdown.search': { en: 'Search for a stop', nb: 'Søk etter et stopp' },
  'countdown.placeholder': { en: 'Station or stop', nb: 'Stasjon eller stopp' },
  'countdown.hint': {
    en: 'Type the name of a station or stop, then tap it to add it.',
    nb: 'Skriv navnet på en stasjon eller et stopp, og trykk på det for å legge det til.'
  },
  'common.close': { en: 'Close', nb: 'Lukk' },
  'common.ok': { en: 'OK', nb: 'OK' },
  'common.done': { en: 'Done', nb: 'Ferdig' },
  'common.continue': { en: 'Continue', nb: 'Fortsett' },

  // Settings › Parcels.
  'parcels.title': { en: 'Parcels', nb: 'Pakker' },
  'holidays.title': { en: 'Bank holidays', nb: 'Helligdager' },
  'holidays.days_before': {
    en: '{days, plural, one {# day before} other {# days before}}',
    nb: '{days, plural, one {# dag før} other {# dager før}}'
  },
  'holidays.weeks_before': {
    en: '{weeks, plural, one {# week before} other {# weeks before}}',
    nb: '{weeks, plural, one {# uke før} other {# uker før}}'
  },
  // The US's federal holidays on the notice board, which the kiosk works out itself (dashboard/notices.ts usHolidays):
  // countdown-api's catalog names only Norway's.
  'us_holiday.name': {
    en: "{holiday, select, new_year {New Year's Day} mlk_day {Martin Luther King Jr. Day} presidents_day {Presidents' Day} memorial_day {Memorial Day} juneteenth {Juneteenth} independence_day {Independence Day} labor_day {Labor Day} columbus_day {Columbus Day} veterans_day {Veterans Day} thanksgiving {Thanksgiving Day} christmas_day {Christmas Day} other {Federal holiday}}",
    nb: '{holiday, select, new_year {Nyttårsdag} mlk_day {Martin Luther King-dagen} presidents_day {Presidentdagen} memorial_day {Memorial Day} juneteenth {Juneteenth} independence_day {Uavhengighetsdagen} labor_day {Labor Day} columbus_day {Columbusdagen} veterans_day {Veterandagen} thanksgiving {Thanksgiving} christmas_day {1. juledag} other {Føderal helligdag}}'
  },
  'us_holiday.observed': { en: '{name}, observed {day}', nb: '{name}, fridag {day}' },
  'parcels.arriving_by': { en: 'Arriving by', nb: 'Kommer innen' },
  'parcels.today': { en: 'Today', nb: 'I dag' },
  'parcels.tomorrow': { en: 'Tomorrow', nb: 'I morgen' },
  'parcels.day_after': { en: 'Day after', nb: 'I overmorgen' },
  'parcels.any_day': { en: 'Any day', nb: 'Når som helst' },
  'parcels.delivered_stay': { en: 'Delivered ones stay', nb: 'Leverte vises i' },
  'parcels.not_kept': { en: 'Not kept', nb: 'Ikke vist' },
  'parcels.hours': {
    en: '{hours, plural, one {# hour} other {# hours}}',
    nb: '{hours, plural, one {# time} other {# timer}}'
  },
  'parcels.a_day': { en: 'A day', nb: 'Ett døgn' },
  'parcels.set_up': { en: 'Set up Parcel', nb: 'Sett opp Parcel' },
  'parcels.step_premium': { en: 'Get Parcel Premium in the Parcel app', nb: 'Skaff Parcel Premium i Parcel-appen' },
  'parcels.step_key': {
    en: 'Copy your API key from web.parcelapp.net',
    nb: 'Kopier API-nøkkelen din fra web.parcelapp.net'
  },
  'parcels.step_scan': { en: 'Scan the code and paste the key', nb: 'Skann koden og lim inn nøkkelen' },

  // Settings › Appearance.
  'appearance.colour': { en: 'Colour', nb: 'Farge' },
  'appearance.sample_title': { en: 'Song title', nb: 'Sangtittel' },
  'appearance.sample_artist': { en: 'Artist', nb: 'Artist' },
  'appearance.sample_always': { en: 'Your colour', nb: 'Din farge' },
  'appearance.sample_idle': { en: 'Your colour, when nothing plays', nb: 'Din farge, når ingenting spilles' },
  'appearance.sample_playing': { en: 'While music plays', nb: 'Mens musikken spilles' },
  'appearance.dynamic': { en: 'Dynamic', nb: 'Dynamisk' },
  'appearance.dynamic_note': {
    en: 'Colours follow the album art while music plays.',
    nb: 'Fargene følger albumomslaget mens musikken spilles.'
  },
  'colour.forest': { en: 'Forest', nb: 'Skog' },
  'colour.navy': { en: 'Navy', nb: 'Marineblå' },
  'colour.teal': { en: 'Teal', nb: 'Blågrønn' },
  'colour.plum': { en: 'Plum', nb: 'Plomme' },
  'colour.terracotta': { en: 'Terracotta', nb: 'Terrakotta' },
  'colour.pink': { en: 'Pink', nb: 'Rosa' },
  'colour.yellow': { en: 'Yellow', nb: 'Gul' },
  'colour.black': { en: 'Black', nb: 'Svart' },
  'colour.violet': { en: 'Violet', nb: 'Fiolett' },

  // Settings › Wi-Fi.
  'wifi.current': { en: 'Current network', nb: 'Nåværende nettverk' },
  'wifi.connected': { en: 'Connected', nb: 'Tilkoblet' },
  'wifi.connected_address': { en: 'Connected · {address}', nb: 'Tilkoblet · {address}' },
  'wifi.change': { en: 'Change network', nb: 'Bytt nettverk' },
  'wifi.choose': { en: 'Choose network', nb: 'Velg nettverk' },
  'wifi.not_connected': { en: 'Not connected', nb: 'Ikke tilkoblet' },
  'wifi.unknown': { en: 'Status unknown', nb: 'Ukjent status' },
  'wifi.others': { en: 'Other networks', nb: 'Andre nettverk' },
  'wifi.forget': { en: 'Forget', nb: 'Glem' },
  'wifi.forget_confirm': { en: 'Tap again to forget', nb: 'Trykk igjen for å glemme' },
  'wifi.other': { en: 'Other network', nb: 'Annet nettverk' },
  'wifi.refresh': { en: 'Refresh', nb: 'Oppdater' },
  'wifi.searching': { en: 'Looking for networks…', nb: 'Søker etter nettverk …' },
  'wifi.no_networks': { en: 'No networks found.', nb: 'Ingen nettverk funnet.' },
  'wifi.not_supported': { en: 'Not supported', nb: 'Støttes ikke' },
  'wifi.secured': { en: 'Needs a password', nb: 'Krever passord' },
  'wifi.signal': { en: 'Signal {bars} of 4', nb: 'Signal {bars} av 4' },
  'wifi.join': { en: 'Join {ssid}', nb: 'Koble til {ssid}' },
  'wifi.name': { en: 'Network name', nb: 'Nettverksnavn' },
  'wifi.password': { en: 'Password', nb: 'Passord' },
  'wifi.show': { en: 'Show', nb: 'Vis' },
  'wifi.hide': { en: 'Hide', nb: 'Skjul' },
  'wifi.connect': { en: 'Connect', nb: 'Koble til' },
  'wifi.connecting': { en: 'Connecting to {ssid}…', nb: 'Kobler til {ssid} …' },
  'wifi.hotspot': { en: 'Hotspot', nb: 'Hotspot' },
  'wifi.ways': { en: 'Join another way', nb: 'Koble til på en annen måte' },
  'wifi.type_network': { en: 'Type a network', nb: 'Skriv inn nettverk' },
  'wifi.use_phone': { en: 'Use your phone', nb: 'Bruk telefonen' },
  'wifi.scan': { en: 'Scan code', nb: 'Skann kode' },
  'wifi.scan_lead': {
    en: 'Have the Wi-Fi’s QR code on your phone? Show it to the camera to join without typing.',
    nb: 'Har du QR-koden til Wi-Fi-nettverket på telefonen? Vis den til kameraet, så slipper du å skrive.'
  },
  'wifi.scan_title': { en: 'Show the Wi-Fi’s QR code', nb: 'Vis QR-koden til Wi-Fi-nettverket' },
  'wifi.scan_hint': {
    en: 'On your phone, open the Wi-Fi settings and share the network as a QR code. Hold it up to the camera.',
    nb: 'Åpne Wi-Fi-innstillingene på telefonen og del nettverket som QR-kode. Hold den opp mot kameraet.'
  },
  'wifi.scan_connected': { en: 'Successfully connected to {ssid}.', nb: 'Koblet til {ssid}.' },
  'wifi.scan_preview': { en: 'What the camera sees', nb: 'Det kameraet ser' },
  'wifi.scan_not_wifi': { en: 'That is not a Wi-Fi code.', nb: 'Det er ikke en Wi-Fi-kode.' },
  'wifi.scan_unsupported': {
    en: 'This kind of network is not supported.',
    nb: 'Denne typen nettverk støttes ikke.'
  },
  'wifi.scan_no_camera': { en: 'The camera did not start.', nb: 'Kameraet startet ikke.' },
  'wifi.back': { en: 'Back', nb: 'Tilbake' },
  'wifi.starting': { en: 'Starting…', nb: 'Starter …' },
  'wifi.waiting_for_phone': { en: 'Waiting for your phone…', nb: 'Venter på telefonen …' },
  'wifi.phone_joining': {
    en: 'The phone chose a network. Joining it…',
    nb: 'Telefonen valgte et nettverk. Kobler til …'
  },
  'wifi.qr_join': { en: 'QR code that joins the hotspot', nb: 'QR-kode som kobler til hotspoten' },
  'wifi.qr_open': { en: 'QR code that opens the setup page', nb: 'QR-kode som åpner oppsettsiden' },
  'wifi.step_join': { en: 'Join the hotspot', nb: 'Koble til hotspoten' },
  'wifi.step_open': { en: 'Open the setup page', nb: 'Åpne oppsettsiden' },
  'wifi.step_joined': { en: 'Phone connected', nb: 'Telefonen er koblet til' },
  'wifi.unreachable': {
    en: 'Could not reach the kiosk service.',
    nb: 'Får ikke kontakt med tjenesten på nettbrettet.'
  },

  // Settings › Spotify.
  'spotify.connected': { en: 'Connected', nb: 'Tilkoblet' },
  'spotify.expired': { en: 'Expired', nb: 'Utløpt' },
  'spotify.refused': { en: 'Not allowed', nb: 'Ikke tillatt' },
  'spotify.people': { en: 'People', nb: 'Personer' },
  'spotify.account': { en: 'Spotify account', nb: 'Spotify-konto' },
  'spotify.active': { en: 'Active', nb: 'Aktiv' },
  'spotify.sign_in': { en: 'Sign in', nb: 'Logg inn' },
  'spotify.remove': { en: 'Remove', nb: 'Fjern' },
  'spotify.remove_confirm': { en: 'Tap again to remove', nb: 'Trykk igjen for å fjerne' },
  'spotify.add_person': { en: 'Add person', nb: 'Legg til person' },
  'spotify.add': { en: 'Add', nb: 'Legg til' },
  'spotify.log_in': { en: 'Log in with Spotify', nb: 'Logg inn med Spotify' },
  'spotify.sign_in_title': { en: 'Sign in to Spotify', nb: 'Logg inn på Spotify' },
  'spotify.sign_in_unavailable': {
    en: 'Add this screen to Countdown to sign in.',
    nb: 'Legg til denne skjermen i Countdown for å logge inn.'
  },
  // Adding a person, signing someone in again and pairing a phone (components/setup/PersonWizard.tsx), in the setup
  // wizard's chapters.
  'add.soloist': {
    en: 'This screen has no Spotify Soloist key yet, which it needs to play music. Scan the code with the owner’s phone to add one.',
    nb: 'Denne skjermen har ingen Spotify Soloist-nøkkel ennå, og den trenger en for å spille musikk. Skann koden med telefonen til eieren for å legge til en.'
  },
  'add.soloist_code': {
    en: 'QR code to add the Soloist key on your phone',
    nb: 'QR-kode for å legge til Soloist-nøkkelen på telefonen'
  },
  'add.complete': { en: '{name} is added', nb: '{name} er lagt til' },
  'add.signed_in': { en: '{name} is signed in', nb: '{name} er logget inn' },
  'add.paired': { en: '{name}’s phone is paired', nb: '{name}s telefon er tilkoblet' },

  // Settings › Lyrics.
  'lyrics.sample_1': { en: 'Under the kitchen light', nb: 'Under lyset på kjøkkenet' },
  'lyrics.sample_2': { en: 'we sang the whole way home', nb: 'sang vi hele veien hjem' },
  'lyrics.sample_3': { en: 'and the night kept time for us', nb: 'og natten holdt takten for oss' },
  'lyrics.size': { en: 'Size', nb: 'Størrelse' },
  'lyrics.alignment': { en: 'Alignment', nb: 'Justering' },
  'lyrics.size.small': { en: 'Small', nb: 'Liten' },
  'lyrics.size.medium': { en: 'Medium', nb: 'Middels' },
  'lyrics.size.large': { en: 'Large', nb: 'Stor' },
  'lyrics.size.x-large': { en: 'Extra large', nb: 'Ekstra stor' },
  'lyrics.align.left': { en: 'Left', nb: 'Venstre' },
  'lyrics.align.center': { en: 'Centre', nb: 'Midtstilt' },
  'lyrics.align.right': { en: 'Right', nb: 'Høyre' },

  // Settings › About.
  'about.this_screen': { en: 'This screen', nb: 'Denne skjermen' },
  'about.device_id': { en: 'Device ID', nb: 'Enhets-ID' },
  'about.not_registered': { en: 'Not registered', nb: 'Ikke registrert' },
  'about.size': { en: 'Size', nb: 'Størrelse' },
  'about.ip_address': { en: 'IP address', nb: 'IP-adresse' },
  'about.unknown': { en: 'Unknown', nb: 'Ukjent' },
  'about.app_version': { en: 'App version', nb: 'Appversjon' },
  'about.software': { en: 'Software', nb: 'Programvare' },
  'about.debug': { en: 'Debug console', nb: 'Feilsøkingskonsoll' },
  'about.pi_software': { en: 'Pi software', nb: 'Pi-programvare' },
  'about.beta_channel': { en: 'Beta channel', nb: 'Betakanal' },
  'about.no_version': {
    en: 'The Pi did not say which version it runs.',
    nb: 'Pi-en sa ikke hvilken versjon den kjører.'
  },
  'about.up_to_date': { en: 'Up to date.', nb: 'Oppdatert.' },
  'about.installed': {
    en: '{version} is installed. It starts tonight.',
    nb: '{version} er installert. Den tas i bruk i natt.'
  },
  'about.failed': {
    en: '{version} did not start on this Pi, so it is not installed.',
    nb: '{version} startet ikke på denne Pi-en, så den blir ikke installert.'
  },
  'about.check': { en: 'Check for updates', nb: 'Se etter oppdateringer' },
  'about.restart': { en: 'Restart kiosk', nb: 'Start kiosken på nytt' },
  'about.restart_confirm': { en: 'Tap again to restart', nb: 'Trykk igjen for å starte på nytt' },
  'about.reboot': { en: 'Reboot Pi', nb: 'Start Pi-en på nytt' },
  'about.reboot_confirm': { en: 'Tap again to reboot', nb: 'Trykk igjen for å starte på nytt' },

  // The debug console's Tailscale row (the kiosk's GET /tailscale/status).
  'debug.tailscale': { en: 'Tailscale', nb: 'Tailscale' },
  'debug.tailscale.off': { en: 'Off', nb: 'Av' },
  'debug.tailscale.not-joined': { en: 'Not joined', nb: 'Ikke med' },
  'debug.tailscale.waiting': { en: 'Waiting for approval', nb: 'Venter på godkjenning' },
  'debug.tailscale.joined': { en: 'Joined', nb: 'Med' },
  'debug.tailscale.unknown': { en: 'Unknown', nb: 'Ukjent' },

  // More words several screens use.
  'common.try_again': { en: 'Try again', nb: 'Prøv igjen' },
  'common.details': { en: 'Details', nb: 'Detaljer' },
  'common.saving': { en: 'Saving…', nb: 'Lagrer …' },
  'common.loading': { en: 'Loading...', nb: 'Laster …' },

  // The Spotify tab and its panels.
  'spotify_tab.upcoming': { en: 'Upcoming tracks', nb: 'Kommende spor' },
  'spotify_tab.sonos_first': {
    en: 'Play a song first, then pick the Sonos speaker.',
    nb: 'Spill av en sang først, og velg så Sonos-høyttaleren.'
  },
  'spotify_tab.quota': { en: 'Spotify quota exceeded.', nb: 'Spotify-kvoten er brukt opp.' },
  'spotify_tab.wait': {
    en: 'Spotify asked this app to wait before retrying.',
    nb: 'Spotify ba appen vente før den prøver igjen.'
  },
  'panel.nav': { en: 'Beside the artwork', nb: 'Ved siden av omslaget' },
  'panel.queue': { en: 'Queue', nb: 'Kø' },
  'panel.lyrics': { en: 'Lyrics', nb: 'Sangtekster' },
  'panel.speakers': { en: 'Speakers', nb: 'Høyttalere' },

  // The Podcasts tab.
  'podcasts.continue': { en: 'Continue listening', nb: 'Fortsett å lytte' },
  'podcasts.shows': { en: 'Shows', nb: 'Serier' },
  'podcasts.finished': { en: 'Played', nb: 'Hørt' },
  'podcasts.forward_30': { en: 'Forward 30 seconds', nb: '30 sekunder frem' },
  'podcasts.failed': { en: 'This episode can’t be played.', nb: 'Denne episoden kan ikke spilles av.' },
  'podcasts.open_player': { en: 'Open {title} in the player', nb: 'Åpne {title} i spilleren' },

  // The player.
  'player.nothing_playing': { en: 'Nothing playing', nb: 'Ingenting spilles' },
  'player.playing_on': { en: 'Playing on {device}', nb: 'Spiller på {device}' },
  'player.select_device': { en: 'Select a device', nb: 'Velg en enhet' },
  'player.speakers': { en: 'Speakers: {state}', nb: 'Høyttalere: {state}' },
  'player.artwork': { en: '{title} album artwork', nb: 'Albumomslag for {title}' },
  'player.track_info': { en: 'Track information', nb: 'Om sporet' },
  'player.position': { en: 'Playback position', nb: 'Avspillingsposisjon' },
  'player.position_of': { en: '{elapsed} of {total}', nb: '{elapsed} av {total}' },
  'player.time_unknown': { en: 'Playback time unavailable', nb: 'Spilletiden er ukjent' },
  'player.shuffle': { en: 'Shuffle', nb: 'Tilfeldig rekkefølge' },
  'player.back_15': { en: 'Back 15 seconds', nb: '15 sekunder tilbake' },
  'player.previous_track': { en: 'Previous track', nb: 'Forrige spor' },
  'player.next_track': { en: 'Next track', nb: 'Neste spor' },
  'player.forward_15': { en: 'Forward 15 seconds', nb: '15 sekunder frem' },
  'player.repeat_off': { en: 'Repeat off', nb: 'Gjenta av' },
  'player.repeat_all': { en: 'Repeat all', nb: 'Gjenta alle' },
  'player.repeat_one': { en: 'Repeat one', nb: 'Gjenta én' },
  'player.volume': { en: 'Volume', nb: 'Volum' },
  'image.unavailable': { en: '{alt} unavailable', nb: '{alt} er ikke tilgjengelig' },

  // The queue.
  'queue.waiting_retry': { en: 'Waiting to retry...', nb: 'Venter før nytt forsøk …' },
  'queue.retrying': { en: 'Retrying...', nb: 'Prøver igjen …' },
  'queue.retry': { en: 'Retry queue', nb: 'Last inn køen på nytt' },
  'queue.loading': { en: 'Loading queue...', nb: 'Laster køen …' },
  'queue.waiting': { en: 'Waiting for Spotify...', nb: 'Venter på Spotify …' },
  'queue.connect_hint': { en: 'Connect Spotify to see the queue.', nb: 'Koble til Spotify for å se køen.' },
  'queue.unavailable': { en: 'Queue unavailable.', nb: 'Køen er utilgjengelig.' },
  'queue.not_loaded': { en: 'The queue could not be loaded.', nb: 'Kunne ikke laste inn køen.' },
  'queue.search': { en: 'Search for music', nb: 'Søk etter musikk' },
  'queue.waiting_update': {
    en: 'Waiting for Spotify before updating the queue.',
    nb: 'Venter på Spotify før køen oppdateres.'
  },
  'queue.last_known': { en: 'Showing the last known queue.', nb: 'Viser den sist kjente køen.' },
  'queue.up_next': { en: 'Up next:', nb: 'Neste i køen:' },
  'queue.list': { en: 'Track queue', nb: 'Køen' },
  'queue.unknown_artist': { en: 'Unknown artist', nb: 'Ukjent artist' },
  'queue.play': { en: 'Play {title} by {artist}', nb: 'Spill av {title} av {artist}' },
  'queue.next': { en: 'NEXT', nb: 'NESTE' },

  // The lyrics.
  'lyrics.idle_title': { en: 'Nothing to sing along to yet.', nb: 'Ingenting å synge med på ennå.' },
  'lyrics.idle_text': { en: 'Play a song and its lyrics show up here.', nb: 'Spill av en sang, så vises teksten her.' },
  'lyrics.looking': { en: 'Looking for the lyrics...', nb: 'Ser etter sangteksten …' },
  'lyrics.none_title': { en: 'No lyrics for this one.', nb: 'Ingen sangtekst til denne.' },
  'lyrics.none_text': {
    en: 'The lyrics database does not have this song yet.',
    nb: 'Tekstdatabasen har ikke denne sangen ennå.'
  },
  'lyrics.instrumental_title': { en: 'Instrumental.', nb: 'Instrumental.' },
  'lyrics.instrumental_text': { en: 'No words, just the music.', nb: 'Ingen ord, bare musikk.' },
  'lyrics.of': { en: 'Lyrics of {title}', nb: 'Sangteksten til {title}' },
  'lyrics.of_this_song': { en: 'Lyrics of this song', nb: 'Sangteksten til denne sangen' },
  'lyrics.region': { en: 'Lyrics', nb: 'Sangtekster' },

  // The speakers.
  'speakers.kind': { en: 'Kind of speaker', nb: 'Type høyttaler' },
  'speakers.this_tablet': { en: 'This tablet', nb: 'Dette nettbrettet' },
  'speakers.count': {
    en: '{count, plural, one {# speaker} other {# speakers}}',
    nb: '{count, plural, one {# høyttaler} other {# høyttalere}}'
  },
  'speakers.playing': { en: 'Playing', nb: 'Spiller' },
  'speakers.connecting': { en: 'Connecting…', nb: 'Kobler til …' },
  'speakers.connect': { en: 'Connect', nb: 'Koble til' },
  'speakers.connect_name': { en: 'Connect {name}', nb: 'Koble til {name}' },
  'speakers.pair': { en: 'Pair', nb: 'Koble sammen' },
  'speakers.pair_name': { en: 'Pair {name}', nb: 'Koble sammen {name}' },
  'speakers.forget': { en: 'Forget', nb: 'Glem' },
  'speakers.forget_name': { en: 'Forget {name}', nb: 'Glem {name}' },
  'speakers.volume_of': { en: '{name} volume', nb: 'Volum for {name}' },
  'speakers.volumes': { en: 'Volumes', nb: 'Volum' },
  'speakers.looking': { en: 'Looking for speakers…', nb: 'Ser etter høyttalere …' },
  'speakers.find': { en: 'Find speakers', nb: 'Finn høyttalere' },
  'speakers.refresh': { en: 'Refresh speakers', nb: 'Oppdater høyttalerne' },

  // The music picker.
  'music.close': { en: 'Close music', nb: 'Lukk musikkvelgeren' },
  'music.tabs': { en: 'Music to choose from', nb: 'Musikk å velge blant' },
  'music.playlists': { en: 'Playlists', nb: 'Spillelister' },
  'music.recent': { en: 'Recently played', nb: 'Nylig spilt' },
  'music.search': { en: 'Search', nb: 'Søk' },
  'music.liked': { en: 'Liked Songs', nb: 'Likte sanger' },
  'music.search_spotify': { en: 'Search Spotify', nb: 'Søk i Spotify' },
  'music.placeholder': { en: 'Songs, albums or playlists', nb: 'Sanger, album eller spillelister' },
  'music.type_to_search': { en: 'Type to search Spotify.', nb: 'Skriv for å søke i Spotify.' },
  'music.searching': { en: 'Searching...', nb: 'Søker …' },
  'music.results': { en: 'Search results', nb: 'Søkeresultater' },
  'music.empty': { en: 'Nothing here yet.', nb: 'Ingenting her ennå.' },

  // Playback problems: a few words in the player and in the warning list, with the one button that fixes it.
  'problems.title': { en: 'Problems', nb: 'Problemer' },
  'problems.dashboard': { en: 'Dashboard not updating', nb: 'Dashbordet oppdateres ikke' },
  'problems.departures': { en: 'Departures not updating', nb: 'Avgangene oppdateres ikke' },
  'notice.restricted_title': { en: "Can't control this speaker", nb: 'Kan ikke styre denne høyttaleren' },
  'notice.choose_speaker': { en: 'Choose speaker', nb: 'Velg høyttaler' },
  'notice.quota_title': { en: 'Spotify quota used up', nb: 'Spotify-kvoten er brukt opp' },
  'notice.wait_title': { en: 'Waiting for Spotify', nb: 'Venter på Spotify' },
  'notice.problem_title': { en: 'Playback problem', nb: 'Problem med avspillingen' },
  'notice.no_speaker': { en: 'No speaker available', nb: 'Ingen høyttaler tilgjengelig' },
  'notice.sign_in_title': { en: 'Spotify sign-in needed', nb: 'Spotify-innlogging trengs' },
  'notice.reconnect_spotify': { en: 'Reconnect Spotify', nb: 'Koble til Spotify igjen' },
  'notice.settings_title': { en: 'Check Spotify settings', nb: 'Sjekk Spotify-innstillingene' },
  'notice.soloist_key_title': { en: 'Soloist key needed', nb: 'Soloist-nøkkel trengs' },
  'notice.add_soloist_key': { en: 'Add key', nb: 'Legg til nøkkel' },
  'notice.pick_on_phone_title': {
    en: 'Pick {device} in Spotify on your phone',
    nb: 'Velg {device} i Spotify på telefonen'
  },
  'notice.pick_kiosk_on_phone_title': {
    en: 'Pick this kiosk in Spotify on your phone',
    nb: 'Velg denne kiosken i Spotify på telefonen'
  },
  'notice.player_title': { en: 'Tablet player disconnected', nb: 'Nettbrettspilleren er frakoblet' },
  'notice.reconnect_player': { en: 'Reconnect player', nb: 'Koble til spilleren igjen' },
  'notice.refresh': { en: 'Refresh playback', nb: 'Oppdater avspillingen' },
  'notice.checking': { en: 'Checking...', nb: 'Sjekker …' },

  // Signing in to Spotify, and no internet.
  'setup.title': { en: 'Bring your music to the tablet', nb: 'Ta med musikken din til nettbrettet' },
  'setup.offline': { en: 'Reconnect to the network to sign in.', nb: 'Koble til nettverket igjen for å logge inn.' },
  'setup.connect': { en: 'Connect Spotify', nb: 'Koble til Spotify' },
  'offline.title': { en: 'No internet connection', nb: 'Ingen internettilkobling' },
  'offline.wifi': { en: 'Wi-Fi settings', nb: 'Wi-Fi-innstillinger' },

  // Switching person, and pairing a phone.
  'person.switch': { en: 'Switch person', nb: 'Bytt person' },
  'person.switch_name': { en: '{name}: switch person', nb: '{name}: bytt person' },
  'phone.none': { en: 'No phone', nb: 'Ingen telefon' },
  'phone.of': { en: '{name}’s phone', nb: 'Telefonen til {name}' },
  'phone.pair_new': { en: 'Pair new phone', nb: 'Koble sammen ny telefon' },
  'pair.title_of': { en: 'Pair {name}’s phone', nb: 'Koble sammen telefonen til {name}' },
  'pair.pairing': { en: 'Pairing', nb: 'Kobler sammen' },
  // Above the phone's name as it pairs, so the owner looks at that phone for the request.
  'pair.approve_on': { en: 'Approve pairing request on', nb: 'Godkjenn paringsforespørselen på' },
  'pair.settings': { en: 'Settings', nb: 'Innstillinger' },
  'pair.bluetooth': { en: 'Bluetooth', nb: 'Bluetooth' },
  'pair.nearby': { en: 'Nearby', nb: 'I nærheten' },

  // Updating the Pi, the sleep screen and adding the screen to countdown-server.
  'update.restarting': { en: 'Restarting to update', nb: 'Starter på nytt for å oppdatere' },
  'update.later': { en: 'Not now', nb: 'Ikke nå' },
  'update.checking': { en: 'Checking for updates…', nb: 'Ser etter oppdateringer …' },
  'update.installing': { en: 'Installing an update…', nb: 'Installerer en oppdatering …' },
  'update.installing_version': { en: 'Installing {version}…', nb: 'Installerer {version} …' },
  'update.percent': { en: '{percent}% installed', nb: '{percent} % installert' },
  'update.percent_short': { en: '{percent}%', nb: '{percent} %' },
  'update.working': { en: 'Still installing', nb: 'Installerer fortsatt' },
  'update.failed': { en: 'The update failed.', nb: 'Oppdateringen mislyktes.' },
  'update.lost': { en: 'Lost the connection to the kiosk.', nb: 'Mistet forbindelsen til kiosken.' },
  'update.unanswered': { en: 'The kiosk service is not answering.', nb: 'Kiosktjenesten svarer ikke.' },
  'update.gave_up': {
    en: 'Stopped waiting for the update. It may still be running.',
    nb: 'Sluttet å vente på oppdateringen. Den kan fortsatt pågå.'
  },
  'sleep.dimmed': { en: 'Dimmed screen', nb: 'Dempet skjerm' },
  'sleep.asleep': { en: 'Sleep screen', nb: 'Hvileskjerm' },
  'sleep.wake': { en: 'Wake the screen', nb: 'Vekk skjermen' },
  'pairing.title': { en: 'Set up this screen', nb: 'Sett opp denne skjermen' },
  'pairing.code': {
    en: 'QR code to set up this screen on your phone',
    nb: 'QR-kode for å sette opp denne skjermen på telefonen'
  },
  'setup.chapter_wifi': { en: 'Wi-Fi', nb: 'Wi-Fi' },
  'setup.chapter_account': { en: 'Account', nb: 'Konto' },
  'setup.chapter_spotify': { en: 'Spotify', nb: 'Spotify' },
  'setup.chapter_soloist': { en: 'Soloist', nb: 'Soloist' },
  'setup.chapter_location': { en: 'Location', nb: 'Sted' },
  'setup.chapter_presence': { en: 'Presence', nb: 'Tilstedeværelse' },
  'setup.welcome': { en: 'Welcome', nb: 'Velkommen' },
  'setup.welcome_text': {
    en: 'This wizard sets up this device, including registering it with our backend services and giving it access to your Spotify account.',
    nb: 'Denne veiviseren setter opp denne enheten, blant annet registrerer den hos våre tjenester og gir den tilgang til Spotify-kontoen din.'
  },
  'setup.scan': { en: 'Scan to proceed.', nb: 'Skann for å fortsette.' },
  'setup.soloist': {
    en: 'The app uses Spotify Soloist to play music from your Spotify account. Soloist needs an API key from you. Enter it on your phone, and we’ll store it securely.',
    nb: 'Appen bruker Spotify Soloist til å spille musikk fra Spotify-kontoen din. Soloist trenger en API-nøkkel fra deg. Skriv den inn på telefonen, så lagrer vi den sikkert.'
  },
  'setup.spotify_on_phone': {
    en: 'Sign in to Spotify on your phone.',
    nb: 'Logg inn på Spotify på telefonen.'
  },
  'setup.show_code': {
    en: 'Lost the page on your phone? Show the code again',
    nb: 'Mistet siden på telefonen? Vis koden igjen'
  },
  'setup.pick_in_spotify': {
    en: 'The tablet now needs to sign in to Spotify for the first time. Open Spotify on your phone and pick {device} in the device list.',
    nb: 'Nettbrettet må nå logge inn på Spotify for første gang. Åpne Spotify på telefonen og velg {device} i enhetslisten.'
  },
  'setup.this_phone': { en: 'This phone', nb: 'Denne telefonen' },
  'setup.wifi_show': {
    en: 'Open the QR code for your Wi-Fi in the Passwords app.',
    nb: 'Åpne QR-koden til Wi-Fi-nettverket ditt i Passord-appen.'
  },
  'setup.wifi_show_android': {
    en: 'On Android, open the Wi-Fi settings, tap your network, then Share.',
    nb: 'På Android åpner du Wi-Fi-innstillingene, trykker på nettverket ditt og så Del.'
  },
  'setup.wifi_passwords': { en: 'Passwords', nb: 'Passord' },
  'setup.wifi_show_code': { en: 'Show Network QR Code', nb: 'Vis QR-kode for nettverket' },
  'setup.wifi_hold': { en: 'Hold the code up to the camera.', nb: 'Hold koden opp mot kameraet.' },
  'setup.wifi_other': { en: 'Set up Wi-Fi another way', nb: 'Sett opp Wi-Fi på en annen måte' },
  'setup.presence': {
    en: 'Next, the app pairs with your phone over Bluetooth, so it knows when you’re home and can switch to your account.',
    nb: 'Nå pares appen med telefonen din over Bluetooth, så den vet når du er hjemme og kan bytte til kontoen din.'
  },
  'setup.presence_open': {
    en: 'Open Settings, then Bluetooth, on your phone, and tap OK.',
    nb: 'Åpne Innstillinger og så Bluetooth på telefonen, og trykk OK.'
  },
  'setup.presence_pick': {
    en: 'Select your phone when it appears.',
    nb: 'Velg telefonen din når den dukker opp.'
  },
  'setup.return_to_phone': {
    en: 'Please return to the wizard on your phone.',
    nb: 'Gå tilbake til veiviseren på telefonen.'
  },
  'setup.start': { en: 'Start', nb: 'Start' },
  'setup.complete': { en: 'Setup complete', nb: 'Oppsettet er ferdig' },
  'setup.restart': {
    en: 'The app will restart when you tap Done.',
    nb: 'Appen starter på nytt når du trykker på Ferdig.'
  },

  // The phone's half of the setup wizard (web/src/wizard/), which countdown-server serves to the owner's phone: the
  // same steps as the kiosk shows beside it, in the words of the pages it had there ("the touchscreen", "this phone"), kept as they were. `code` picks what
  // a postcode is called: a ZIP code (zip) in the US, a postcode anywhere else.
  'wizard.title': { en: 'Setting up', nb: 'Setter opp' },
  'wizard.wait': { en: 'One moment…', nb: 'Et øyeblikk …' },
  'wizard.offline': {
    en: 'Waiting for the touchscreen. Check that it is switched on and online.',
    nb: 'Venter på berøringsskjermen. Sjekk at den er slått på og koblet til nettet.'
  },
  'wizard.failed': { en: 'Something went wrong there. Try again?', nb: 'Noe gikk galt der. Vil du prøve igjen?' },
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
  }
} as const satisfies Record<string, Readonly<Record<Language, string>>>;

/** An id STRINGS has: any other is a compile error. */
export type StringId = keyof typeof STRINGS;
