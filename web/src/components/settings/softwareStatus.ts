import { AlertCircle, CheckCircle2, Download } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { versionLabel } from '../../hooks/useKioskUpdate';
import type { KioskUpdate } from '../../hooks/useKioskUpdate';
import type { Translate } from '../../i18n/translate';

/** Where the Pi's software stands, so the About page shows it with the same icon and colour. */
export type SoftwareState = 'installing' | 'ready' | 'current' | 'problem' | 'unknown';

/**
 * What the About page says about the Pi's software, from what the kiosk already knows (nothing is asked for it): an
 * install under way, an update waiting for tonight, a version that failed here, or how the update someone started
 * ended. Null when there is nothing to say.
 */
export function softwareStatus(update: KioskUpdate, t: Translate): { state: SoftwareState; text: string } | null {
  const { version, isUpdating, progress, percent, isStalled, busy, installed, failed } = update;
  if (!version) return { state: 'unknown', text: t('about.no_version') };
  if (isUpdating) {
    if (progress?.state !== 'installing') return { state: 'installing', text: t('update.checking') };
    const doing = progress.version
      ? t('update.installing_version', { version: versionLabel(progress.version) })
      : t('update.installing');
    const text = percent === null || isStalled ? doing : `${doing} ${t('update.percent_short', { percent })}`;
    return { state: 'installing', text };
  }
  if (busy) return { state: 'installing', text: t('update.installing') };
  switch (progress?.state) {
    case 'failed': {
      return { state: 'problem', text: `${t('update.failed')} ${progress.message ?? ''}`.trim() };
    }
    case 'unreachable': {
      return { state: 'problem', text: t('update.unreachable') };
    }
    case 'lost': {
      return { state: 'problem', text: t('update.lost') };
    }
    case 'unanswered': {
      return { state: 'problem', text: t('update.unanswered') };
    }
    case 'gave-up': {
      return { state: 'problem', text: t('update.gave_up') };
    }
    default:
  }
  if (installed) return { state: 'ready', text: t('about.installed', { version: versionLabel(installed) }) };
  if (failed) return { state: 'problem', text: t('about.failed', { version: versionLabel(failed) }) };
  if (progress?.state === 'done') return { state: 'current', text: t('about.up_to_date') };
  return null;
}

export const SOFTWARE_LOOK: Record<SoftwareState, { icon: LucideIcon; tone: string }> = {
  installing: { icon: Download, tone: 'status-warning' },
  ready: { icon: CheckCircle2, tone: 'status-success' },
  current: { icon: CheckCircle2, tone: 'status-success' },
  problem: { icon: AlertCircle, tone: 'status-danger' },
  unknown: { icon: AlertCircle, tone: 'text-muted' }
};
