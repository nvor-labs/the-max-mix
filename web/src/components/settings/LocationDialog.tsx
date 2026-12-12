import { useId } from 'react';
import { locationPageUrl } from '../../../../vendor/countdown-api/src/countdown_api/client';
import { deviceCredentials } from '../../countdown/registration';
import { countdownServer } from '../../countdown/server';
import { useT } from '../../i18n/translate';
import Modal from '../Modal';
import QrCode from '../QrCode';

/** The settings site's page that sends the owner's phone to the wizard's location step, or null with no site. */
function page(): string | null {
  const site = countdownServer();
  const deviceId = deviceCredentials()?.deviceId;
  return site && deviceId ? locationPageUrl(site, { device_id: deviceId }).href : null;
}

/**
 * Set location: a QR code the owner scans with their phone, which runs the setup's location step alone there (the
 * phone finds where it is, they pick their postcode and tick their stops). The kiosk learns of the new location from
 * its config, which General settings reloads while this is open, and closes it then.
 */
export default function LocationDialog({ onClose }: Readonly<{ onClose: () => void }>) {
  const t = useT();
  const titleId = useId();
  const code = page();
  return (
    <Modal
      labelledBy={titleId}
      onClose={onClose}
      className="app-modal-panel search-dialog border rounded-3xl p-6 shadow-2xl text-left select-none"
    >
      <div className="modal-header">
        <h3 id={titleId} className="text-lg font-semibold">
          {t('general.set_location')}
        </h3>
      </div>
      {code ? (
        <div className="location-dialog-body">
          <p className="text-muted">{t('general.set_location_scan')}</p>
          <QrCode text={code} className="location-dialog-code" label={t('general.set_location_code')} />
        </div>
      ) : (
        <p role="alert" className="text-muted py-2">
          {t('general.set_location_unavailable')}
        </p>
      )}
      <div className="search-dialog-actions">
        <button type="button" onClick={onClose} className="button button-secondary">
          {t('common.cancel')}
        </button>
      </div>
    </Modal>
  );
}
