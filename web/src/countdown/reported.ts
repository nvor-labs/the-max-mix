// What of a health report is sent as soon as it changes (health.ts), and what waits for the timer. A state is something
// that happened: a version, what the app is doing, a weak power supply. A ticking value moves all the time, so a change
// of it is no news. Both go in every report.

import type { KioskHealthReport, KioskStatus, KioskVitals } from 'countdown-api';

type Kind = 'state' | 'ticking';

/** The one place which says what is reported at once. A new field in the contract doesn't compile until it's here. */
export const STATUS_KINDS: Record<keyof KioskStatus, Kind> = {
  spotify_signed_in: 'state',
  player_ready: 'state',
  player_active: 'state',
  active_device: 'state',
  playing: 'state',
  sonos_group: 'state',
  screen: 'state',
  tailscale: 'state',
  problem: 'state'
};

export const VITALS_KINDS: Record<keyof KioskVitals, Kind> = {
  cpu_temp_c: 'ticking',
  cpu_percent: 'ticking',
  throttled: 'ticking',
  under_voltage: 'state',
  uptime_s: 'ticking',
  disk_free_mb: 'ticking',
  memory_available_mb: 'ticking',
  memory_total_mb: 'ticking',
  wifi_rssi_dbm: 'ticking'
};

export const REPORT_KINDS: Record<Exclude<keyof KioskHealthReport, 'status' | 'vitals'>, Kind> = {
  version: 'state',
  update_failure: 'ticking',
  errors: 'ticking',
  serial: 'ticking',
  tailscale_node_id: 'ticking',
  tailscale_name: 'ticking',
  registry_device_id: 'ticking'
};

/** Only the values which are state. One that is left out is not known. */
export interface ReportedState {
  version?: string;
  status?: Partial<KioskStatus>;
  vitals?: Partial<Pick<KioskVitals, 'under_voltage'>>;
}

/** The names of the fields that are state. */
const stateNames = (kinds: Record<string, Kind>) => Object.keys(kinds).filter(name => kinds[name] === 'state');

/** The values among `values` which are state, in the order of the kinds. */
function statesIn(kinds: Record<string, Kind>, values: object): Record<string, unknown> {
  const all = values as Record<string, unknown>;
  return Object.fromEntries(
    stateNames(kinds)
      .filter(name => all[name] !== undefined)
      .map(name => [name, all[name]])
  );
}

export function stateOf(report: KioskHealthReport): ReportedState {
  const { status, vitals } = report;
  return {
    ...statesIn(REPORT_KINDS, report),
    ...(status && { status: statesIn(STATUS_KINDS, status) }),
    ...(vitals && { vitals: statesIn(VITALS_KINDS, vitals) })
  };
}

/** Whether a value that is known differs from the one taken. A null here is a value: no device, no problem. */
function differs(kinds: Record<string, Kind>, now: object, taken: object): boolean {
  const before = taken as Record<string, unknown>;
  return Object.entries(statesIn(kinds, now)).some(([name, value]) => value !== before[name]);
}

/** Whether `now` says something that countdown-server doesn't have: always, while it has taken nothing. */
export function isNews(now: ReportedState, taken: ReportedState | null): boolean {
  if (taken === null) return true;
  // Vitals are null when they couldn't be read, which is not a change.
  const vitals = Object.fromEntries(Object.entries(now.vitals ?? {}).filter(([, value]) => value !== null));
  return (
    differs(REPORT_KINDS, now, taken) ||
    differs(STATUS_KINDS, now.status ?? {}, taken.status ?? {}) ||
    differs(VITALS_KINDS, vitals, taken.vitals ?? {})
  );
}
