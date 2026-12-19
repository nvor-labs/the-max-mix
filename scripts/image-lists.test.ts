// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  checkPackages,
  checkPersistList,
  checkReferences,
  checkScreens,
  checkUnits,
  type RootfsFile,
  type RootfsUnit
} from './image-lists.ts';

describe('checkPackages', () => {
  it('accepts packages, purges and comments', () => {
    expect(checkPackages('# Display\ncage\nlibspa-0.2-bluetooth # A2DP\n\n-cloud-init\n')).toEqual([]);
  });

  it('flags a bad name, two on a line and a repeat', () => {
    expect(checkPackages('Cage\nbluez rfkill\nbluez\n-bluez\n')).toEqual([
      'line 1: "Cage" is not a package name',
      'line 2: one package a line, not "bluez rfkill"',
      'line 4: bluez is already on line 3'
    ]);
  });
});

describe('checkPersistList', () => {
  it('accepts directories and files kept on /data', () => {
    expect(
      checkPersistList('# Wi-Fi\ndir  /etc/netplan  network/netplan\nfile /etc/hostname identity/hostname\n')
    ).toEqual([]);
  });

  it('flags a bad kind, a missing column and paths that are not plain', () => {
    expect(
      checkPersistList('link /a a\ndir /b\ndir etc/c c\ndir /d/../e e\ndir /f ../f\ndir /g /data/g\ndir /run/x x\n')
    ).toEqual([
      'line 1: the kind is dir or file, not "link"',
      'line 2: expected KIND PATH SOURCE, got "dir /b"',
      'line 3: "etc/c" is not a plain absolute path',
      'line 4: "/d/../e" is not a plain absolute path',
      'line 5: "../f" is not a plain path under /data',
      'line 6: "/data/g" is not a plain path under /data',
      'line 7: /run/x cannot be kept on /data'
    ]);
  });

  it('flags two lines for one place, or one inside another', () => {
    expect(
      checkPersistList('dir /home/kiosk home/kiosk\ndir /home/kiosk/.ssh ssh\ndir /var/lib/bluetooth ssh\n')
    ).toEqual(['line 2: /home/kiosk/.ssh overlaps /home/kiosk on line 1', 'line 3: ssh overlaps ssh on line 2']);
  });
});

describe('checkUnits', () => {
  const rootfs: RootfsUnit[] = [
    { name: 'kiosk.service', scope: 'system', hasInstall: true },
    { name: 'kiosk-ssh-keys.service', scope: 'system', hasInstall: false },
    { name: 'kiosk-server.service', scope: 'user', hasInstall: true }
  ];

  it('accepts every installable unit listed, and units from packages', () => {
    expect(
      checkUnits(
        'enable kiosk.service\nenable-global kiosk-server.service\nenable bluetooth.service\nmask getty@tty1.service\n',
        rootfs
      )
    ).toEqual([]);
  });

  it('flags a bad action or name, a repeat and the wrong scope', () => {
    expect(
      checkUnits(
        'start kiosk.service\nenable kiosk.service\nenable kiosk-server.service\nenable kiosk-ssh-keys.service\nenable foo\n',
        rootfs
      )
    ).toEqual([
      'line 1: the action is enable, enable-global, mask, not "start"',
      'line 2: kiosk.service is already on line 1',
      'line 3: kiosk-server.service is a user unit, so its action is enable-global',
      'line 4: kiosk-ssh-keys.service has no [Install] section, so it cannot be enabled',
      'line 5: "foo" is not a unit name'
    ]);
  });

  it('flags an installable unit in the rootfs that is not listed', () => {
    expect(checkUnits('enable kiosk.service\n', rootfs)).toEqual([
      'kiosk-server.service has an [Install] section but is not listed, so nothing would start it'
    ]);
  });
});

describe('checkScreens', () => {
  it('accepts screens the Pi finds by itself, and one with an image and config lines of its own', () => {
    expect(
      checkScreens(
        JSON.stringify([
          { name: 'Touch Display 2', description: 'Found by itself', pis: ['pi5-64bit', 'pi4-64bit'] },
          { name: 'Waveshare', pis: ['pi5-64bit'], image: 'waveshare-101d', config: ['# DSI0', 'dtoverlay=x,dsi0'] },
          { name: 'HDMI screen', pis: ['pi4-64bit'], image: null, config: [] }
        ])
      )
    ).toEqual([]);
  });

  it('flags a file that is not a list of screens', () => {
    expect(checkScreens('[')).toEqual([expect.stringMatching(/^not JSON: /)]);
    expect(checkScreens('{"name": "HDMI screen"}')).toEqual(['expected a list of screens']);
    expect(checkScreens('["HDMI screen"]')).toEqual(['screen 1: not an object']);
  });

  it('flags a screen with no name or Pis, or a bad image name', () => {
    expect(
      checkScreens(
        JSON.stringify([
          { pis: [], description: 7 },
          { name: 'Big', pis: 'pi5-64bit', image: 'Big Screen', config: ['dtoverlay=big'] }
        ])
      )
    ).toEqual([
      'screen 1: no name',
      'screen 1: the description is not text',
      'screen 1: no pis, the Imager tags of the Pis it goes with',
      'screen 2: no pis, the Imager tags of the Pis it goes with',
      'screen 2: "Big Screen" is not an image name: lower case letters, digits and - only'
    ]);
  });

  it('flags config lines without an image, an image without config lines, and an image used twice', () => {
    expect(
      checkScreens(
        JSON.stringify([
          { name: 'A', pis: ['pi5-64bit'], config: ['dtoverlay=a'] },
          { name: 'B', pis: ['pi5-64bit'], image: 'b', config: ['  ', ''] },
          { name: 'C', pis: ['pi5-64bit'], image: 'c', config: 'dtoverlay=c' },
          { name: 'D', pis: ['pi5-64bit'], image: 'b', config: ['dtoverlay=d'] }
        ])
      )
    ).toEqual([
      'screen 1: config lines but no image of its own to put them on',
      'screen 2: an image of its own but no config lines for it',
      'screen 3: config is not a list of config.txt lines',
      'screen 4: the image "b" is already screen 2\'s'
    ]);
  });
});

describe('checkReferences', () => {
  const files: RootfsFile[] = [
    { path: '/usr/local/sbin/kiosk-update', isExecutable: true, text: '#!/bin/sh\napp-node kiosk-update.ts "$@"\n' },
    { path: '/usr/local/lib/the-max-mix/notes', isExecutable: false, text: '' },
    {
      path: '/etc/systemd/system/kiosk-health.service',
      isExecutable: false,
      text: '# app-node old.ts, /usr/local/sbin/gone\n[Unit]\nOnFailure=kiosk-health-fallback.service\n'
    },
    { path: '/etc/systemd/system/kiosk-health-fallback.service', isExecutable: false, text: '[Service]\n' },
    { path: '/etc/systemd/system/kiosk-bt-ping@.service', isExecutable: false, text: '' }
  ];
  const server = { programs: ['kiosk-update.ts', 'screen-mode.ts'], entries: ['server/src/kiosk-update.ts'] };

  it('accepts what is there, and reads no comments', () => {
    expect(checkReferences(files, server)).toEqual([]);
  });

  it('flags a missing or plain script, an unknown OnFailure= unit and an app-node program that is gone or unused', () => {
    const unit = {
      path: '/etc/systemd/system.conf.d/x.conf',
      isExecutable: false,
      text: [
        '[Unit]',
        'OnFailure=kiosk-bt-ping@%i.service missing.service',
        '[Service]',
        'ExecStart=-+/usr/local/sbin/gone --yes',
        'ExecStartPre=/usr/local/lib/the-max-mix/notes',
        'ExecStart=/usr/local/lib/the-max-mix/app-node screen-mode.ts',
        'ExecStop=/usr/local/lib/the-max-mix/app-node old.ts',
        ''
      ].join('\n')
    };
    expect(checkReferences([...files, unit], server)).toEqual([
      '/etc/systemd/system.conf.d/x.conf: OnFailure= names missing.service, which image/rootfs does not have',
      '/etc/systemd/system.conf.d/x.conf: /usr/local/sbin/gone is not in image/rootfs',
      '/etc/systemd/system.conf.d/x.conf: /usr/local/lib/the-max-mix/notes is not executable',
      '/etc/systemd/system.conf.d/x.conf: /usr/local/lib/the-max-mix/app-node is not in image/rootfs',
      '/etc/systemd/system.conf.d/x.conf: /usr/local/lib/the-max-mix/app-node is not in image/rootfs',
      '/etc/systemd/system.conf.d/x.conf: app-node runs screen-mode.ts, which is not an entry in knip.jsonc',
      '/etc/systemd/system.conf.d/x.conf: app-node runs old.ts, which is not in server/src'
    ]);
  });
});
