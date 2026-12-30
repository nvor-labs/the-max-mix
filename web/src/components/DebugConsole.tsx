import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { X, Bug, RotateCw, Trash2, KeyRound, ChevronDown, ChevronRight, Eraser } from 'lucide-react';
import { appVersion } from '../config/runtimeConfig';
import { canKeepSetup, isSetupKept, setSetupKept } from '../countdown/testSetup';
import { forgetDeviceConfig } from '../countdown/config';
import { deviceCredentials, forgetRegistration, resetOAuthClient } from '../countdown/registration';
import { setUpAgain } from '../countdown/setUpAgain';
import type { AgainStep } from '../countdown/setUpAgain';
import { forgetActivePerson } from '../spotify/auth';
import { clearDebugLog, getDebugEntries, subscribeDebugLog } from '../utils/debugLog';
import type { DebugEntry } from '../utils/debugLog';
import { forgetOnPi } from '../utils/forgetOnPi';
import { getHttpLogMode, getMutedHttpGroups, HTTP_GROUPS, setHttpGroupMuted, setHttpLogMode } from '../utils/httpLog';
import type { HttpLogMode } from '../utils/httpLog';
import { useSpotifyPolling } from '../hooks/useSpotifyPolling';
import { setPollSpotify } from '../spotify/polling';
import { getClaudeSetup, setClaudeSetup } from '../utils/claudeSetup';
import { factoryReset, isKiosk, tailscaleState } from '../utils/kiosk';
import type { TailscaleState } from '../utils/kiosk';
import { useT } from '../i18n/translate';
import BluetoothDebug from './BluetoothDebug';
import Modal from './Modal';

export type DebugStatus = readonly (readonly [label: string, value: string])[];

const formatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function EntryRow({ entry }: Readonly<{ entry: DebugEntry }>) {
  return (
    <li className={`debug-entry debug-entry-${entry.level}`}>
      <span className="debug-entry-time">{formatTime(entry.lastTime)}</span>
      <span className="debug-entry-source">{entry.source}</span>
      <span className="debug-entry-message">
        {entry.message}
        {entry.count > 1 && (
          <span className="debug-entry-count">
            {' '}
            ×{entry.count} since {formatTime(entry.time)}
          </span>
        )}
      </span>
    </li>
  );
}

const STATUS_OPEN_KEY = 'maxmix.debugStatusOpen';

/** Whether the status panel was left open last time; storage can be unavailable, which reads as closed. */
function readStatusOpen(): boolean {
  try {
    return localStorage.getItem(STATUS_OPEN_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveStatusOpen(isOpen: boolean): void {
  try {
    if (isOpen) localStorage.setItem(STATUS_OPEN_KEY, 'true');
    else localStorage.removeItem(STATUS_OPEN_KEY);
  } catch {
    // Not remembered, which only means it opens closed next time.
  }
}

/** A button in the options row that shows or hides a panel below it. */
function ToggleButton({
  isOpen,
  onToggle,
  children
}: Readonly<{ isOpen: boolean; onToggle: () => void; children: ReactNode }>) {
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  return (
    <button type="button" className="debug-toggle" aria-expanded={isOpen} onClick={onToggle}>
      <Chevron size={14} aria-hidden="true" />
      {children}
    </button>
  );
}

/** Whether the Pi keeps this setup, for holding the logo in the setup wizard to put it back (countdown/testSetup.ts). */
function KeepSetup() {
  const [isKept, setIsKept] = useState(isSetupKept);
  const change = async (isOn: boolean) => {
    setIsKept(isOn);
    if (!(await setSetupKept(isOn))) setIsKept(!isOn);
  };
  return (
    <label>
      <input type="checkbox" checked={isKept} onChange={event => void change(event.target.checked)} />
      Keep my setup for testing (hold the logo in the wizard to restore it)
    </label>
  );
}

const AGAIN_FROM: readonly (readonly [step: AgainStep, label: string])[] = [
  ['spotify', 'Spotify'],
  ['soloist_sign_in', 'Pick in Spotify'],
  ['presence', 'Phone']
];

/** Goes through the setup again from one of its steps, with everything before it left in place (countdown/setUpAgain.ts). */
function SetUpAgain({ onReload }: Readonly<{ onReload: () => void }>) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const start = async (step: AgainStep) => {
    setState('busy');
    if (await setUpAgain(step)) onReload();
    else setState('failed');
  };
  return (
    <div className="debug-options-again" role="group" aria-label="Set up again from">
      Set up again from
      {AGAIN_FROM.map(([step, label]) => (
        <button
          key={step}
          type="button"
          className="debug-toggle"
          disabled={state === 'busy'}
          onClick={() => void start(step)}
        >
          {label}
        </button>
      ))}
      {state === 'failed' && (
        <p role="alert" className="debug-options-alert">
          No answer, so nothing has changed.
        </p>
      )}
    </div>
  );
}

/**
 * The options in one row above the log: the status panel's toggle; whether the app reads Spotify on a timer to keep up
 * with changes made elsewhere (unticked, playback is read when the page opens and after each button press only: the
 * way to stop the calls when something makes too many of them); and logging every HTTP call, with or without headers,
 * and which kinds of call to log. The status and the kinds of call open in panels under the row. On the kiosk, also
 * whether Claude guides its next setup, and what is for testing it: keeping this one, and going through it again.
 */
function LogOptions({ status, onReload }: Readonly<{ status: DebugStatus; onReload: () => void }>) {
  const { enabled: isPolling, quotaExceeded } = useSpotifyPolling();
  const [isStatusOpen, setIsStatusOpen] = useState(readStatusOpen);
  const [areGroupsOpen, setAreGroupsOpen] = useState(false);
  const [mode, setMode] = useState<HttpLogMode>(getHttpLogMode);
  const [muted, setMuted] = useState(getMutedHttpGroups);
  const [isClaudeSetup, setIsClaudeSetup] = useState(getClaudeSetup);
  const toggleStatus = () => {
    saveStatusOpen(!isStatusOpen);
    setIsStatusOpen(!isStatusOpen);
  };
  const change = (next: HttpLogMode) => {
    setMode(next);
    setHttpLogMode(next);
  };
  const toggleGroup = (id: string, isLogged: boolean) => {
    setHttpGroupMuted(id, !isLogged);
    setMuted(getMutedHttpGroups());
  };
  return (
    <>
      <div className="debug-options">
        <ToggleButton isOpen={isStatusOpen} onToggle={toggleStatus}>
          Status
        </ToggleButton>
        <label>
          <input type="checkbox" checked={isPolling} onChange={event => setPollSpotify(event.target.checked)} />
          Poll Spotify for updates
        </label>
        <label>
          <input
            type="checkbox"
            checked={mode !== 'off'}
            onChange={event => change(event.target.checked ? 'calls' : 'off')}
          />
          Log every HTTP call and response
        </label>
        <label>
          <input
            type="checkbox"
            checked={mode === 'headers'}
            disabled={mode === 'off'}
            onChange={event => change(event.target.checked ? 'headers' : 'calls')}
          />
          Include headers
        </label>
        {isKiosk() && (
          <label>
            <input
              type="checkbox"
              checked={isClaudeSetup}
              onChange={event => {
                setClaudeSetup(event.target.checked);
                setIsClaudeSetup(event.target.checked);
              }}
            />
            Set up with Claude
          </label>
        )}
        {canKeepSetup() && <KeepSetup />}
        {canKeepSetup() && <SetUpAgain onReload={onReload} />}
        {mode !== 'off' && (
          <ToggleButton isOpen={areGroupsOpen} onToggle={() => setAreGroupsOpen(!areGroupsOpen)}>
            Calls to log ({HTTP_GROUPS.length - muted.size} of {HTTP_GROUPS.length})
          </ToggleButton>
        )}
        {quotaExceeded && (
          <p className="debug-options-alert">Stopped: Spotify’s quota is used up. Restart the app to poll again.</p>
        )}
      </div>
      {mode !== 'off' && areGroupsOpen && (
        <div className="debug-options debug-http-groups">
          {HTTP_GROUPS.map(group => (
            <label key={group.id}>
              <input
                type="checkbox"
                checked={!muted.has(group.id)}
                onChange={event => toggleGroup(group.id, event.target.checked)}
              />
              {group.label}
            </label>
          ))}
        </div>
      )}
      {isStatusOpen && (
        <dl className="debug-status">
          {status.map(([label, value]) => (
            <div key={label} className={value.length > 40 ? 'debug-status-wide' : undefined}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

type DebugTab = 'log' | 'bluetooth';

/** Whether the Pi is on the owner's tailnet, asked once as the console opens on the kiosk; null off it. */
function useTailscaleState(): TailscaleState | null {
  const [state, setState] = useState<TailscaleState | null>(() => (isKiosk() ? 'unknown' : null));
  useEffect(() => {
    if (!isKiosk()) return;
    const controller = new AbortController();
    void tailscaleState(controller.signal).then(answer => {
      if (!controller.signal.aborted) setState(answer);
    });
    return () => controller.abort();
  }, []);
  return state;
}

/** How long the factory reset's first tap waits for the second. */
const RESET_CONFIRM_MS = 4000;

/**
 * Factory reset, on a second tap within a few seconds so a stray touch never wipes the Pi: an image-based Pi logs out of
 * Tailscale, wipes everything it keeps but its name and settings, and reboots into its first start (kiosk-reset).
 */
function FactoryResetButton({ onConfirm }: Readonly<{ onConfirm: () => void }>) {
  const [isArmed, setIsArmed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  return (
    <button
      type="button"
      onClick={() => {
        clearTimeout(timerRef.current);
        if (isArmed) {
          setIsArmed(false);
          onConfirm();
          return;
        }
        setIsArmed(true);
        timerRef.current = setTimeout(() => setIsArmed(false), RESET_CONFIRM_MS);
      }}
    >
      <Eraser size={14} aria-hidden="true" /> {isArmed ? 'Tap again to reset' : 'Factory reset'}
    </button>
  );
}

const TABS: readonly (readonly [tab: DebugTab, label: string])[] = [
  ['log', 'Log'],
  ['bluetooth', 'Bluetooth']
];

function DebugConsolePanel({
  onClose,
  status,
  onReload,
  onRegisterAgain,
  onFactoryReset
}: Readonly<{
  onClose: () => void;
  status: DebugStatus;
  onReload: () => void;
  onRegisterAgain: () => void;
  onFactoryReset: () => void;
}>) {
  const entries = useSyncExternalStore(subscribeDebugLog, getDebugEntries);
  const [tab, setTab] = useState<DebugTab>('log');
  const t = useT();
  const tailscale = useTailscaleState();
  const rows: DebugStatus = [
    ['Version', appVersion()],
    ...status,
    ...(tailscale ? ([[t('debug.tailscale'), t(`debug.tailscale.${tailscale}`)]] as const) : []),
    ['Device ID', deviceCredentials()?.deviceId ?? 'Not registered'],
    ['Browser', navigator.userAgent]
  ];

  return (
    <Modal labelledBy="debug-console-title" onClose={onClose} className="debug-console">
      <header className="debug-console-header">
        <Bug size={16} aria-hidden="true" />
        <h2 id="debug-console-title">Debug console</h2>
        {isKiosk() && (
          <div className="debug-console-tabs" role="tablist" aria-label="Debug console sections">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`debug-tab-${id}`}
                aria-selected={tab === id}
                aria-controls={`debug-panel-${id}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="debug-console-actions">
          {tab === 'log' && (
            <button type="button" onClick={clearDebugLog} disabled={entries.length === 0}>
              <Trash2 size={14} aria-hidden="true" /> Clear log
            </button>
          )}
          <button type="button" onClick={onReload}>
            <RotateCw size={14} aria-hidden="true" /> Reload page
          </button>
          {isKiosk() && (
            <button type="button" onClick={onRegisterAgain}>
              <KeyRound size={14} aria-hidden="true" /> Register again
            </button>
          )}
          {isKiosk() && <FactoryResetButton onConfirm={onFactoryReset} />}
          <button
            type="button"
            data-modal-autofocus
            onClick={onClose}
            aria-label="Close debug console"
            className="debug-console-close"
          >
            <X size={16} />
          </button>
        </div>
      </header>
      {tab === 'bluetooth' ? (
        <div
          className="debug-console-panel"
          role="tabpanel"
          id="debug-panel-bluetooth"
          aria-labelledby="debug-tab-bluetooth"
        >
          <BluetoothDebug />
        </div>
      ) : (
        <div
          className="debug-console-panel"
          {...(isKiosk() && { role: 'tabpanel', id: 'debug-panel-log', 'aria-labelledby': 'debug-tab-log' })}
        >
          <LogOptions status={rows} onReload={onReload} />
          {entries.length === 0 ? (
            <p className="debug-empty">Nothing logged since the page loaded.</p>
          ) : (
            <ol className="debug-log" aria-label="Log, newest first">
              {entries.toReversed().map(entry => (
                <EntryRow key={entry.id} entry={entry} />
              ))}
            </ol>
          )}
        </div>
      )}
    </Modal>
  );
}

const reloadPage = () => location.reload();

/**
 * Forgets the kiosk's device ID, secret and config, and the active person, whose Spotify sign-in the setup would skip
 * otherwise; the other people stay. Has the Pi forget the OAuth client it keeps for that device, and that person's phone
 * and Soloist session, so the app starts again as a new screen to countdown-server. Resolves once the Pi has answered
 * (or hasn't in a few seconds): the page is loaded again after this, which would cut the requests off.
 */
async function forgetDevice(): Promise<void> {
  forgetRegistration();
  forgetDeviceConfig();
  const person = forgetActivePerson();
  await Promise.all([resetOAuthClient(), person && forgetOnPi(person)]);
}

/** A full-screen view of the app's state and recent log, opened by a hidden gesture on the kiosk. */
export default function DebugConsole({
  isOpen,
  onClose,
  status,
  onReload = reloadPage,
  onRegisterAgain,
  onFactoryReset
}: Readonly<{
  isOpen: boolean;
  onClose: () => void;
  status: DebugStatus;
  onReload?: () => void;
  onRegisterAgain?: () => void;
  onFactoryReset?: () => void;
}>) {
  return isOpen ? (
    <DebugConsolePanel
      onClose={onClose}
      status={status}
      onReload={onReload}
      onRegisterAgain={
        onRegisterAgain ??
        (() => {
          void forgetDevice().then(onReload);
        })
      }
      onFactoryReset={onFactoryReset ?? (() => factoryReset())}
    />
  ) : null;
}
