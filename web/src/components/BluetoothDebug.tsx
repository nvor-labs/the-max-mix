import { useState } from 'react';
import { forgetBluetoothSpeaker, scanBluetoothSpeakers } from '../audio/bluetooth';
import { pairPhone, pickPhone } from '../utils/bluetoothMonitor';
import type { BluetoothReport, PairedDevice, PairingStatus } from '../utils/bluetoothMonitor';
import { errorMessage } from '../utils/errorMessage';
import { DebugReadings, DebugSection } from './debug/DebugParts';
import type { DebugReading } from './debug/DebugParts';
import type { BluetoothReading } from './debug/useBluetoothReport';

function heardAgo(lastSeen: number | null, now: number): string {
  if (lastSeen === null) return 'not heard';
  const seconds = Math.max(0, Math.round((now - lastSeen) / 1000));
  return seconds < 120 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`;
}

function deviceState(device: PairedDevice): string {
  const parts = [device.connected ? 'Connected' : 'Paired'];
  if (device.bonded) parts.push('bonded');
  if (device.trusted) parts.push('trusted');
  return parts.join(', ');
}

function adapterState({ powered, discovering, discoverable, pairable }: NonNullable<BluetoothReport['adapter']>) {
  const parts = [powered ? 'On' : 'Off'];
  if (discovering) parts.push('scanning');
  if (discoverable) parts.push('discoverable');
  if (pairable) parts.push('pairable');
  return parts.join(', ');
}

function pairingText(pairing: PairingStatus): string {
  switch (pairing.state) {
    case 'scanning': {
      return `Looking for phones, ${pairing.secondsLeft} s left`;
    }
    case 'pairing': {
      if (pairing.isConfirmed) return `Pairing ${pairing.name}, code confirmed`;
      return pairing.code === null ? `Pairing ${pairing.name}` : `Pairing ${pairing.name}, code ${pairing.code}`;
    }
    case 'paired': {
      return `Paired ${pairing.name} (${pairing.address})`;
    }
    case 'failed': {
      return pairing.error;
    }
    default: {
      return 'Not pairing';
    }
  }
}

type Phone = BluetoothReport['phones'][number];
const presence = (phone: Phone) => (phone.isHere ? 'Here' : 'Away');

/** The adapter and what it is at; a saved phone is among the paired devices, and only one that isn't is named here. */
const readingsOf = ({ adapter, nearby, pairing, phones, devices }: BluetoothReport): DebugReading[] => [
  ['Adapter', adapter?.name ?? 'None', !adapter],
  ['Address', adapter?.address ?? '–'],
  ['State', adapter ? adapterState(adapter) : '–', adapter?.powered === false],
  ['Unpaired nearby', String(nearby)],
  ['Pairing', pairingText(pairing), pairing.state === 'failed'],
  ...phones
    .filter(phone => devices.every(device => device.address !== phone.address))
    .map(phone => [phone.name || phone.address, `${presence(phone)}, not paired`] as const)
];

/** A paired device; `phone` is its saved phone, when it is one. */
function DeviceRow({ device, phone, now }: Readonly<{ device: PairedDevice; phone: Phone | undefined; now: number }>) {
  return (
    <tr>
      <td>
        {device.name}
        <small>{[device.icon, device.address, device.addressType].filter(Boolean).join(' ')}</small>
      </td>
      <td>
        {phone && `${presence(phone)}. `}
        {deviceState(device)}
        <small>
          {device.rssi === null ? 'No signal' : `${device.rssi} dBm`}, {heardAgo(device.lastSeen, now)}
        </small>
      </td>
      <td>
        <button
          type="button"
          className="debug-button"
          aria-label={`Forget ${device.name || device.address}`}
          onClick={() => void forgetBluetoothSpeaker(device.address)}
        >
          Forget
        </button>
      </td>
    </tr>
  );
}

/**
 * The debug console's Bluetooth section on the kiosk: the Pi's adapter, how many unpaired devices are nearby, and
 * the devices paired with it, with whether each saved phone is here. Its log is in the console's own (debug/DebugLog).
 */
export default function BluetoothDebug({ report, error, now }: Readonly<BluetoothReading>) {
  const [isScanning, setIsScanning] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const attempt = async (action: Promise<unknown>) => {
    setActionError(null);
    try {
      await action;
    } catch (caught) {
      setActionError(errorMessage(caught));
    }
  };
  const scan = async () => {
    setIsScanning(true);
    await attempt(scanBluetoothSpeakers());
    setIsScanning(false);
  };
  const problem = error ?? actionError;

  return (
    <DebugSection
      id="debug-bluetooth-title"
      title="Bluetooth"
      actions={
        report && (
          <>
            <button type="button" className="debug-button" onClick={() => void scan()} disabled={isScanning}>
              {isScanning ? 'Scanning…' : 'Scan for 30 s'}
            </button>
            {report.pairing.state === 'scanning' ? (
              <button type="button" className="debug-button" onClick={() => void attempt(pairPhone(false))}>
                Stop pairing
              </button>
            ) : (
              <button type="button" className="debug-button" onClick={() => void attempt(pairPhone(true))}>
                Pair a phone
              </button>
            )}
          </>
        )
      }
    >
      {problem && <p className="debug-error">{problem}</p>}
      {report && (
        <>
          <DebugReadings readings={readingsOf(report)} />
          {report.pairing.state === 'scanning' && report.pairing.nearby.length > 0 && (
            <div className="debug-buttons">
              {report.pairing.nearby.map(device => (
                <button
                  key={device.address}
                  type="button"
                  className="debug-button"
                  onClick={() => void attempt(pickPhone(device.address))}
                >
                  Pair {device.name}
                </button>
              ))}
            </div>
          )}
          {report.devices.length === 0 ? (
            <p className="debug-empty">No paired devices.</p>
          ) : (
            <table className="debug-devices" aria-label="Paired devices">
              <tbody>
                {report.devices.map(device => (
                  <DeviceRow
                    key={device.address}
                    device={device}
                    phone={report.phones.find(phone => phone.address === device.address)}
                    now={now}
                  />
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </DebugSection>
  );
}
