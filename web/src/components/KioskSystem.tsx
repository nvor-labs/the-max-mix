import { Power, RefreshCw, RotateCw } from 'lucide-react';
import type { KioskUpdate } from '../hooks/useKioskUpdate';
import { rebootPi, restartKiosk } from '../utils/kiosk';
import { useT } from '../i18n/translate';
import ConfirmButton from './ConfirmButton';
import { SOFTWARE_LOOK, softwareStatus } from './settings/softwareStatus';

/**
 * The kiosk's own section of the settings: which release (or channel and commit) the Pi runs, on the beta channel or
 * not, what its updates are
 * doing, restart and reboot. The button beside the version checks the channel and installs anything newer in the
 * background, while the tablet stays usable; the "Restarting to update" countdown (RestartCountdown) follows.
 */
export default function KioskSystem({ update }: Readonly<{ update: KioskUpdate }>) {
  const { version, release, channel, isUpdating, busy, progress, percent, isStalled, start } = update;
  const t = useT();
  const status = softwareStatus(update, t);
  const look = status && SOFTWARE_LOOK[status.state];
  const StatusIcon = look?.icon;
  // A percentage while an install someone started says one; otherwise the bar only shows that it is at work.
  const installing = isUpdating ? progress?.state === 'installing' : busy;
  const counted = isUpdating && percent !== null && !isStalled ? percent : null;

  return (
    <div className="settings-stack">
      <div className="settings-box flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="settings-box-title">
            {t('about.pi_software')}{' '}
            {version && (
              <span className="font-mono text-muted">{release ? version.ref : `${version.ref} ${version.commit}`}</span>
            )}
            {/* A beta release's name says beta too, but the channel stays beta on the stable release it becomes. */}
            {channel === 'beta' && <span className="text-muted"> · {t('about.beta_channel')}</span>}
          </div>
          {/* Always in the page, so a screen reader hears what it comes to say. */}
          <div role="status">
            {status && look && StatusIcon && (
              <p className={`settings-status ${look.tone}`}>
                <StatusIcon className="settings-status-icon" aria-hidden="true" />
                <span>{status.text}</span>
              </p>
            )}
          </div>
          {installing && (
            // With no value the bar is indeterminate: it moves, to show the install is at work, and says no percentage.
            <progress
              className="update-progress"
              max={100}
              value={counted ?? undefined}
              aria-label={counted === null ? t('update.working') : t('update.percent', { percent: counted })}
            />
          )}
        </div>
        <button
          type="button"
          onClick={start}
          disabled={!version || isUpdating || busy}
          aria-label={t('about.check')}
          className="modal-icon-button shrink-0 rounded-full border press-deep flex items-center justify-center transition-all"
        >
          <RefreshCw className={`w-6 h-6 ${isUpdating ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>
      <div className="flex gap-3">
        <ConfirmButton
          label={t('about.restart')}
          confirmLabel={t('about.restart_confirm')}
          icon={<RotateCw className="w-5 h-5 shrink-0" aria-hidden="true" />}
          onConfirm={restartKiosk}
        />
        <ConfirmButton
          label={t('about.reboot')}
          confirmLabel={t('about.reboot_confirm')}
          icon={<Power className="w-5 h-5 shrink-0" aria-hidden="true" />}
          onConfirm={rebootPi}
        />
      </div>
    </div>
  );
}
