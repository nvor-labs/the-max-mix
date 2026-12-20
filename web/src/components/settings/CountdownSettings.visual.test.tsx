import type { TouchscreenConfig } from 'countdown-api';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { DEVICE_CONFIGS } from '../../../../e2e/fake-countdown';
import { Tab } from '../../test/visual';
import { toThemeColour } from '../../utils/themeColour';
import SettingsPanel from '../SettingsPanel';

describe('CountdownSettings', () => {
  it('lists the stops of an owned kiosk by the names it kept', async () => {
    const config = {
      ...DEVICE_CONFIGS.owned,
      arrivals: {
        stops: [
          { source: 'entur', id: 'NSR:StopPlace:337' },
          { source: 'tfl', id: '490000077E' }
        ]
      }
    } as TouchscreenConfig;
    // The names the kiosk kept when it added the stops (the config has only their ids).
    localStorage.setItem(
      'maxmix.savedStops',
      JSON.stringify({
        'entur:NSR:StopPlace:337': {
          name: 'Oslo S',
          detail: 'Train & Metro • All platforms • L1, R10, 1, 2 (+12 more)'
        },
        'tfl:490000077E': { name: 'Oval Station', detail: '36, 185, 436', letter: 'E' }
      })
    );
    const screen = await render(
      <Tab colour={toThemeColour(config.style.colour)}>
        <SettingsPanel initialSection="countdown" deviceConfig={config} onDeviceConfigSave={() => {}} />
      </Tab>
    );
    await expect.element(screen.getByText('Oslo S')).toBeVisible();
    await expect(screen.container).toMatchScreenshot('settings-countdown');
  });

  it("tells New York's stations of the same name apart by their lines", async () => {
    const stations = [
      ['MTA:A27', '42 St-Port Authority Bus Terminal', ['A', 'C', 'E']],
      ['MTA:725', 'Times Sq-42 St', ['7']],
      ['MTA:127', 'Times Sq-42 St', ['1', '2', '3']],
      ['MTA:902', 'Times Sq-42 St', ['S']]
    ] as const;
    const config = {
      ...DEVICE_CONFIGS.owned,
      arrivals: { stops: stations.map(([id]) => ({ source: 'mta', id })) }
    } as TouchscreenConfig;
    const kept = stations.map(([id, name, lines]) => [`mta:${id}`, { name, detail: '', lines }] as const);
    localStorage.setItem('maxmix.savedStops', JSON.stringify(Object.fromEntries(kept)));
    const screen = await render(
      <Tab colour={toThemeColour(config.style.colour)}>
        <SettingsPanel initialSection="countdown" deviceConfig={config} onDeviceConfigSave={() => {}} />
      </Tab>
    );
    const list = screen.getByRole('list', { name: 'Saved stops' });
    await expect.element(list.getByRole('button', { name: 'Remove Times Sq-42 St (1, 2, 3)' })).toBeVisible();
    expect(list.getByRole('img', { name: 'A, C, E' }).query()).not.toBeNull();
    await expect.element(list).toMatchScreenshot('saved-stops-new-york');
  });
});
