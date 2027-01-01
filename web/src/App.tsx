import { useState } from 'react';
import { RotateCw } from 'lucide-react';
import { pageLanguage } from './i18n/language';
import { translate } from './i18n/translate';
import { getClaudeSetup } from './utils/claudeSetup';
import { isKiosk } from './utils/kiosk';
import { reloadApp } from './utils/reloadApp';
import ErrorBoundary from './components/ErrorBoundary';
import GuidedWizard from './components/setup/GuidedWizard';
import SetupWizard from './components/setup/SetupWizard';
import TabletView from './components/TabletView';

/** What fills the screen when the whole page failed to draw: the tabs are gone with it, so only loading the app again helps. */
function AppFailed() {
  const language = pageLanguage();
  return (
    <div className="app-failed">
      <p role="alert">{translate('boundary.failed', language)}</p>
      <button type="button" className="button button-primary" onClick={reloadApp}>
        <RotateCw className="lucide" aria-hidden="true" />
        {translate('boundary.reload', language)}
      </button>
    </div>
  );
}

/** The first-time setup: the one Claude runs where the debug console says so, or the ordinary one. */
function FirstSetup() {
  const [isGuided] = useState(() => isKiosk() && getClaudeSetup());
  return isGuided ? <GuidedWizard /> : <SetupWizard />;
}

// isSettingUp: a kiosk still going through its first-time setup, which the wizard covers until it is done.
export default function App({ isSettingUp = false }: Readonly<{ isSettingUp?: boolean }>) {
  return (
    <ErrorBoundary name="app" fallback={<AppFailed />}>
      {isSettingUp ? <FirstSetup /> : <TabletView />}
    </ErrorBoundary>
  );
}
