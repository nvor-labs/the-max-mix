import { useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { setBluetoothVerbose } from '../../utils/bluetoothMonitor';
import type { BluetoothReport } from '../../utils/bluetoothMonitor';
import { clearDebugLog, debugLog, debugLogClearedAt, getDebugEntries, subscribeDebugLog } from '../../utils/debugLog';
import type { DebugEntry } from '../../utils/debugLog';
import { errorMessage } from '../../utils/errorMessage';
import {
  getHttpLogMode,
  getMutedHttpGroups,
  HTTP_GROUPS,
  setHttpGroupMuted,
  setHttpLogMode
} from '../../utils/httpLog';
import type { HttpLogMode } from '../../utils/httpLog';
import { DebugCheckbox, DebugChoice, DebugSection } from './DebugParts';
import type { BluetoothReading } from './useBluetoothReport';

const formatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** A line of the log: one of the app's entries, or one from the Pi's Bluetooth log. */
type LogLine = Omit<DebugEntry, 'id'> & { key: string };

const BLUETOOTH = 'bluetooth';

const bluetoothLine = ({ id, time, message }: BluetoothReport['log'][number]): LogLine => ({
  key: `${BLUETOOTH}-${id}`,
  time,
  lastTime: time,
  level: 'info',
  source: BLUETOOTH,
  message,
  count: 1
});

type LogView = 'all' | 'problems' | 'http' | 'bluetooth';

const IN_VIEW: Record<LogView, (line: LogLine) => boolean> = {
  all: () => true,
  problems: line => line.level !== 'info',
  http: line => line.source === 'http',
  bluetooth: line => line.source === BLUETOOTH
};

const VIEWS: readonly (readonly [view: LogView, label: string])[] = [
  ['all', 'Everything'],
  ['problems', 'Problems'],
  ['http', 'HTTP'],
  ['bluetooth', 'Bluetooth']
];
const VIEWS_OFF_KIOSK = VIEWS.filter(([view]) => view !== 'bluetooth');

const HTTP_MODES: readonly (readonly [mode: HttpLogMode, label: string])[] = [
  ['off', 'Off'],
  ['calls', 'On'],
  ['headers', 'With headers']
];

function LogRow({ line }: Readonly<{ line: LogLine }>) {
  return (
    <li className={`debug-entry debug-entry-${line.level}`}>
      <span className="debug-entry-time">{formatTime(line.lastTime)}</span>
      <span className="debug-entry-source">{line.source}</span>
      <span className="debug-entry-message">
        {line.message}
        {line.count > 1 && (
          <span className="debug-entry-count">
            {' '}
            ×{line.count} since {formatTime(line.time)}
          </span>
        )}
      </span>
    </li>
  );
}

/** What the log records besides the app's own lines: HTTP calls, of which kinds, and on the kiosk unpaired devices. */
function Recording({ bluetooth }: Readonly<{ bluetooth: BluetoothReading }>) {
  const [mode, setMode] = useState<HttpLogMode>(getHttpLogMode);
  const [muted, setMuted] = useState(getMutedHttpGroups);
  const [areKindsOpen, setAreKindsOpen] = useState(false);
  const { report, change } = bluetooth;
  const Chevron = areKindsOpen ? ChevronDown : ChevronRight;
  const recordUnpaired = async (verbose: boolean) => {
    change({ verbose });
    try {
      await setBluetoothVerbose(verbose);
    } catch (error) {
      change({ verbose: !verbose });
      debugLog('warn', BLUETOOTH, `Unpaired devices: ${errorMessage(error)}`);
    }
  };
  return (
    <>
      <div className="debug-recording">
        <span aria-hidden="true">Record HTTP</span>
        <DebugChoice
          label="Record HTTP"
          options={HTTP_MODES}
          value={mode}
          onChange={next => {
            setMode(next);
            setHttpLogMode(next);
          }}
        />
        {mode !== 'off' && (
          <button
            type="button"
            className="debug-button"
            aria-expanded={areKindsOpen}
            onClick={() => setAreKindsOpen(!areKindsOpen)}
          >
            <Chevron size={16} aria-hidden="true" />
            Kinds ({HTTP_GROUPS.length - muted.size} of {HTTP_GROUPS.length})
          </button>
        )}
        {report && (
          <DebugCheckbox
            label="Record unpaired Bluetooth"
            isOn={report.verbose}
            onChange={isOn => void recordUnpaired(isOn)}
          />
        )}
      </div>
      {mode !== 'off' && areKindsOpen && (
        <div className="debug-http-kinds" role="group" aria-label="Kinds of HTTP call to record">
          {HTTP_GROUPS.map(group => (
            <DebugCheckbox
              key={group.id}
              label={group.label}
              isOn={!muted.has(group.id)}
              onChange={isOn => {
                setHttpGroupMuted(group.id, !isOn);
                setMuted(getMutedHttpGroups());
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The log, newest first: the app's own and, on the kiosk, the Pi's Bluetooth log in with it. Above it, which lines to
 * show, and what to record. Clearing it hides the Pi's lines from before, which the Pi keeps.
 */
export default function DebugLog({ bluetooth, onKiosk }: Readonly<{ bluetooth: BluetoothReading; onKiosk: boolean }>) {
  const entries = useSyncExternalStore(subscribeDebugLog, getDebugEntries);
  const clearedAt = useSyncExternalStore(subscribeDebugLog, debugLogClearedAt);
  const [view, setView] = useState<LogView>('all');
  const lines = [
    ...entries.map(({ id, ...entry }): LogLine => ({ ...entry, key: `app-${id}` })),
    ...(bluetooth.report?.log ?? []).filter(line => line.time > clearedAt).map(line => bluetoothLine(line))
  ]
    .toReversed()
    .toSorted((a, b) => b.lastTime - a.lastTime);
  const shown = lines.filter(line => IN_VIEW[view](line));
  return (
    <DebugSection
      id="debug-log-title"
      title="Log"
      className="debug-log-section"
      actions={
        <>
          <DebugChoice
            label="Lines to show"
            options={onKiosk ? VIEWS : VIEWS_OFF_KIOSK}
            value={view}
            onChange={setView}
          />
          <button type="button" className="debug-button" onClick={() => clearDebugLog()} disabled={lines.length === 0}>
            <Trash2 size={16} aria-hidden="true" /> Clear log
          </button>
        </>
      }
    >
      <Recording bluetooth={bluetooth} />
      {shown.length === 0 ? (
        <p className="debug-empty">
          {lines.length === 0 ? 'Nothing logged since the page loaded.' : 'No lines of this kind.'}
        </p>
      ) : (
        <ol className="debug-log" aria-label="Log, newest first">
          {shown.map(line => (
            <LogRow key={line.key} line={line} />
          ))}
        </ol>
      )}
    </DebugSection>
  );
}
