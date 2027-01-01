// The stops near a kiosk that Claude sets up, for her to offer (countdown-api's SetupStops): roughly where it is, and
// never the position or the whole of a UK postcode.
import type { DepartureStop, SetupStops } from 'countdown-api';
import { getSetupStops, saveSetupStops } from '../../../vendor/countdown-api/src/countdown_api/client';
import { serverClient } from './config';

/** How long the server has to answer: it asks the stops' own sources as it does. */
const STOPS_MS = 15_000;

/** The stops near the kiosk, or null when they can't be had now: it has no location, or the server can't be reached. */
export async function stopsNearby(): Promise<SetupStops | null> {
  const client = serverClient();
  if (!client) return null;
  try {
    const { data } = await getSetupStops(client, { signal: AbortSignal.timeout(STOPS_MS) });
    return data ?? null;
  } catch {
    return null;
  }
}

/** Saves the stops whose departures the kiosk shows; whether the server took them. */
export async function saveStops(stops: DepartureStop[]): Promise<boolean> {
  const client = serverClient();
  if (!client) return false;
  try {
    const { response } = await saveSetupStops(client, { stops }, { signal: AbortSignal.timeout(STOPS_MS) });
    return response.ok;
  } catch {
    return false;
  }
}
