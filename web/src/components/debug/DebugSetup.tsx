import { useState } from 'react';
import { setUpAgain } from '../../countdown/setUpAgain';
import type { AgainStep } from '../../countdown/setUpAgain';
import { canKeepSetup, isSetupKept, setSetupKept } from '../../countdown/testSetup';
import { getClaudeSetup, setClaudeSetup } from '../../utils/claudeSetup';
import ConfirmButton from '../ConfirmButton';
import { DebugCheckbox, DebugSection } from './DebugParts';

/** The setup's steps after Account, in its order. */
const LATER_STEPS: readonly (readonly [step: AgainStep, label: string])[] = [
  ['spotify', 'Spotify'],
  ['soloist_sign_in', 'Pick in Spotify'],
  ['presence', 'Phone']
];

/** Whether the Pi keeps this setup, for holding the logo in the setup wizard to put it back (countdown/testSetup.ts). */
function KeepSetup() {
  const [isKept, setIsKept] = useState(isSetupKept);
  const change = async (isOn: boolean) => {
    setIsKept(isOn);
    if (!(await setSetupKept(isOn))) setIsKept(!isOn);
  };
  return (
    <DebugCheckbox
      label="Keep my setup for testing"
      note="Hold the logo in the wizard to put it back."
      isOn={isKept}
      onChange={isOn => void change(isOn)}
    />
  );
}

/**
 * Working on the setup wizard, on the kiosk: whether Claude guides the next setup, keeping this one, and going through
 * it again from one of its steps. From Account the kiosk is a new device to countdown-server (`onNewDevice`), so that
 * takes a second tap; from a later step, everything before it is left in place (countdown/setUpAgain.ts).
 */
export default function DebugSetup({
  onNewDevice,
  onReload
}: Readonly<{ onNewDevice: () => void; onReload: () => void }>) {
  const [isClaudeSetup, setIsClaudeSetup] = useState(getClaudeSetup);
  const [again, setAgain] = useState<'idle' | 'busy' | 'failed'>('idle');
  const start = async (step: AgainStep) => {
    setAgain('busy');
    if (await setUpAgain(step)) onReload();
    else setAgain('failed');
  };
  return (
    <DebugSection id="debug-setup-title" title="Setup wizard">
      <div className="debug-setup-switches">
        <DebugCheckbox
          label="Set up with Claude"
          note="Claude guides the next setup."
          isOn={isClaudeSetup}
          onChange={isOn => {
            setClaudeSetup(isOn);
            setIsClaudeSetup(isOn);
          }}
        />
        {canKeepSetup() && <KeepSetup />}
      </div>
      <div className="debug-buttons" role="group" aria-label="Set up again from">
        <span aria-hidden="true">Set up again from</span>
        <ConfirmButton
          label="Account"
          confirmLabel="Tap for new device"
          icon={null}
          onConfirm={onNewDevice}
          className="debug-button"
        />
        {canKeepSetup() &&
          LATER_STEPS.map(([step, label]) => (
            <button
              key={step}
              type="button"
              className="debug-button"
              disabled={again === 'busy'}
              onClick={() => void start(step)}
            >
              {label}
            </button>
          ))}
      </div>
      {again === 'failed' && (
        <p role="alert" className="debug-alert">
          No answer, so nothing has changed.
        </p>
      )}
    </DebugSection>
  );
}
