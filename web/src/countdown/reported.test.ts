import type { KioskHealthReport, KioskStatus, KioskVitals } from 'countdown-api';
import { describe, expect, it } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/kiosk_health.json';
import { isNews, REPORT_KINDS, STATUS_KINDS, stateOf, VITALS_KINDS } from './reported';

/** The contract's example of a report with everything but a failure. */
const REPORT = fixture.status_report as KioskHealthReport & { status: KioskStatus; vitals: KioskVitals };
const { status: STATUS, vitals: VITALS } = REPORT;
const names = (values: object) => Object.keys(values).toSorted((a, b) => a.localeCompare(b));

describe('the kinds', () => {
  it('has a kind for every field of the contract', () => {
    const top = Object.keys({ ...fixture.report, ...REPORT }).filter(key => key !== 'status' && key !== 'vitals');
    expect(Object.keys(REPORT_KINDS)).toEqual(expect.arrayContaining(top));
    expect(names(STATUS_KINDS)).toEqual(names(STATUS));
    expect(names(VITALS_KINDS)).toEqual(names(VITALS));
  });
});

describe('stateOf', () => {
  it('keeps the values which are state, and no ticking one', () => {
    expect(stateOf(REPORT)).toEqual({ version: REPORT.version, status: STATUS, vitals: { under_voltage: true } });
    expect(stateOf({ version: 'v1', update_failure: null })).toEqual({ version: 'v1' });
  });
});

describe('isNews', () => {
  const taken = stateOf(REPORT);

  it('is news before anything was taken', () => {
    expect(isNews(taken, null)).toBe(true);
  });

  it('is news when the version, the status or the power supply differs', () => {
    expect(isNews(taken, taken)).toBe(false);
    expect(isNews({ ...taken, version: 'v2' }, taken)).toBe(true);
    expect(isNews({ ...taken, status: { ...STATUS, active_device: null } }, taken)).toBe(true);
    expect(isNews({ ...taken, status: { ...STATUS, tailscale: 'off' } }, taken)).toBe(true);
    expect(isNews({ ...taken, vitals: { under_voltage: false } }, taken)).toBe(true);
    expect(isNews(taken, { version: REPORT.version })).toBe(true);
  });

  it('is no news for a ticking value, however much it moves', () => {
    const vitals = {
      ...VITALS,
      cpu_percent: 100,
      cpu_temp_c: 85,
      throttled: true,
      uptime_s: 1,
      disk_free_mb: 0,
      memory_available_mb: 1,
      memory_total_mb: 1,
      wifi_rssi_dbm: -90
    };
    expect(isNews(stateOf({ ...REPORT, vitals, errors: [], serial: 'another' }), taken)).toBe(false);
  });

  it('is no news when a value is not known', () => {
    expect(isNews({}, taken)).toBe(false);
    expect(isNews({ vitals: { under_voltage: null } }, taken)).toBe(false);
    const app = Object.fromEntries(Object.entries(STATUS).filter(([name]) => name !== 'tailscale'));
    expect(isNews({ status: app }, taken)).toBe(false);
  });
});
