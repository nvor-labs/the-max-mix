import { describe, expect, it } from 'vitest';
import type { DeviceWeather } from 'countdown-api';
import { translate } from '../i18n/translate';
import { conditionFor, skyFor, toWeather, wholeDegrees } from './weatherViews';

// Tuesday 17 November 2026, 09:20 in London (UTC, so the place's local time is UTC too).
const NOW = new Date('2026-11-17T09:20:00Z');
const DAYS = ['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23'];

interface Options {
  /** Local "YYYY-MM-DDTHH" to a weather code; partly cloudy otherwise. */
  codes?: Record<string, number>;
  /** Each day's code, by date; partly cloudy otherwise. */
  dayCodes?: Record<string, number>;
  offsetSeconds?: number;
}

/** A week of Open-Meteo forecast as countdown-server stores it: 8 at night, 12 by day, sunrise 07:00, sunset 16:00. */
function answer({ codes = {}, dayCodes = {}, offsetSeconds = 0 }: Options = {}): DeviceWeather {
  const time = DAYS.flatMap(day =>
    Array.from({ length: 24 }, (_, hour) => `${day}T${String(hour).padStart(2, '0')}:00`)
  );
  return {
    location: 'London',
    key: 'london-gb-2643743',
    background: null,
    forecast: {
      fetched_at: '2026-11-17T09:15:00Z',
      location: 'London',
      forecast: {
        utc_offset_seconds: offsetSeconds,
        current: { time: '2026-11-17T09:15', temperature: 9.4, weather_code: 2, is_day: true },
        hourly: {
          time,
          temperature: time.map(t => (Number(t.slice(11, 13)) >= 7 && Number(t.slice(11, 13)) < 18 ? 12 : 8)),
          weather_code: time.map(t => codes[t.slice(0, 13)] ?? 2)
        },
        daily: {
          time: DAYS,
          temperature_max: DAYS.map((_, index) => 12 + index),
          temperature_min: DAYS.map(() => 5),
          weather_code: DAYS.map(day => dayCodes[day] ?? 2),
          sunrise: DAYS.map(day => `${day}T07:00`),
          sunset: DAYS.map(day => `${day}T16:00`)
        }
      }
    }
  } as unknown as DeviceWeather;
}

describe('toWeather', () => {
  it('rotates Now and Tomorrow, each with its own temperature', () => {
    const weather = toWeather(answer(), NOW);

    expect(weather?.views.map(view => [view.period, view.temperature, view.sky, view.condition])).toEqual([
      ['now', 9, 'partly-cloudy', 'Partly cloudy'],
      ['tomorrow', 13, 'partly-cloudy', 'Partly cloudy']
    ]);
  });

  it('gives every temperature in Fahrenheit when asked, as the US reads them', () => {
    const celsius = toWeather(answer(), NOW);
    const fahrenheit = toWeather(answer(), NOW, 'en', 'fahrenheit');
    const temperatures = (weather: typeof celsius) => [
      ...(weather?.views ?? []).flatMap(view => [
        view.temperature,
        ...(view.hours ?? []).map(hour => hour.temperature)
      ]),
      ...(weather?.days ?? []).flatMap(day => [day.low, day.high])
    ];
    // Each within a degree of its whole Celsius converted: converted from the forecast's own, it can differ by one.
    const converted = temperatures(celsius).map(degrees => degrees * 1.8 + 32);
    expect(temperatures(fahrenheit)).toHaveLength(converted.length);
    for (const [index, degrees] of temperatures(fahrenheit).entries()) {
      expect(Math.abs(degrees - (converted[index] ?? 0))).toBeLessThanOrEqual(1);
    }
    expect(fahrenheit?.views[1]?.temperature).toBe(55);
  });

  it('converts before it rounds, so a temperature is never a degree out', () => {
    expect([wholeDegrees(-40, 'fahrenheit'), wholeDegrees(0, 'fahrenheit'), wholeDegrees(20.4, 'fahrenheit')]).toEqual([
      -40, 32, 69
    ]);
    expect(wholeDegrees(20.4, 'celsius')).toBe(20);
  });

  it('gives Tomorrow its own sky and words, in Norwegian too', () => {
    const wet = answer({ dayCodes: { '2026-11-18': 80 } });

    expect(toWeather(wet, NOW)?.views[1]).toMatchObject({ sky: 'rain', condition: 'Showers' });
    expect(toWeather(answer(), NOW, 'nb')?.views[0]?.condition).toBe(translate('weather.partly_cloudy', 'nb'));
  });

  it("gives the next three even hours, in the place's offset, with day and night from sunrise and sunset", () => {
    const at = (utc: string) => toWeather(answer({ offsetSeconds: 3600 }), new Date(utc))?.views[0]?.hours;

    // 13:30 there: the trend starts at 14:00, and the sun sets at 16:00.
    expect(at('2026-11-17T12:30:00Z')).toEqual([
      { time: '2026-11-17T14:00:00+01:00', temperature: 12, sky: 'partly-cloudy', isDay: true },
      { time: '2026-11-17T16:00:00+01:00', temperature: 12, sky: 'partly-cloudy', isDay: false },
      { time: '2026-11-17T18:00:00+01:00', temperature: 8, sky: 'partly-cloudy', isDay: false }
    ]);
    // 23:30 there: midnight, 2am and 4am.
    expect(at('2026-11-17T22:30:00Z')?.map(hour => hour.time)).toEqual([
      '2026-11-18T00:00:00+01:00',
      '2026-11-18T02:00:00+01:00',
      '2026-11-18T04:00:00+01:00'
    ]);
  });

  it('writes an offset behind UTC, half hours included', () => {
    const time = (offsetSeconds: number) => toWeather(answer({ offsetSeconds }), NOW)?.views[0]?.hours?.[0]?.time;

    // 04:20 in New York and 05:50 in St John's.
    expect(time(-5 * 3600)).toBe('2026-11-17T06:00:00-05:00');
    expect(time(-3.5 * 3600)).toBe('2026-11-17T06:00:00-03:30');
  });

  it('takes 7am to 7pm as day when the forecast has no sunrise or sunset', () => {
    const sunless = answer();
    Object.assign((sunless.forecast?.forecast as unknown as { daily: object }).daily, { sunrise: null, sunset: null });
    const isDayAt = (utc: string) => toWeather(sunless, new Date(utc))?.views[0]?.hours?.map(hour => hour.isDay);

    expect(isDayAt('2026-11-17T04:30:00Z')).toEqual([false, true, true]); // 6am, 8am, 10am
    expect(isDayAt('2026-11-17T15:30:00Z')).toEqual([true, true, false]); // 4pm, 6pm, 8pm
  });

  it('gives Tomorrow its own trend: its morning, midday and evening', () => {
    const tomorrow = toWeather(answer({ codes: { '2026-11-18T13': 61 } }), NOW)?.views[1];

    expect(tomorrow?.hours).toEqual([
      { time: '2026-11-18T08:00:00Z', temperature: 12, sky: 'partly-cloudy', isDay: true },
      { time: '2026-11-18T13:00:00Z', temperature: 12, sky: 'rain', isDay: true },
      { time: '2026-11-18T18:00:00Z', temperature: 8, sky: 'partly-cloudy', isDay: false }
    ]);
  });

  it('gives the five days after today, each with its high, low and sky', () => {
    const days = toWeather(answer({ dayCodes: { '2026-11-20': 61 } }), NOW)?.days;

    expect(days).toEqual([
      { date: '2026-11-18', high: 13, low: 5, sky: 'partly-cloudy' },
      { date: '2026-11-19', high: 14, low: 5, sky: 'partly-cloudy' },
      { date: '2026-11-20', high: 15, low: 5, sky: 'rain' },
      { date: '2026-11-21', high: 16, low: 5, sky: 'partly-cloudy' },
      { date: '2026-11-22', high: 17, low: 5, sky: 'partly-cloudy' }
    ]);
  });

  it("draws Now's sky by day or night from sunrise and sunset", () => {
    const morning = toWeather(answer(), NOW)?.views;
    const evening = toWeather(answer(), new Date('2026-11-17T19:00:00Z'))?.views;

    expect(morning?.[0]?.isDay).toBe(true);
    expect(evening?.[0]?.isDay).toBe(false);
  });

  it('is null without a forecast, or with one missing what it reads', () => {
    const broken = answer();
    Object.assign(broken.forecast?.forecast as unknown as { hourly: object }, { hourly: {} });

    expect(toWeather({ ...answer(), forecast: null }, NOW)).toBeNull();
    expect(toWeather(null, NOW)).toBeNull();
    expect(toWeather(broken, NOW)).toBeNull();
  });
});

describe('skyFor and conditionFor', () => {
  it('draws each WMO code', () => {
    expect([0, 1, 2, 3, 45, 53, 61, 73, 81, 86, 96].map(code => skyFor(code))).toEqual([
      'clear',
      'clear',
      'partly-cloudy',
      'cloudy',
      'fog',
      'drizzle',
      'rain',
      'snow',
      'rain',
      'snow',
      'thunder'
    ]);
    expect([0, 1, 3, 48, 55, 61, 63, 65, 66, 75, 85, 99].map(code => conditionFor(code))).toEqual([
      'Clear',
      'Mostly clear',
      'Cloudy',
      'Fog',
      'Drizzle',
      'Light rain',
      'Rain',
      'Heavy rain',
      'Light rain',
      'Snow',
      'Snow showers',
      'Thunderstorms'
    ]);
  });
});
