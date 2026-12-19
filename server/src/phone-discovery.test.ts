// @vitest-environment node
import { createBroker, createClient, defineInterface } from 'dbus-native';
import type { DBusBroker, MessageBus } from 'dbus-native';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverPhones, nameKiosk } from './phone-discovery.ts';

const AGENT = '/org/themaxmix/pairing_agent';
const PHONE = '/org/bluez/hci0/dev_1C_3C_78_F2_61_1D';
const OTHER = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_02';
interface Agent {
  RequestConfirmation: (device: string, passkey: number) => Promise<void>;
  RequestAuthorization: (device: string) => Promise<void>;
  AuthorizeService: (device: string, uuid: string) => Promise<void>;
  RequestPinCode: (device: string) => Promise<string>;
}

const bus = { broker: undefined as DBusBroker | undefined, clients: [] as MessageBus[], calls: [] as string[] };

async function client(): Promise<MessageBus> {
  const connection = createClient({ busAddress: bus.broker?.address() ?? '', authMethods: ['ANONYMOUS'] });
  bus.clients.push(connection);
  while (!connection.name) {
    // Waits for the hello reply.
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return connection;
}

const note = (call: string) => () => {
  bus.calls.push(call);
};

/** A stand-in for BlueZ: it owns org.bluez and notes what it is asked. */
async function fakeBluez(
  options: { refusesPair?: boolean; bondsOnPair?: boolean; whilePairing?: () => Promise<void> } = {}
): Promise<MessageBus> {
  const bluez = await client();
  await bluez.ownName('org.bluez');
  await bluez.export(
    '/org/bluez',
    defineInterface({
      name: 'org.bluez.AgentManager1',
      methods: {
        RegisterAgent: {
          in: { path: 'o', capability: 's' },
          handler: ({ path, capability }: { path: string; capability: string }) => {
            bus.calls.push(`agent ${path} ${capability}`);
          }
        },
        RequestDefaultAgent: { in: { path: 'o' }, handler: note('default agent') },
        UnregisterAgent: { in: { path: 'o' }, handler: note('agent gone') }
      }
    })
  );
  await bluez.export(
    '/org/bluez/hci0',
    defineInterface({
      name: 'org.bluez.Adapter1',
      properties: {
        Alias: {
          type: 's',
          get: () => 'the-max-mix-2',
          set: value => {
            bus.calls.push(`alias ${String(value)}`);
          }
        }
      },
      methods: {
        SetDiscoveryFilter: {
          in: { filter: 'a{sv}' },
          handler: ({ filter }: { filter: Record<string, unknown> }) => {
            bus.calls.push(`filter ${String(filter['Transport'])}`);
          }
        },
        StartDiscovery: { handler: note('scan') },
        StopDiscovery: { handler: note('stop scan') }
      }
    })
  );
  await bluez.export(
    PHONE,
    defineInterface({
      name: 'org.bluez.Device1',
      properties: { Bonded: { type: 'b', value: false }, Paired: { type: 'b', value: false } },
      methods: {
        Pair: {
          handler: async () => {
            bus.calls.push('pair');
            await options.whilePairing?.();
            if (options.refusesPair) throw new Error('Authentication Failed');
            if (!options.bondsOnPair) return;
            // As on the Pi: Bonded once the code is confirmed on the phone, Paired a few seconds later on its own.
            bluez.emitPropertiesChanged(PHONE, 'org.bluez.Device1', { Bonded: true });
            await new Promise(resolve => setTimeout(resolve, 20));
            bluez.emitPropertiesChanged(PHONE, 'org.bluez.Device1', { Paired: true });
          }
        }
      }
    })
  );
  return bluez;
}

beforeEach(async () => {
  bus.calls = [];
  bus.broker = createBroker({ anonymous: true, authMethods: ['ANONYMOUS'] });
  const broker = bus.broker;
  await new Promise<void>((resolve, reject) => {
    broker.listen({ port: 0, host: '127.0.0.1' }, error => {
      if (error) reject(error);
      else resolve();
    });
  });
});

afterEach(async () => {
  await Promise.allSettled(bus.clients.map(connection => connection.close()));
  bus.clients = [];
  const broker = bus.broker;
  await new Promise<void>(resolve => broker?.close(resolve));
});

describe('server/phone-discovery', () => {
  it('names the kiosk, scans Classic and LE, stops scanning before it pairs, and has an agent only while it pairs', async () => {
    await fakeBluez();
    const discovery = await discoverPhones(() => null, await client());
    expect(bus.calls).toEqual(['alias THE MAX MIX 4', 'filter auto', 'scan']);
    await discovery.pair(PHONE, () => null);
    expect(bus.calls.slice(3)).toEqual([
      'stop scan',
      `agent ${AGENT} KeyboardDisplay`,
      'default agent',
      'pair',
      'agent gone'
    ]);
    await discovery.stop();
    await discovery.stop();
    expect(bus.calls).toHaveLength(8);
  });

  it('rejects when the phone does not pair', async () => {
    await fakeBluez({ refusesPair: true });
    const discovery = await discoverPhones(() => null, await client());
    await expect(discovery.pair(PHONE, () => null)).rejects.toThrow('Authentication Failed');
    await discovery.stop();
  });

  it('says when the code is confirmed on the phone, before BlueZ has finished pairing', async () => {
    await fakeBluez({ bondsOnPair: true });
    const discovery = await discoverPhones(() => null, await client());
    let hasPaired = false;
    const confirmed: boolean[] = [];
    await discovery.pair(PHONE, () => {
      confirmed.push(hasPaired);
    });
    hasPaired = true;
    confirmed.push(hasPaired);
    expect(confirmed).toEqual([false, true]);
    await discovery.stop();
  });

  it('confirms the code the phone shows, passes it on, turns down being asked to type one, and answers only that phone', async () => {
    const owner = await client();
    const codes: number[] = [];
    const answers: Promise<unknown>[] = [];
    const bluez = await fakeBluez({
      whilePairing: async () => {
        const agent = (await bluez.proxy(owner.name ?? '', AGENT, {
          interface: 'org.bluez.Agent1'
        })) as unknown as Agent;
        answers.push(
          agent.RequestConfirmation(PHONE, 287_389),
          agent.RequestPinCode(PHONE),
          agent.RequestConfirmation(OTHER, 111_111),
          agent.RequestAuthorization(OTHER),
          agent.AuthorizeService(OTHER, '0000110b-0000-1000-8000-00805f9b34fb')
        );
        await Promise.allSettled(answers);
      }
    });
    const discovery = await discoverPhones(code => {
      codes.push(code);
    }, owner);
    await discovery.pair(PHONE, () => null);
    const [confirmed, typed, ...others] = answers;
    await expect(confirmed).resolves.toBeUndefined();
    expect(codes).toEqual([287_389]);
    const rejected = { dbusName: 'org.bluez.Error.Rejected' };
    await expect(typed).rejects.toMatchObject(rejected);
    await Promise.all(others.map(other => expect(other).rejects.toMatchObject(rejected)));
    await discovery.stop();
  });

  it('has no agent while it only scans', async () => {
    const bluez = await fakeBluez();
    const owner = await client();
    const discovery = await discoverPhones(() => null, owner);
    await expect(
      bluez.invoke({
        destination: owner.name ?? '',
        path: AGENT,
        interface: 'org.bluez.Agent1',
        member: 'RequestAuthorization',
        signature: 'o',
        body: [OTHER]
      })
    ).rejects.toBeDefined();
    await discovery.stop();
  });

  it('names the kiosk THE MAX MIX 4 on its own', async () => {
    await fakeBluez();
    await nameKiosk(await client());
    expect(bus.calls).toEqual(['alias THE MAX MIX 4']);
  });

  it('rejects naming the kiosk when there is no adapter', async () => {
    await (await client()).ownName('org.bluez');
    await expect(nameKiosk(await client())).rejects.toThrow('No such object path "/org/bluez/hci0"');
  });

  it('takes everything down again when BlueZ refuses', async () => {
    await (await client()).ownName('org.bluez');
    await expect(discoverPhones(() => null, await client())).rejects.toThrow('Bluetooth would not look for phones.');
  });
});
