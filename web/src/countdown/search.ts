// Stop search for the Dashboard settings: countdown-server's GET /api/stops/search (TfL, Entur, the MTA and LA Metro),
// with the device secret. A build that sets VITE_COUNTDOWN_CONFIG=mock searches countdown-api's example answer instead. The config keeps only a stop's source and id, so the kiosk keeps the
// name and line under it of each stop it adds, to show in the list, and learns the names of stops added elsewhere (the
// settings site) from the stops' departures.

import type { DepartureStop, StopSearchResult } from 'countdown-api';
import { getArrivals, searchStops as searchStopsRoute } from '../../../vendor/countdown-api/src/countdown_api/client';
import type { Client, Result } from '../../../vendor/countdown-api/src/countdown_api/client';
import { placeName } from '../dashboard/arrivals';
import { serverClient } from './config';

// Each stop's name, line under it, (a London bus stop's) letter and (a New York station's) lines. A new key, not maxmix.stopNames: those were kept
// before the letter was, with "Stop K" written in the line instead, so the kiosk learns its stops again.
const STOP_NAMES_KEY = 'maxmix.savedStops';

/** One thing a search found, as the search dialog lists it, and what picking it saves. */
export interface SearchResult<V = unknown> {
  /** Tells it apart from the other results. */
  key: string;
  name: string;
  /** The line under it: what stops there. */
  detail: string;
  /** A London bus stop's letter ("K"), shown in a red disc by its name as on the stop's flag. */
  letter?: string;
  /** A New York subway station's lines ("1", "2", "3"), shown as bullets by its name in the saved stops. */
  lines?: string[];
  /** A platform of the station before it, listed under it. */
  indent: boolean;
  value: V;
}

export type StopResult = SearchResult<DepartureStop>;

/** The search couldn't be made: the kiosk isn't registered, or the server refused or couldn't be reached. */
export class SearchFailed extends Error {
  constructor() {
    super('Search failed');
    this.name = 'SearchFailed';
  }
}

function stopKey(stop: DepartureStop): string {
  return `${stop.source}:${stop.id}`;
}

/** A London bus stop's letter, which its flag shows in a red disc; nothing for any other stop. */
function flagLetter(source: DepartureStop['source'], mode: string, letter: string | null | undefined) {
  return source === 'tfl' && mode === 'bus' && letter ? letter : undefined;
}

function detailOf(result: StopSearchResult, letter: string | undefined): string {
  // The letter shows in its disc, so the line under it is just the routes, not the server's "Stop K • 12, 35".
  return letter ? result.lines.join(', ') : result.subtitle;
}

function fromStop(result: StopSearchResult): StopResult {
  const letter = flagLetter(result.source, result.mode, result.letter);
  return {
    key: stopKey(result.value),
    name: result.name,
    detail: detailOf(result, letter),
    ...(letter && { letter }),
    ...(result.source === 'mta' && result.lines.length > 0 && { lines: result.lines }),
    indent: result.indent,
    value: result.value
  };
}

interface MockAnswers {
  stops: StopSearchResult[];
}

/** countdown-api's example answer to one of the searches, for a build that mocks the server. */
async function mockAnswer<K extends keyof MockAnswers>(search: K): Promise<MockAnswers[K]> {
  const fixture = await import('../../../vendor/countdown-api/src/countdown_api/fixtures/search.json');
  return (fixture.default as unknown as MockAnswers)[search];
}

/** Asks one of the search routes with the device secret. Rejects with SearchFailed when it can't search. */
async function ask<T>(route: (client: Client, query: { q: string }) => Promise<Result<T[]>>, query: string) {
  const client = serverClient();
  if (!client) throw new SearchFailed();
  const answer = await route(client, { q: query }).catch(() => null);
  if (!answer?.data) throw new SearchFailed();
  return answer.data;
}

/** Stations and stops whose name has the words typed, best first. Rejects with SearchFailed when it can't search. */
export async function searchStops(query: string): Promise<StopResult[]> {
  const mock = import.meta.env.VITE_COUNTDOWN_CONFIG === 'mock';
  const found = mock ? await mockAnswer('stops') : await ask(searchStopsRoute, query);
  return found.map(result => fromStop(result));
}

type StopNames = Record<string, { name: string; detail: string; letter?: string; lines?: string[] }>;

function storedStopNames(): StopNames {
  try {
    const stored = localStorage.getItem(STOP_NAMES_KEY);
    return stored ? (JSON.parse(stored) as StopNames) : {};
  } catch {
    return {};
  }
}

/** Keeps a stop's name, the line under it and its letter or lines, as the search found it, for the departures list. */
export function rememberStop(result: StopResult): void {
  try {
    const names = storedStopNames();
    names[result.key] = {
      name: result.name,
      detail: result.detail,
      ...(result.letter && { letter: result.letter }),
      ...(result.lines && { lines: result.lines })
    };
    localStorage.setItem(STOP_NAMES_KEY, JSON.stringify(names));
  } catch {
    // Storage is unavailable: the stop shows its id instead.
  }
}

/** Each source as the departures list names it. */
const SOURCE_NAMES: Record<DepartureStop['source'], string> = {
  tfl: 'TfL',
  entur: 'Entur',
  mta: 'MTA',
  lametro: 'LA Metro'
};

/**
 * A saved stop's name, the line under it, (a London bus stop's) letter and (a New York station's) lines, when this kiosk
 * added it or learnt its name; otherwise its id stands in for the name. The name is without the kind of station
 * ("Kennington", not "Kennington Underground Station"), as the search lists it.
 */
export function describeStop(stop: DepartureStop): {
  name: string;
  detail: string;
  letter?: string;
  lines?: string[];
} {
  const source = SOURCE_NAMES[stop.source];
  const known = storedStopNames()[stopKey(stop)];
  if (!known) return { name: stop.id, detail: source };
  // The bullets say what the line under a New York station would ("Subway • 1, 2, 3").
  if (known.lines) return { name: placeName(known.name), detail: source, lines: known.lines };
  return {
    name: placeName(known.name),
    detail: known.detail ? `${known.detail} · ${source}` : source,
    ...(known.letter && { letter: known.letter })
  };
}

/**
 * Keeps the lines of the New York stations among `stops` that this kiosk has only a name for, as the stop search by that
 * name has them (their departures name only the trains due). Answers whether it learnt any.
 */
async function learnStationLines(stops: readonly DepartureStop[]): Promise<boolean> {
  const known = storedStopNames();
  const lacking = new Map<string, string>();
  for (const stop of stops) {
    const kept = known[stopKey(stop)];
    if (kept && !kept.lines && stop.source === 'mta') lacking.set(stopKey(stop), kept.name);
  }
  // Stations that share a name come from one search.
  const names = [...new Set(lacking.values())];
  const answers = await Promise.all(names.map(name => searchStops(name).catch(() => [])));
  const found = answers.flat().filter(result => result.lines && lacking.has(result.key));
  for (const result of found) rememberStop(result);
  return found.length > 0;
}

/**
 * Keeps the names of the device's stops that this kiosk has no name for (ones added on the settings site), as their
 * departures on countdown-server name them, and the lines of its New York stations. Answers whether it learnt any.
 * Nothing is asked in a mock build, or when the kiosk isn't registered; a failed ask learns nothing.
 */
export async function learnStopNames(): Promise<boolean> {
  if (import.meta.env.VITE_COUNTDOWN_CONFIG === 'mock') return false;
  const client = serverClient();
  if (!client) return false;
  const answer = await getArrivals(client).catch(() => null);
  if (!answer?.data) return false;
  const known = storedStopNames();
  let learnt = false;
  for (const stop of answer.data.stops) {
    const key = stopKey(stop);
    if (!stop.departures || Object.hasOwn(known, key)) continue;
    const letter = flagLetter(stop.source, stop.departures.mode, stop.departures.stop_letter);
    rememberStop({
      key,
      name: stop.departures.name,
      detail: '',
      ...(letter && { letter }),
      indent: false,
      value: stop
    });
    learnt = true;
  }
  return (await learnStationLines(answer.data.stops)) || learnt;
}
