// The props of each Dashboard component in the redesign (the static page in public/dashboard-mockup): tab bar, weather
// block, hourly trend, notice board and the stops' departure boards. They are the contract between the components and the
// data layer, which maps countdown-server's answers (countdown-api's shapes) to them, so a component never reads the
// server's shapes and the data layer never knows how a component draws.
//
// Times are ISO strings as the server sends them, and each component that counts down or says how long ago is given
// `now`, so a fixture can drive the board with a simulated clock and a test can freeze it.

/** @public The tabs, in the order the tab bar shows them. */
export type TabId = 'spotify' | 'podcasts' | 'dashboard' | 'bikes' | 'messages' | 'lights' | 'settings';

/** @public */
export interface TabBarProps {
  active: TabId;
  onSelect: (tab: TabId) => void;
  /** The person signed in to Spotify, shown as their picture or else their initial; null with nobody signed in. */
  person: { name: string; pictureUrl: string | null } | null;
  /** Opens search; null hides the button. */
  onSearch: (() => void) | null;
  /** For the clock, which the bar formats in `clockFormat`. */
  now: Date;
  clockFormat: '12h' | '24h';
  /** Makes the person's picture open the person switcher, which calls this with whoever is picked. */
  onSwitchPerson?: ((spotifyId: string) => void) | null;
  /** Called once the clock has been held for two seconds (the debug console). */
  onClockHold?: (() => void) | null;
  /** Whether the kiosk has the Podcasts tab (its owner has NRK linked); without it there is no such tab. */
  hasPodcasts?: boolean;
  /** Whether the kiosk has lights to switch, which the Lights tab is for; without any there is no such tab. */
  hasLights?: boolean;
  /** Whether the kiosk has the Bikes tab (countdown-server has bikes for its position); without it there is no such tab. */
  hasBikes?: boolean;
  /** Whether the kiosk has the Messages tab (countdown-server has clips for it); without it there is no such tab. */
  hasMessages?: boolean;
  /** How many messages haven't been played, as a badge on the Messages tab; none at 0. */
  unreadMessages?: number;
  /** The song playing, in a card hanging under the Spotify tab; null (or left out) hides it. */
  nowPlaying?: NowPlayingProps | null;
}

/** @public The song the card under the clock shows, and its controls. */
export interface NowPlayingProps {
  title: string;
  /** Every artist, comma separated. */
  artist: string;
  /** The album's cover, or null for none. */
  artUrl: string | null;
  isPlaying: boolean;
  /** How far through the song, from 0 to 1. */
  progress: number;
  /** False while the player can't take commands: the buttons are disabled. */
  controlsEnabled: boolean;
  onPlayPause: () => unknown;
  onNext: () => unknown;
}

/** @public The kinds of weather drawn, each with its own icon (by day and by night where they differ). */
export type Sky = 'clear' | 'partly-cloudy' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'thunder';

/** @public The periods the weather block rotates through, Now first. */
export type WeatherPeriod = 'now' | 'tomorrow';

/** @public One view of the weather block. */
export interface WeatherView {
  period: WeatherPeriod;
  /** Whole degrees, Celsius or (in the US) Fahrenheit: now's temperature; tomorrow's high. */
  temperature: number;
  sky: Sky;
  /** Whether its sky is drawn by day (a sun) or by night (a moon); by day when left out. */
  isDay?: boolean;
  /** "Partly cloudy". */
  condition: string;
  /** The trend under it, soonest first: Now's next three even hours, Tomorrow's 08:00, 13:00 and 18:00. */
  hours?: HourForecast[];
}

/** @public */
export interface WeatherBlockProps {
  /** The views to rotate through, Now first; a period with no forecast is left out. */
  views: WeatherView[];
}

/** @public The days after today, under the weather while the rail has room for them. */
export interface OutlookProps {
  /** Tomorrow first; empty with no forecast. */
  days: DayForecast[];
}

/** @public One hour of the hourly trend. */
export interface HourForecast {
  /** The start of the hour, as an ISO time in the place's offset. */
  time: string;
  /** Whole degrees, Celsius or (in the US) Fahrenheit. */
  temperature: number;
  sky: Sky;
  isDay: boolean;
}

/** @public One day of the outlook under the weather. */
export interface DayForecast {
  /** The place's date, "2026-11-20". */
  date: string;
  /** Whole degrees, Celsius or (in the US) Fahrenheit. */
  high: number;
  low: number;
  sky: Sky;
}

/** @public How the hourly trend under each weather view is drawn. */
export interface HourlyTrendProps {
  /** True once the feed has dropped and the Dashboard is showing its last data. */
  stale: boolean;
  clockFormat: '12h' | '24h';
}

/** @public What a notice is about, which picks its icon. */
export type NoticeKind =
  'weather-warning' | 'delays' | 'closure' | 'planned-works' | 'road-works' | 'bank-holiday' | 'bins' | 'parcel';

/**
 * @public How much a notice matters, which picks its icon's colour: severe red (weather warnings, closures and
 * suspensions in force), disruption amber (delays), planned and info blue, everyday white (bins, parcels). A closure is
 * never less than disruption.
 */
export type NoticeSeverity = 'severe' | 'disruption' | 'planned' | 'info' | 'everyday';

/** One of the things a notice is about: a parcel's name, with its carrier on a line under it. */
export interface NoticeEntry {
  /** Unique within its notice: a parcel's carrier and tracking number. */
  id: string;
  title: string;
  line: string;
}

/** @public One row of the notice board. */
export interface NoticeItem {
  /** Stable across updates, so a row isn't redrawn (or faded in again) when nothing about it changed. */
  id: string;
  kind: NoticeKind;
  severity: NoticeSeverity;
  /** A few words: "Northern line: Delays". */
  title: string;
  /** One short line: "Minor delays due to a signal fault". */
  summary: string;
  /** The full text, opened by tapping the row; null when there is no more to say, and then the row has no chevron. */
  detail: string | null;
  /** What it's about one by one, listed instead of `detail` when the row is tapped (each parcel of a parcels notice). */
  items?: readonly NoticeEntry[];
  /** Whose lines its summary and detail name in brackets ("[B]"), drawn as their bullets: the MTA's. */
  network?: 'mta';
}

/** @public */
export interface NoticeBoardProps {
  /** Most urgent first. Rows have a fixed height; those that don't fit page through. */
  notices: NoticeItem[];
}

/** What every departure row has. */
interface DepartureBase {
  /**
   * TfL's vehicleId (a bus's registration, a train's set number): rows are keyed by it, so a row follows its vehicle
   * when predictions reorder. Unique within a board.
   */
  vehicleId: string;
  /**
   * Whether `vehicleId` is the source's own, so it follows one vehicle: absent where the source gives none (Entur, a
   * train TfL hasn't matched to a set) and the key only counts the departures of its line and destination.
   */
  tracked?: true;
  destination: string;
  /** When it is due, as an ISO time; the board counts down from `now`. */
  expectedAt: string;
}

/** @public One departure on a stop's board, a bus, tram or train: a stop serving several modes mixes them. */
export interface Departure extends DepartureBase {
  /** Its mode: bus, tube, metro, tram, rail, water..., which picks how its line is drawn. */
  mode: string;
  /** The line's name or number: "Northern", "12", "RE11". */
  line: string;
  /** TfL's line id ("northern", "bakerloo"), which picks a Tube line's colour. */
  lineId: string;
  /** Under the destination: "Platform 1 · Northbound", "Stop E", or null when there's nothing to say. */
  detail: string | null;
  /**
   * Its clock time ("05:42") when it is only the timetable's, with no live prediction (the first trains while the
   * Tube is shut): the board shows that, dimmed, instead of counting down. Absent for a live departure.
   */
  scheduledAt?: string;
}

/**
 * @public The network a stop belongs to, which heads its board with its mark (TfL's roundel, Ruter's hash, the MTA's logo for
 * New York's subway, a plain train or bus for LA Metro) and picks how its lines are drawn: TfL's Tube lines as lettered
 * squares in their colours and its buses as red route numbers; Norway's (Entur's) lines as route numbers coloured by
 * mode; the MTA's subway lines as round bullets in their trunk line's colour; LA Metro's rail lines as their letter in a
 * circle of the line's colour and its buses as plain route numbers.
 */
export type Network = 'tfl' | 'entur' | 'mta' | 'lametro';

/** @public A stop's board: its next departures, whatever their modes, soonest first. */
export interface StopBoardProps {
  network: Network;
  /** The stop, which heads the board ("Elephant & Castle"). */
  stopName: string;
  /** The letter on a bus stop's flag ("E"), shown by its name; null for a stop without one, or a hub of several. */
  stopLetter: string | null;
  /** The stop's own mode ("bus", "metro"), which picks LA Metro's mark: a bus for a bus stop, a train for a station. */
  stopMode?: string;
  /** Who the departures are from, for a network whose terms ask to be credited ("Data: LA Metro"); none for the rest. */
  credit?: string;
  /** Soonest first. The board shows the first four; the rest are waiting to move up. */
  departures: Departure[];
  now: Date;
  /** True once the feed has dropped and the board is showing its last departures. */
  stale: boolean;
  /** A row per route (mode, line and destination) with its next few times, rather than a row per departure. */
  groupByRoute?: boolean;
}

/**
 * @public How a line is running, which picks its status's colour: severe red (closures, suspensions, severe delays),
 * disruption amber (delays, a reduced service), quiet for good service and for a line closed for the night.
 */
export type LineHealth = 'good' | 'closed' | 'disruption' | 'severe';

/** @public One line of the Tube status panel. */
export interface LineStatusItem {
  /** TfL's line id ("northern"), or the subway line as its bullet writes it ("A", "SIR"), which picks its colour. */
  id: string;
  /** "Northern", "Elizabeth line"; the bullet's text for the subway. */
  name: string;
  /** "Good service", "Minor delays": the worst of the line's statuses in force now. */
  status: string;
  health: LineHealth;
}

/** @public The Tube status panel (or New York's subway status panel), under the notices. */
export interface TubeStatusProps {
  /** The Tube's (TfL's colours and Johnston) or New York's subway (the MTA's bullets and Helvetica). */
  network: 'tube' | 'subway';
  /** Every Tube line and the Elizabeth line, in TfL's order; or every subway line, in the MTA's. */
  lines: LineStatusItem[];
}

/** @public A line in an incident, signed the way its stop's board signs it (Ruter's route box in its mode's colour). */
export interface IncidentLine {
  /** Entur's line id ("RUT:Line:4"). */
  id: string;
  /** "4", "74", "VY190". */
  code: string;
  /** Entur's transport mode ("metro", "tram", "bus", "rail"), which picks the box's colour. */
  mode: string;
}

/** @public One incident on the lines serving a Norwegian kiosk's stops: the operator's words, and the lines they're about. */
export interface LineIncident {
  /** The text, which is what makes two of Entur's situations (one per line, the same words) one incident. */
  key: string;
  /** The operator's summary, in English where Entur has it ("The Metro will be closed from November 19.–22."). */
  text: string;
  /** Severe for the situations Entur marks severe, else a disruption. */
  health: Extract<LineHealth, 'disruption' | 'severe'>;
  /** Metro first, then tram, bus and rail, each by its code; empty for an incident at the stop itself. */
  lines: IncidentLine[];
}

/** @public The incidents panel, in the Tube status panel's place for a kiosk with Norwegian stops: problems only. */
export interface LineIncidentsProps {
  /** Worst first, then in the order Entur gave them; never empty (no incidents is no panel). */
  incidents: LineIncident[];
}

/** @public One stop's board along the bottom. */
export type DepartureBoardProps = { id: string } & StopBoardProps;

/** @public What a shared vehicle is (countdown-api's VehicleKind). */
export type BikeKind = 'bike' | 'ebike' | 'scooter' | 'cargo_bike' | 'moped' | 'other';

/** @public Where something is from home, in metres east and north (negative is west or south). */
export interface MetresFromHome {
  east: number;
  north: number;
}

/** @public A docking station on the bikes card: one renting something now. */
export interface BikeCardStation {
  /** Its system's id and its own, unique on the card. */
  key: string;
  name: string;
  /** What it has to rent now that isn't an e-bike: pedalled bikes, cargo bikes, scooters docked there. */
  bikes: number;
  /** The e-bikes it has to rent now. */
  ebikes: number;
}

/** @public The bikes card, after the stops' boards: the shared bikes and scooters near the kiosk. */
export interface BikesBoardProps {
  id: 'bikes';
  /** The three nearest stations with something to rent, nearest first; fewer where there aren't three. */
  stations: BikeCardStation[];
  /** The vehicles parked away from any station as one line, how many of each kind (most first) and the walk to the farthest; null with none. */
  dockless: { counts: { kind: BikeKind; count: number }[]; minutes: number } | null;
  now: Date;
  /** True once what it shows is older than the provider keeps it, the server having nothing newer. */
  stale: boolean;
  /** Opens the Bikes tab, which a tap anywhere on the card does; null (or left out), the card is only to look at. */
  onOpen?: (() => void) | null;
}

/** @public A place along the bottom shows a stop's board or the bikes card. */
export type BoardProps = DepartureBoardProps | BikesBoardProps;

/**
 * @public How a station's pin is coloured on the Bikes tab: plenty to rent (4 or more), a few (1 to 3), none (or it only
 * takes bikes back), or closed (neither renting nor taking back).
 */
export type BikeLevel = 'plenty' | 'few' | 'empty' | 'closed';

/** @public A place on the Bikes tab's map, in degrees. */
export interface LatLon {
  latitude: number;
  longitude: number;
}

/** @public A docking station's pin on the Bikes tab's map. */
export interface BikeTabStation extends LatLon {
  /** Its system's id and its own. */
  key: string;
  name: string;
  /** Everything it has to rent now (0 while it isn't renting). */
  count: number;
  /** The e-bikes among them. */
  ebikes: number;
  level: BikeLevel;
}

/** @public A vehicle parked away from any station: a dot on the Bikes tab's map, coloured by its kind. */
export interface BikeTabVehicle extends LatLon {
  /** Where it is, which tells it apart (GBFS gives a vehicle a new id each trip). */
  key: string;
  /** Its company's brand colours (bikes/brands.ts): the dot's fill and the ring round it. */
  fill: string;
  ring: string;
}

/** @public A company with vehicles parked round home, as the legend names it in its colours. */
export interface BikeTabBrand {
  /** Its system's id. */
  id: string;
  name: string;
  fill: string;
  ring: string;
  /** The URL of its brand's logo (bikes/brands.ts), shown in place of its name; null where there is none. */
  logo: string | null;
}

/** @public The Bikes tab: a map of the bikes and scooters round home. */
export interface BikesTabProps {
  /** Home, the position the provider looked round, which the map is centred on. */
  home: LatLon;
  stations: BikeTabStation[];
  vehicles: BikeTabVehicle[];
  /** The companies those vehicles are of, by name: the legend in the corner. */
  brands: BikeTabBrand[];
  /** What each system's terms ask to be credited with, or its name where they ask for nothing. */
  credits: string[];
  /** The nearest station that is closed altogether, named under the map; null with none. */
  closed: string | null;
  /** True once what it shows is older than the provider keeps it. */
  stale: boolean;
}
