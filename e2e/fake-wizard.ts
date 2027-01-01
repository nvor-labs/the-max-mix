// What countdown-server answers the phone's half of the setup wizard (web/src/wizard/api.ts), for the browser tests
// (fake-phone.ts) and the wizard's unit and visual tests: the contract's own examples of those routes (countdown-api's
// fixtures setup_wizard.json and locate.json), so the fakes answer in the shapes the server does. The postcodes near a
// phone in Walworth, and the stops near a London postcode, a New York ZIP code and a Los Angeles one.
import locateJson from '../vendor/countdown-api/src/countdown_api/fixtures/locate.json' with { type: 'json' };
import wizardJson from '../vendor/countdown-api/src/countdown_api/fixtures/setup_wizard.json' with { type: 'json' };
import type {
  NearbyPostcode,
  NearPostcodesRequest,
  SetupError,
  SetupLocated,
  SetupPostcodeAnswer,
  SetupSaved,
  SetupSaveRequest,
  SetupSpotifyTarget,
  SetupWizardStatus
} from '../vendor/countdown-api/src/countdown_api/store.d.ts';

/** A refusal, with the status it comes with. */
interface Refusal {
  status: number;
  body: SetupError;
}

// The examples are JSON, whose words (a stop's `source`, a postcode's `country`) TypeScript reads as any text.
const wizard = wizardJson as unknown as {
  device_id: string;
  wizard_ready: SetupWizardStatus & { url: string };
  spotify_target: SetupSpotifyTarget;
  spotify_target_with_email: SetupSpotifyTarget;
  spotify_waiting: SetupSpotifyTarget;
  located: SetupLocated;
  london_stops: SetupPostcodeAnswer;
  new_york_stops: SetupPostcodeAnswer;
  los_angeles_stops: SetupPostcodeAnswer;
  saved_at_once: SetupPostcodeAnswer & { saved: SetupSaved };
  save_request: SetupSaveRequest;
  saved: SetupSaved;
  position_saved: SetupSaved;
  errors: Record<SetupError['error'], Refusal>;
};
const locate = locateJson as unknown as {
  near_postcodes_request: Required<NearPostcodesRequest>;
  near_postcodes: NearbyPostcode[];
};

/** The touchscreen the wizard is opened for. */
export const WIZARD_DEVICE = wizard.device_id;

/** The wizard's address on the settings site for it, as GET …/setup/wizard answers once its bundle is there. */
export const WIZARD_PATH = wizard.wizard_ready.url;

/** POST …/spotify: somewhere to go, the same with the owner's email, and nowhere yet. */
export const SPOTIFY_TARGET = wizard.spotify_target;
export const SPOTIFY_TARGET_WITH_EMAIL = wizard.spotify_target_with_email;
export const SPOTIFY_WAITING = wizard.spotify_waiting;

/** Where the phone is: Walworth, London. */
export const WALWORTH = locate.near_postcodes_request;

/** Where the phone there found itself, as the location step's postcode and save carry it: without the accuracy. */
export const PHONE_POSITION = { latitude: WALWORTH.latitude, longitude: WALWORTH.longitude };

/** GET …/location for a touchscreen there. */
export const LOCATED = wizard.located;

/** POST …/location/near there: the nearest first, which the wizard offers as its best guess. */
export const POSTCODES_NEAR = locate.near_postcodes;

/** POST …/location/postcode for SE17 2PU: Tube stations, and London's bus stops with their letters. */
export const LONDON_STOPS = wizard.london_stops;

/** For 10036: New York's subway, and no bus stop. */
export const NEW_YORK_STOPS = wizard.new_york_stops;

/** For 90017: LA Metro's rail lines, and a bus stop of its, with the way the buses go for a letter. */
export const LOS_ANGELES_STOPS = wizard.los_angeles_stops;

/** For a Norwegian postcode with no stop near, which is saved there and then. */
export const SAVED_AT_ONCE = wizard.saved_at_once;

/**
 * What POST …/location/save takes for the London postcode, picked from those near the phone, with two of its stops
 * ticked, and what it answers.
 */
export const SAVE_REQUEST = wizard.save_request;
export const SAVED = wizard.saved;

/** POST …/location/save's answer for the London postcode with `stopCount` stops ticked. */
export const savedLocation = (stopCount: number): SetupSaved => ({ ...wizard.saved, stop_count: stopCount });

/** POST …/location/position's answer there, which has no stops. */
export const POSITION_SAVED = wizard.position_saved;

/** The refusals, each with the status it comes with. */
export const REFUSALS = wizard.errors;
