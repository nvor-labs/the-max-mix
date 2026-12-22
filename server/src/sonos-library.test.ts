// cspell:ignore Nane
/* eslint-disable sonarjs/no-clear-text-protocols, unicorn/prefer-https -- a speaker serves its artwork over plain http, by design */
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const meta: unknown = undefined;
  return {
    calls: [] as string[],
    searches: 0,
    // Whether the Pi is on a network a search can go out on.
    isOnline: true,
    // Hosts that do not answer, to make the library search the network again.
    down: new Set<string>(),
    meta,
    state: 'PLAYING',
    // What the group plays: its queue, or (another URI) e.g. a radio station.
    media: 'x-rincon-queue:RINCON_K#0',
    // The songs added with AddMultipleURIsToQueue, as sent.
    batches: [] as { uris: string; metadata: string }[],
    isQueueFailing: false,
    // Kitchen's address, which the network may change (DHCP).
    kitchenHost: 'kitchen.lan',
    // The event listeners on each speaker's services, by "host service event".
    listeners: new Map<string, Set<() => void>>(),
    // The hosts of the devices made, in order.
    devices: [] as string[],
    // How often a speaker was asked for the household's groups.
    reads: 0,
    // What happened to the subscriptions, in order: listeners added and removed, and the callback host set.
    log: [] as string[],
    // The subscriptions the library holds, as SonosEventListener.GetSubscriptions() says them.
    subscriptions: [] as { sid: string; uuid: string; host: string; service: string }[],
    // The events listener this module started (sonos-listener.ts), as it was made.
    server: null as null | {
      port: number;
      subscription: (sid: string) => ((body: string) => void) | null;
      moved: (address: string) => void;
    }
  };
});
vi.mock('./multicast.ts', () => ({ canSearchNetwork: () => Promise.resolve(fake.isOnline) }));
vi.mock('./sonos-listener.ts', () => ({
  DEFAULT_LISTENER_PORT: 6329,
  SonosEventServer: class {
    constructor(
      port: number,
      subscription: (sid: string) => ((body: string) => void) | null,
      moved: (address: string) => void
    ) {
      fake.server = { port, subscription, moved };
    }

    close() {
      fake.server = null;
    }
  }
}));
vi.mock('@svrooij/sonos', () => {
  const kitchen = () => ({ name: 'Kitchen', host: fake.kitchenHost, port: 1400, uuid: 'RINCON_K' });
  const lounge = { name: 'Lounge', host: 'lounge.lan', port: 1400, uuid: 'RINCON_L' };
  const surround = { name: 'Lounge', host: 'sub.lan', port: 1400, uuid: 'RINCON_S', Invisible: true };
  const bedroom = { name: 'Bedroom', host: 'bedroom.lan', port: 1400, uuid: 'RINCON_B' };
  const isCalled = (call: string) => {
    fake.calls.push(call);
    return Promise.resolve(true);
  };
  const events = (where: string) => ({
    on: (name: string, listener: () => void) => {
      const key = `${where} ${name}`;
      fake.log.push(`on ${key}`);
      fake.listeners.set(key, (fake.listeners.get(key) ?? new Set()).add(listener));
    },
    off: (name: string, listener: () => void) => {
      fake.log.push(`off ${where} ${name}`);
      fake.listeners.get(`${where} ${name}`)?.delete(listener);
    }
  });
  /** What a service needs to hand on an event: its name and how to read one, which fires its listeners. */
  const service = (where: string, serviceNane: string) => ({
    serviceNane,
    Events: events(where),
    ParseEvent: (body: string) => {
      fake.log.push(`event ${where} ${body}`);
      const listeners = fake.listeners.get(`${where} serviceEvent`) ?? [];
      for (const listener of listeners) listener();
    }
  });
  class SonosDevice {
    readonly host: string;
    readonly port: number;
    SwitchToQueue = () => isCalled(`${this.host} queue`);
    SeekTrack = (track: number) => isCalled(`${this.host} seek ${track}`);
    SeekPosition = (time: string) => isCalled(`${this.host} seek ${time}`);
    Play = () => isCalled(`${this.host} play`);
    Pause = () => isCalled(`${this.host} pause`);
    Next = () => isCalled(`${this.host} next`);
    Previous = () => isCalled(`${this.host} previous`);
    constructor(host: string, port: number) {
      this.host = host;
      this.port = port;
      fake.devices.push(host);
    }
    get Host() {
      return this.host;
    }
    get Port() {
      return this.port;
    }
    get AVTransportService() {
      return {
        GetTransportInfo: () => Promise.resolve({ CurrentTransportState: fake.state }),
        GetMediaInfo: () => Promise.resolve({ CurrentURI: fake.media }),
        GetPositionInfo: () =>
          Promise.resolve({
            Track: 31,
            TrackMetaData: fake.meta,
            TrackURI: '',
            TrackDuration: '0:03:20',
            RelTime: '0:00:42'
          }),
        RemoveAllTracksFromQueue: () => isCalled(`${this.host} clear`),
        SetAVTransportURI: (input: { CurrentURI: string }) => isCalled(`${this.host} join ${input.CurrentURI}`),
        BecomeCoordinatorOfStandaloneGroup: () => isCalled(`${this.host} leave`),
        ReorderTracksInQueue: (input: { StartingIndex: number; NumberOfTracks: number; InsertBefore: number }) =>
          isCalled(
            `${this.host} move ${input.NumberOfTracks} from ${input.StartingIndex} before ${input.InsertBefore}`
          ),
        AddMultipleURIsToQueue: (input: {
          NumberOfURIs: number;
          EnqueuedURIs: string;
          EnqueuedURIsMetaData: string;
          DesiredFirstTrackNumberEnqueued: number;
        }) => {
          if (fake.isQueueFailing) return Promise.reject(new Error('queue full'));
          fake.calls.push(`${this.host} add ${input.NumberOfURIs} songs at ${input.DesiredFirstTrackNumberEnqueued}`);
          fake.batches.push({ uris: input.EnqueuedURIs, metadata: input.EnqueuedURIsMetaData });
          return Promise.resolve({
            FirstTrackNumberEnqueued: input.DesiredFirstTrackNumberEnqueued,
            NumTracksAdded: input.NumberOfURIs
          });
        },
        ...service(`${this.host} transport`, 'AVTransport')
      };
    }
    get GroupRenderingControlService() {
      return {
        GetGroupVolume: () =>
          this.host === 'bedroom.lan' ? Promise.reject(new Error('no')) : Promise.resolve({ CurrentVolume: 22 }),
        SetGroupVolume: (input: { DesiredVolume: number }) => isCalled(`${this.host} volume ${input.DesiredVolume}`),
        ...service(`${this.host} volume`, 'GroupRenderingControl')
      };
    }
    get ContentDirectoryService() {
      return {
        BrowseParsed: (input: { ObjectID: string; StartingIndex: number; RequestedCount: number }) => {
          fake.calls.push(
            `${this.host} browse ${input.ObjectID} from ${input.StartingIndex} for ${input.RequestedCount}`
          );
          return Promise.resolve({
            Result: [
              {
                Title: 'One',
                Artist: 'Band',
                TrackUri: 'x-sonos-spotify:spotify%3atrack%3a0000000000000000000001?sid=9'
              },
              { Title: 'Radio', TrackUri: 'x-rincon-mp3radio://radio.example/stream' },
              { Title: 'Two', TrackUri: 'x-sonos-spotify:spotify%3atrack%3a0000000000000000000002?sid=9' },
              { TrackUri: 'x-sonos-spotify:spotify%3atrack%3a0000000000000000000003?sid=9' }
            ]
          });
        }
      };
    }
    get ZoneGroupTopologyService() {
      return service(`${this.host} topology`, 'ZoneGroupTopology');
    }
    GetZoneGroupState() {
      fake.reads += 1;
      if (fake.down.has(this.host)) return Promise.reject(new Error('timeout'));
      return Promise.resolve([
        { groupId: 'g', name: 'Kitchen + 1', coordinator: kitchen(), members: [lounge, kitchen(), surround] },
        { groupId: 'b', name: 'Bedroom', coordinator: bedroom, members: [bedroom] }
      ]);
    }
    AddUriToQueue(uri: string) {
      fake.calls.push(`${this.host} add ${uri}`);
      return Promise.resolve({ FirstTrackNumberEnqueued: 7, NumTracksAdded: 1, NewQueueLength: 7 });
    }
  }
  class SonosDeviceDiscovery {
    SearchOne() {
      fake.searches += 1;
      return Promise.resolve({ host: fake.searches > 1 ? 'bedroom.lan' : 'lounge.lan', port: 1400 });
    }
  }
  const listener = {
    UpdateSettings: ({ host = '' }: { host?: string }) => {
      fake.log.push(`callback host ${host}`);
      return true;
    },
    GetSubscriptions: () => fake.subscriptions
  };
  return {
    SonosDevice,
    SonosDeviceDiscovery,
    SonosEventListener: { DefaultInstance: listener },
    MetaDataHelper: {
      GuessMetaDataAndTrackUri: (uri: string) => ({
        trackUri: `x-sonos-spotify:${uri}?sid=9&flags=8224&sn=7`,
        metadata: { Title: '' }
      }),
      TrackToMetaData: () => '<DIDL></DIDL>'
    },
    ServiceEvents: { ServiceEvent: 'serviceEvent', SubscriptionError: 'subscriptionError' }
  };
});

const { forgetSpeaker, library, libraryEvents } = await import('./sonos-library.ts');

const URI = 'spotify:track:1234567890123456789012';

/** Calls the listeners on a speaker's service event ("host service event"). */
function fire(key: string): void {
  const listeners = fake.listeners.get(key) ?? [];
  for (const listener of listeners) listener();
}

/** How many listeners a speaker's service event has. */
const count = (key: string) => fake.listeners.get(key)?.size ?? 0;

describe('sonos-library', () => {
  beforeEach(() => {
    fake.calls.length = 0;
    fake.batches.length = 0;
    fake.isQueueFailing = false;
    fake.searches = 0;
    fake.isOnline = true;
    fake.down.clear();
    fake.meta = { Title: 'Song', Artist: 'Band', TrackUri: `x-sonos-spotify:${URI}`, AlbumArtUri: '/getaa?s=1' };
    fake.state = 'PLAYING';
    fake.media = 'x-rincon-queue:RINCON_K#0';
    fake.kitchenHost = 'kitchen.lan';
    fake.devices.length = 0;
    fake.reads = 0;
    fake.log.length = 0;
    fake.subscriptions = [];
    forgetSpeaker();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('queues the song on the coordinator of the room’s group, switches to the queue and plays from it', async () => {
    await library.play('lounge', URI, [], 0);
    expect(fake.calls).toEqual([
      'kitchen.lan clear',
      `kitchen.lan add ${URI}`,
      'kitchen.lan queue',
      'kitchen.lan seek 7',
      'kitchen.lan play'
    ]);
  });

  it('queues the songs that come next after it, 16 at a time, and starts the song where the tablet was', async () => {
    const next = Array.from({ length: 20 }, (_, index) => `spotify:track:${String(index).padStart(22, '0')}`);
    await library.play('Kitchen', URI, next, 65_000);
    expect(fake.calls).toEqual([
      'kitchen.lan clear',
      `kitchen.lan add ${URI}`,
      'kitchen.lan add 16 songs at 8',
      'kitchen.lan add 4 songs at 24',
      'kitchen.lan queue',
      'kitchen.lan seek 7',
      'kitchen.lan seek 0:01:05',
      'kitchen.lan play'
    ]);
    const [first] = fake.batches;
    // Each song as Sonos names it, encoded for the request, separated by spaces.
    expect(first?.uris.split(' ', 1)[0]).toBe(
      'x-sonos-spotify:spotify%3atrack%3a0000000000000000000000?sid=9&amp;flags=8224&amp;sn=7'
    );
    expect(first?.metadata.split(' ')).toHaveLength(16);
    expect(first?.metadata).toContain('&lt;DIDL&gt;');
  });

  it('still plays the song when the songs after it cannot be queued', async () => {
    fake.isQueueFailing = true;
    vi.spyOn(console, 'warn').mockReturnValue();
    await library.play('Kitchen', URI, ['spotify:track:0000000000000000000000'], 0);
    expect(fake.calls.at(-1)).toBe('kitchen.lan play');
    expect(console.warn).toHaveBeenCalledWith('sonos: queueing the next songs failed: queue full');
  });

  it('reads the Spotify songs queued after the one the group plays', async () => {
    await expect(library.upNext('Lounge', 50)).resolves.toEqual([
      'spotify:track:0000000000000000000001',
      'spotify:track:0000000000000000000002',
      'spotify:track:0000000000000000000003'
    ]);
    expect(fake.calls).toEqual(['kitchen.lan browse Q:0 from 31 for 50']);
  });

  it('lists the groups with their visible rooms, the leading room first, searching the network once', async () => {
    await expect(library.groups()).resolves.toEqual([
      {
        id: 'g',
        rooms: [
          { id: 'RINCON_K', name: 'Kitchen' },
          { id: 'RINCON_L', name: 'Lounge' }
        ]
      },
      { id: 'b', rooms: [{ id: 'RINCON_B', name: 'Bedroom' }] }
    ]);
    await library.groups();
    expect(fake.searches).toBe(1);
    // The speaker found stops answering: search again.
    fake.down.add('lounge.lan');
    await library.groups();
    expect(fake.searches).toBe(2);
  });

  it('starts no search without a network, where the library’s would end the service, and one once it is back', async () => {
    fake.isOnline = false;
    await expect(library.groups()).rejects.toThrow('The Pi is not on the home network.');
    expect(fake.searches).toBe(0);
    fake.isOnline = true;
    await expect(library.groups()).resolves.toHaveLength(2);
    expect(fake.searches).toBe(1);
  });

  it('says what the room’s group plays', async () => {
    await expect(library.now('Lounge')).resolves.toEqual({
      playing: true,
      positionMs: 42_000,
      track: { name: 'Song', artist: 'Band', durationMs: 200_000, uri: URI, art: true },
      // The queue after the current song (track 31), which is what the group plays.
      next: [
        { name: 'One', artist: 'Band', uri: 'spotify:track:0000000000000000000001' },
        { name: 'Radio' },
        { name: 'Two', uri: 'spotify:track:0000000000000000000002' }
      ],
      volume: 22,
      canSeek: true
    });
    expect(fake.calls).toContain('kitchen.lan browse Q:0 from 31 for 20');
    fake.meta = '';
    fake.state = 'PAUSED_PLAYBACK';
    fake.media = 'x-rincon-mp3radio://radio.example/stream';
    await expect(library.now('Bedroom')).resolves.toMatchObject({
      playing: false,
      track: null,
      next: [],
      volume: null
    });
  });

  it('plays, pauses, skips, seeks and sets the volume on the group’s coordinator', async () => {
    for (const action of ['play', 'pause', 'next', 'previous', 'seek'] as const) {
      // eslint-disable-next-line no-await-in-loop
      await library.control('Lounge', action, 3_725_000);
    }
    await library.volume('Lounge', 30);
    expect(fake.calls).toEqual([
      'kitchen.lan play',
      'kitchen.lan pause',
      'kitchen.lan next',
      'kitchen.lan previous',
      'kitchen.lan seek 1:02:05',
      'kitchen.lan volume 30'
    ]);
  });

  it('adds a room to another group, and takes one out of its group', async () => {
    await library.joinGroup('Bedroom', 'Lounge');
    await library.joinGroup('Lounge', 'Kitchen');
    await library.leaveGroup('Lounge');
    await library.leaveGroup('Bedroom');
    expect(fake.calls).toEqual(['bedroom.lan join x-rincon:RINCON_K', 'lounge.lan leave']);
  });

  it('moves a song queued next, if it is still the one the app saw there', async () => {
    // The current song is track 31, so the first song after it ("One", place 0) is track 32.
    await library.move('Lounge', 0, 2, 'One');
    await library.move('Lounge', 2, 0, 'One');
    expect(fake.calls).toEqual([
      'kitchen.lan browse Q:0 from 31 for 1',
      'kitchen.lan move 1 from 32 before 35',
      'kitchen.lan browse Q:0 from 33 for 1',
      'kitchen.lan move 1 from 34 before 32'
    ]);
    await expect(library.move('Lounge', 0, 1, 'Other')).rejects.toThrow('the queue changed meanwhile');
  });

  it('fetches the artwork from the coordinator', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fetchMock = vi.fn(() => Promise.resolve(new Response(png, { headers: { 'Content-Type': 'image/png' } })));
    vi.stubGlobal('fetch', fetchMock);
    expect((await library.art('Lounge'))?.type).toBe('image/png');
    expect((fetchMock.mock.calls[0] as unknown as [URL])[0].href).toBe('http://kitchen.lan:1400/getaa?s=1');
    fake.meta = { Title: 'Radio' };
    await expect(library.art('Lounge')).resolves.toBeNull();
  });

  it('says when no room has that name', async () => {
    await expect(library.play('Attic', URI, [], 0)).rejects.toThrow('no room called Attic');
  });

  it('names the speakers that lead the groups, and hands on their events until told to stop', async () => {
    const leaders = await libraryEvents.coordinators();
    expect(leaders.map(leader => leader.name)).toEqual(['Kitchen', 'Bedroom']);
    const [kitchen] = leaders;
    if (!kitchen) throw new Error('no Kitchen');
    const onEvent = vi.fn();
    const stop = libraryEvents.listen(kitchen, 'transport', onEvent);
    const listeners = fake.listeners.get('kitchen.lan transport serviceEvent');
    fire('kitchen.lan transport serviceEvent');
    expect(onEvent).toHaveBeenCalledOnce();
    vi.spyOn(console, 'warn').mockReturnValue();
    fire('kitchen.lan transport subscriptionError');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('transport events from Kitchen failed'));
    stop();
    expect(listeners?.size).toBe(0);
    libraryEvents.listen(kitchen, 'topology', onEvent)();
    libraryEvents.listen(kitchen, 'volume', onEvent)();
    expect(fake.listeners.get('kitchen.lan volume serviceEvent')?.size).toBe(0);
  });

  it('moves a speaker’s events to its new address when it is followed there', () => {
    const kitchen = { uuid: 'RINCON_K', name: 'Kitchen', host: 'kitchen.lan', port: 1400 };
    const onEvent = vi.fn();
    const stopTransport = libraryEvents.listen(kitchen, 'transport', onEvent);
    // The router gave Kitchen another address.
    const stopVolume = libraryEvents.listen({ ...kitchen, host: 'kitchen-2.lan' }, 'volume', onEvent);
    expect(count('kitchen.lan transport serviceEvent')).toBe(0);
    expect(count('kitchen.lan transport subscriptionError')).toBe(0);
    fire('kitchen-2.lan transport serviceEvent');
    fire('kitchen-2.lan volume serviceEvent');
    expect(onEvent).toHaveBeenCalledTimes(2);
    stopTransport();
    stopVolume();
    expect(count('kitchen-2.lan transport serviceEvent')).toBe(0);
    expect(count('kitchen-2.lan volume serviceEvent')).toBe(0);
    // Followed again later, from yet another address: that one is used, not one kept from before.
    libraryEvents.listen({ ...kitchen, host: 'kitchen-3.lan' }, 'transport', onEvent)();
    expect(fake.listeners.has('kitchen-3.lan transport serviceEvent')).toBe(true);
  });

  it('moves a followed speaker’s events when the household says it has a new address', async () => {
    const [kitchen] = await libraryEvents.coordinators();
    if (!kitchen) throw new Error('no Kitchen');
    const onEvent = vi.fn();
    const stop = libraryEvents.listen(kitchen, 'transport', onEvent);
    fake.kitchenHost = 'kitchen-2.lan';
    await library.groups();
    expect(count('kitchen.lan transport serviceEvent')).toBe(0);
    fire('kitchen-2.lan transport serviceEvent');
    expect(onEvent).toHaveBeenCalledOnce();
    stop();
    expect(count('kitchen-2.lan transport serviceEvent')).toBe(0);
  });

  it('looks for a followed speaker’s new address when its subscription fails', async () => {
    const [kitchen] = await libraryEvents.coordinators();
    if (!kitchen) throw new Error('no Kitchen');
    const onEvent = vi.fn();
    vi.spyOn(console, 'warn').mockReturnValue();
    const stop = libraryEvents.listen(kitchen, 'transport', onEvent);
    // Nothing else reads the groups meanwhile: the renewal at the old address fails.
    fake.kitchenHost = 'kitchen-2.lan';
    fire('kitchen.lan transport subscriptionError');
    await vi.waitFor(() => {
      expect(count('kitchen-2.lan transport serviceEvent')).toBe(1);
    });
    expect(count('kitchen.lan transport serviceEvent')).toBe(0);
    stop();
  });

  it('stops following a speaker once nothing listens to its events', async () => {
    const kitchen = { uuid: 'RINCON_K', name: 'Kitchen', host: 'kitchen.lan', port: 1400 };
    const stopTransport = libraryEvents.listen(kitchen, 'transport', vi.fn());
    const stopVolume = libraryEvents.listen(kitchen, 'volume', vi.fn());
    stopTransport();
    stopVolume();
    fake.kitchenHost = 'kitchen-2.lan';
    fake.devices.length = 0;
    await library.groups();
    expect(fake.devices).not.toContain('kitchen-2.lan');
  });

  it('turns the library’s own events listener off before it subscribes', () => {
    libraryEvents.listen({ uuid: 'RINCON_K', name: 'Kitchen', host: 'kitchen.lan', port: 1400 }, 'volume', vi.fn())();
    expect(process.env['SONOS_DISABLE_LISTENER']).toBe('1');
  });

  it('hands an event to the speaker’s service when the Pi holds its subscription', () => {
    const kitchen = { uuid: 'RINCON_K', name: 'Kitchen', host: 'kitchen.lan', port: 1400 };
    const onEvent = vi.fn();
    const stop = libraryEvents.listen(kitchen, 'transport', onEvent);
    const server = fake.server;
    if (!server) throw new Error('no events listener');
    expect(server.port).toBe(6329);
    fake.subscriptions = [
      { sid: 'uuid:sub-1', uuid: 'RINCON_K', host: 'kitchen.lan', service: 'AVTransport' },
      // One the library holds for a speaker no longer followed at that address.
      { sid: 'uuid:sub-2', uuid: 'RINCON_K', host: 'kitchen-old.lan', service: 'AVTransport' },
      { sid: 'uuid:sub-3', uuid: 'RINCON_B', host: 'bedroom.lan', service: 'AVTransport' }
    ];
    server.subscription('uuid:sub-1')?.('<e:event/>');
    expect(onEvent).toHaveBeenCalledOnce();
    expect(fake.log).toContain('event kitchen.lan transport <e:event/>');
    expect(server.subscription('uuid:sub-2')).toBeNull();
    expect(server.subscription('uuid:sub-3')).toBeNull();
    expect(server.subscription('uuid:unknown')).toBeNull();
    stop();
    expect(server.subscription('uuid:sub-1')).toBeNull();
  });

  it('subscribes again at the Pi’s new address when it moves to another network', () => {
    const kitchen = { uuid: 'RINCON_K', name: 'Kitchen', host: 'kitchen.lan', port: 1400 };
    const onEvent = vi.fn();
    const stop = libraryEvents.listen(kitchen, 'transport', onEvent);
    fake.log.length = 0;
    fake.server?.moved('192.0.2.50');
    expect(fake.log).toEqual([
      'callback host 192.0.2.50',
      'off kitchen.lan transport serviceEvent',
      'off kitchen.lan transport subscriptionError',
      'on kitchen.lan transport subscriptionError',
      'on kitchen.lan transport serviceEvent'
    ]);
    fire('kitchen.lan transport serviceEvent');
    expect(onEvent).toHaveBeenCalledOnce();
    stop();
  });

  it('looks for new addresses once when several subscriptions fail together, and not again straight after', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, 'warn').mockReturnValue();
      const kitchen = { uuid: 'RINCON_K', name: 'Kitchen', host: 'kitchen.lan', port: 1400 };
      const stops = (['topology', 'transport', 'volume'] as const).map(service =>
        libraryEvents.listen(kitchen, service, vi.fn())
      );
      fire('kitchen.lan topology subscriptionError');
      fire('kitchen.lan transport subscriptionError');
      fire('kitchen.lan volume subscriptionError');
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.reads).toBe(1);
      fire('kitchen.lan transport subscriptionError');
      await vi.advanceTimersByTimeAsync(1000);
      expect(fake.reads).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      fire('kitchen.lan transport subscriptionError');
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.reads).toBe(2);
      for (const stop of stops) stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
