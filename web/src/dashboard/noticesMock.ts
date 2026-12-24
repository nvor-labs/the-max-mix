// cspell:ignore GZZLUEAC
// Made-up notices, for a build that sets VITE_COUNTDOWN_CONFIG=mock.

import type { DeviceNotices } from 'countdown-api';
import { DAY, HOUR, zoneDay } from './noticesShared';

/** Made-up notice sources for a build that mocks countdown-server, timed from now. */
export function mockDeviceNotices(now: Date): DeviceNotices {
  const at = (hours: number) => new Date(now.getTime() + hours * HOUR).toISOString();
  const delays =
    'NORTHERN LINE: Severe delays between Morden and Kennington while we fix a signal failure at Clapham Common. ' +
    'GOOD SERVICE on the rest of the line.';
  const lines = [
    {
      id: 'northern',
      name: 'Northern',
      modeName: 'tube',
      lineStatuses: [{ statusSeverityDescription: 'Severe Delays', reason: delays }]
    },
    {
      id: 'victoria',
      name: 'Victoria',
      modeName: 'tube',
      lineStatuses: [
        {
          statusSeverityDescription: 'Part Closure',
          reason:
            'VICTORIA LINE: No service between Euston and Walthamstow Central while we carry out track renewal ' +
            'works. Replacement buses operate.',
          validityPeriods: [{ fromDate: at(-24), toDate: at(48) }]
        }
      ]
    }
  ];
  // The Northern line's reason as a model shortened it; the Victoria line's hasn't been, so its first sentence is said.
  const shorts = [
    {
      text: delays,
      title: 'Delays, Morden to Kennington',
      summary: 'Morden to Kennington, signal failure at Clapham Common'
    }
  ];
  const tomorrow = zoneDay(now.getTime() + DAY, 'Europe/London');
  return {
    postcode: 'SE17 3LL',
    country: 'GB',
    tfl_stops: [
      {
        stop_id: '940GZZLUEAC',
        lines: { fetched_at: now.toISOString(), stop_id: '940GZZLUEAC', lines: lines as never[], shorts },
        stations: null
      }
    ],
    tfl_roads: null,
    met_office: {
      fetched_at: now.toISOString(),
      postcode: 'SE17 3LL',
      region: 'se',
      items: [
        {
          title: 'Yellow warning of rain affecting London & South East England',
          description: 'Heavy and persistent rain may lead to some flooding and travel disruption.',
          link: '',
          pub_date: ''
        }
      ]
    },
    bank_holidays: null,
    floods: null,
    metalerts: null,
    // Paper and plastic are both recycling on a UK board, said once.
    bins: {
      fetched_at: now.toISOString(),
      found: true,
      provider: 'London Borough of Southwark',
      collections: [
        { fraction: 'paper', dates: [tomorrow] },
        { fraction: 'bio', dates: [tomorrow] },
        { fraction: 'residualWaste', dates: [tomorrow] },
        { fraction: 'reusableMaterials', dates: [tomorrow] }
      ]
    },
    nws: null,
    mta_alerts: null,
    mta_network: null,
    // The notice board has notices, so the Tube status panel doesn't show.
    tfl_network: null,
    entur_stops: [],
    parcels: {
      fetched_at: now.toISOString(),
      parcels: [
        {
          description: 'Running shoes',
          carrier: 'DHL',
          tracking_number: 'JD0000000000000001',
          status: 'out_for_delivery',
          expected_date: null,
          updated_at: at(-2)
        }
      ]
    }
  };
}
