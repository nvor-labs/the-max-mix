import { Component, useId } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { useT } from '../i18n/translate';
import { debugLog } from '../utils/debugLog';
import { reloadApp } from '../utils/reloadApp';
import Modal from './Modal';

/** How many of the component stack's lines the log keeps: the nearest components say where it failed. */
const STACK_LINES = 8;

/**
 * Whether `error` is a lazy part of the app (a dynamic import) that could not be fetched, as when an update replaced the
 * app's files: Chromium's message, Firefox's, Safari's and that of Vite's preload helper. React keeps a lazy
 * component's failed import, so only loading the app again fetches it afresh.
 */
function isNotLoaded(error: unknown): boolean {
  return (
    error instanceof Error &&
    /dynamically imported module|Importing a module script failed|Unable to preload/i.test(error.message)
  );
}

/** The error and the components it failed in, for the log. */
function describe(error: unknown, componentStack: string | null | undefined): string {
  const what = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
  const where = (componentStack ?? '').trim().split('\n').slice(0, STACK_LINES).join('\n');
  return where ? `${what}\n${where}` : what;
}

/** What shows in place of what failed: a line saying so and a large button to try again, or to load the app again. */
function Failed({ notLoaded, onRetry }: Readonly<{ notLoaded: boolean; onRetry: () => void }>) {
  const t = useT();
  return (
    <div className="tab-failed">
      <p role="alert">{t(notLoaded ? 'boundary.not_loaded' : 'boundary.failed')}</p>
      <button type="button" className="button button-secondary" onClick={notLoaded ? reloadApp : onRetry}>
        <RotateCw className="lucide" aria-hidden="true" />
        {t(notLoaded ? 'boundary.reload' : 'common.try_again')}
      </button>
    </div>
  );
}

/**
 * What shows in place of a sheet that failed: the same words and button in a dialog of its own, with one to close it,
 * so the tab behind keeps its room and the sheet can be put away.
 */
function FailedSheet({
  notLoaded,
  onRetry,
  onDismiss
}: Readonly<{ notLoaded: boolean; onRetry: () => void; onDismiss: () => void }>) {
  const t = useT();
  const messageId = useId();
  return (
    <Modal
      labelledBy={messageId}
      onClose={onDismiss}
      className="app-modal-panel search-dialog border rounded-3xl p-6 shadow-2xl text-left select-none"
    >
      <p id={messageId} role="alert" className="text-lg">
        {t(notLoaded ? 'boundary.not_loaded' : 'boundary.failed')}
      </p>
      <div className="search-dialog-actions">
        <button type="button" className="button button-secondary" onClick={onDismiss}>
          {t('common.close')}
        </button>
        <button type="button" className="button button-primary" onClick={notLoaded ? reloadApp : onRetry}>
          <RotateCw className="lucide" aria-hidden="true" />
          {t(notLoaded ? 'boundary.reload' : 'common.try_again')}
        </button>
      </div>
    </Modal>
  );
}

interface Props {
  /** What it holds, such as a tab's id: the source of the error in the debug log, and so in the Pi's journal. */
  name: string;
  /** When this changes (another tab or person), what failed is drawn again by itself. */
  resetKey?: unknown;
  /**
   * Closes what it holds (a sheet): given, the message shows in a dialog with a button that calls this, rather than in
   * the page, where it would take room from the tab behind.
   */
  onDismiss?: () => void;
  /** Shows in place of what it holds when that fails, instead of the message and its button. */
  fallback?: ReactNode;
  children?: ReactNode;
}

interface State {
  failed: boolean;
  notLoaded: boolean;
  resetKey: unknown;
}

/**
 * Keeps an error in what it holds (a tab) from taking the whole app down with it: React unmounts every component when
 * one fails to draw, which leaves the kiosk blank until the kiosk service restarts Chromium. It shows a message and a
 * button in its place instead, and logs the error. Tapping the button draws it again; when a lazy part of the app could
 * not be fetched, it loads the app again instead.
 */
export default class ErrorBoundary extends Component<Props, State> {
  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failed: true, notLoaded: isNotLoaded(error) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return Object.is(props.resetKey, state.resetKey)
      ? null
      : { failed: false, notLoaded: false, resetKey: props.resetKey };
  }

  private readonly retry = () => {
    this.setState({ failed: false, notLoaded: false });
  };

  private readonly dismiss = () => {
    this.setState({ failed: false, notLoaded: false });
    this.props.onDismiss?.();
  };

  override state: State = { failed: false, notLoaded: false, resetKey: this.props.resetKey };

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    debugLog('error', this.props.name, describe(error, info.componentStack));
  }

  override render(): ReactNode {
    // What it holds was unmounted when it failed, so drawing it again mounts it afresh.
    const { failed, notLoaded } = this.state;
    let fallback: ReactNode = this.props.fallback;
    if (fallback === undefined && this.props.onDismiss) {
      fallback = <FailedSheet notLoaded={notLoaded} onRetry={this.retry} onDismiss={this.dismiss} />;
    } else if (fallback === undefined) {
      fallback = <Failed notLoaded={notLoaded} onRetry={this.retry} />;
    }
    return failed ? fallback : this.props.children;
  }
}
