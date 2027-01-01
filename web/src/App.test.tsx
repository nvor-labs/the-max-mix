import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { translate } from './i18n/translate';
import { setClaudeSetup } from './utils/claudeSetup';
import { reloadApp } from './utils/reloadApp';
import App from './App';

const tablet = vi.hoisted(() => ({ fails: false }));
vi.mock('./components/TabletView', () => ({
  default: () => {
    if (tablet.fails) throw new Error('The page broke');
    return <div>tablet-view</div>;
  }
}));
vi.mock('./utils/reloadApp', () => ({ reloadApp: vi.fn() }));
vi.mock('./components/setup/SetupWizard', () => ({
  default: () => <div>setup-wizard</div>
}));
vi.mock('./components/setup/GuidedWizard', () => ({
  default: () => <div>guided-wizard</div>
}));

describe('App', () => {
  it('renders the tablet view', () => {
    render(<App />);
    expect(screen.getByText('tablet-view')).toBeInTheDocument();
    expect(screen.queryByText('setup-wizard')).not.toBeInTheDocument();
  });

  it('shows only the setup wizard while the kiosk is being set up', () => {
    render(<App isSettingUp />);
    expect(screen.getByText('setup-wizard')).toBeInTheDocument();
    expect(screen.queryByText('tablet-view')).not.toBeInTheDocument();
  });

  it('has Claude run the setup instead on a kiosk whose debug console says so', () => {
    setClaudeSetup(true);
    const { unmount } = render(<App isSettingUp />);
    // Not off the kiosk.
    expect(screen.getByText('setup-wizard')).toBeInTheDocument();
    unmount();
    history.replaceState(null, '', '/?kiosk=1');
    render(<App isSettingUp />);
    expect(screen.getByText('guided-wizard')).toBeInTheDocument();
    expect(screen.queryByText('setup-wizard')).not.toBeInTheDocument();
    setClaudeSetup(false);
    history.replaceState(null, '', '/');
  });

  it('fills the screen with a button that loads the app again when the whole page fails to draw', () => {
    tablet.fails = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<App />);
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong here.');
    expect(document.querySelector('.app-failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reloadApp).toHaveBeenCalledOnce();
    tablet.fails = false;
  });

  it('says so in the language the page was in', () => {
    tablet.fails = true;
    document.documentElement.lang = 'nb-NO';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<App />);
    expect(screen.getByRole('alert')).toHaveTextContent(translate('boundary.failed', 'nb'));
    expect(screen.getByRole('button', { name: translate('boundary.reload', 'nb') })).toBeInTheDocument();
    document.documentElement.lang = '';
    tablet.fails = false;
  });
});
