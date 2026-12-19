import { useRef } from 'react';
import { GripVertical, Search } from 'lucide-react';
import { useDragToReorder } from '../hooks/useDragToReorder';
import { useWholeRows } from '../hooks/useWholeRows';
import { trackKeys } from '../utils/trackKeys';
import { useT } from '../i18n/translate';
import type { QueueStatus } from '../hooks/useSpotifyQueue';
import type { Track } from '../types';
import { Artwork } from './TrackImages';

const EMPTY_QUEUE: Track[] = [];

interface TrackQueueProps {
  queue?: Track[];
  error?: string | null;
  status?: QueueStatus;
  onRetry?: () => void;
  onConnect?: () => void;
  retryAllowed?: boolean;
  /** Plays the song at this position in the queue. Without it the rows are not tappable. */
  onPlay?: (index: number) => unknown;
  /** True while playing a song is not possible (controls unavailable, or a jump is under way). */
  playDisabled?: boolean;
  /**
   * Moves the song at place `from` to place `to`. With it each row gets a handle to drag it by (only where the queue can
   * be reordered: a Sonos's can, Spotify's cannot); while playDisabled the handles are off too.
   */
  onMove?: ((from: number, to: number) => unknown) | undefined;
  /** Opens the music search, offered as one big button while the queue is empty. */
  onSearch?: (() => void) | undefined;
}

export default function TrackQueue({
  queue = EMPTY_QUEUE,
  error,
  status = 'ready',
  onRetry,
  onConnect,
  retryAllowed = true,
  onPlay,
  playDisabled = false,
  onMove,
  onSearch
}: Readonly<TrackQueueProps>) {
  const t = useT();
  const keys = trackKeys(queue);
  const listRef = useRef<HTMLDivElement>(null);
  const canMove = Boolean(onMove) && !playDisabled && queue.length > 1;
  const reorder = useDragToReorder(listRef, queue.length, canMove ? onMove : undefined);
  const panelRef = useRef<HTMLDivElement>(null);
  useWholeRows(panelRef, listRef, queue);

  let retryLabel = t('queue.waiting_retry');
  if (status === 'loading') retryLabel = t('queue.retrying');
  else if (retryAllowed) retryLabel = t('queue.retry');
  const emptyState = () => {
    switch (status) {
      case 'loading': {
        return (
          <div className="queue-empty" role="status">
            <p>{t('queue.loading')}</p>
          </div>
        );
      }
      case 'waiting': {
        return (
          <div className="queue-empty" role="status">
            <p>{t('queue.waiting')}</p>
          </div>
        );
      }
      case 'idle': {
        return (
          <div className="queue-empty">
            <h3>{t('queue.connect_hint')}</h3>
            {onConnect && (
              <button type="button" className="button button-secondary" onClick={onConnect}>
                {t('setup.connect')}
              </button>
            )}
          </div>
        );
      }
      default:
    }
    if (status === 'error' || error) {
      return (
        <div className="queue-empty">
          <h3>{t('queue.unavailable')}</h3>
          <p>{t('queue.not_loaded')}</p>
        </div>
      );
    }
    return (
      <div className="queue-empty">
        {onSearch && (
          <button type="button" className="queue-search" aria-label={t('queue.search')} onClick={onSearch}>
            <Search className="lucide" strokeWidth={1.75} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="queue-panel" ref={panelRef}>
      {error && (
        <p role="alert" className="queue-error">
          {error}
        </p>
      )}
      {status === 'waiting' && queue.length > 0 && (
        <p className="queue-status" role="status">
          {t('queue.waiting_update')}
        </p>
      )}
      {(error || status === 'waiting') && queue.length > 0 && <p className="queue-status">{t('queue.last_known')}</p>}
      {(status === 'error' || error) && onRetry && (
        <button
          type="button"
          className="button button-secondary queue-retry"
          disabled={status === 'loading' || status === 'waiting' || !retryAllowed}
          onClick={onRetry}
        >
          {retryLabel}
        </button>
      )}
      {queue.length === 0 ? (
        emptyState()
      ) : (
        <>
          <p className="queue-heading">{t('queue.up_next')}</p>
          <div
            ref={listRef}
            className={`queue-list ${reorder.dragging ? 'is-reordering' : ''}`}
            role="list"
            aria-label={t('queue.list')}
          >
            {queue.map((track, idx) => {
              const title = track.name || track.title;
              const albumArt = track.album?.images?.[0]?.url || track.albumArt;
              const artist = track.artists
                ? track.artists.map(a => a.name).join(', ')
                : track.artist || t('queue.unknown_artist');

              const { style, isDragged } = reorder.rowStyle(idx);
              return (
                <div
                  key={keys[idx]}
                  role="listitem"
                  className={`queue-track ${idx === 0 ? 'is-next' : ''} ${isDragged ? 'is-dragged' : ''}`}
                  style={style}
                >
                  <button
                    type="button"
                    className="queue-track-button"
                    disabled={!onPlay || playDisabled}
                    onClick={() => void onPlay?.(idx)}
                    aria-label={t('queue.play', { title: String(title), artist })}
                  >
                    <span className="queue-play queue-number">{String(idx + 1).padStart(2, '0')}</span>
                    <Artwork className="queue-art" src={albumArt} alt="" />
                    <div className="queue-track-copy">
                      <div className="queue-title">
                        <h3 title={title}>{title}</h3>
                        {idx === 0 && <span className="next-label">{t('queue.next')}</span>}
                      </div>
                      <p title={artist}>{artist}</p>
                    </div>
                  </button>
                  {onMove && (
                    <button
                      type="button"
                      className="queue-move"
                      disabled={!canMove}
                      aria-label={t('countdown.move', { name: String(title) })}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      {...reorder.handleProps(idx)}
                    >
                      <GripVertical size={20} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
