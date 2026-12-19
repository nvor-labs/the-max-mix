import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import { MicVocal, RotateCcw } from 'lucide-react';
import { useLyrics } from '../hooks/useLyrics';
import type { LyricsLookup } from '../hooks/useLyrics';
import { activeLineIndex } from '../lyrics/lrc';
import type { LyricsProvider, SyncedLine } from '../lyrics/types';
import type { Track } from '../types';
import { getLyricsStyle, lyricsScale, subscribeLyricsStyle } from '../utils/lyricsStyle';
import { useT } from '../i18n/translate';

interface LyricsPanelProps {
  track?: Track | undefined;
  progressMs: number;
  /** Whether the song is playing, so the lyrics can move on between position updates. */
  playing?: boolean;
  /** Sync mode (started from the Lyrics button): every line is a button, and tapping the one being sung moves the song's timing to match. */
  syncing?: boolean;
  /** Called once a tap in sync mode has moved the song's timing, to end the mode. */
  onSynced?: () => void;
  /** False while the panel is out of sight, so a hidden panel looks nothing up. */
  shown?: boolean;
  /** The song's lyrics when the parent already looks them up, so the panel does not look them up a second time. */
  lookup?: LyricsLookup;
  provider?: LyricsProvider;
}

/** React keys for lyric lines: the words plus an occurrence counter, since choruses repeat. */
function lineKeys(lines: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return lines.map(line => {
    const occurrence = seen.get(line) ?? 0;
    seen.set(line, occurrence + 1);
    return `${line}#${occurrence}`;
  });
}

/** After this long without touching the lyrics, they follow the song again. */
const FOLLOW_RESUME_MS = 8000;

/** Keeps an empty plain line at full height. */
const NO_BREAK_SPACE = '\u{A0}';
/** Stands in for an empty synced line: an instrumental break. */
const MUSIC_NOTE = '\u{266A}';

/** The speakers play a little behind the reported position, so each line lights up this much ahead of its timestamp. */
const LYRICS_LEAD_MS = 500;

/** The furthest a tap in sync mode moves the lyrics' timing, so a slip of the finger cannot throw them far off. */
const MAX_SYNC_SHIFT_MS = 10_000;

/** How often the lyrics work out the position between the player's own updates, which come about once a second. */
const SMOOTH_STEP_MS = 100;
/** The furthest the lyrics run on from the last position update, in case updates stop without a pause. */
const MAX_RUN_ON_MS = 2000;

/** Where `positionMs` is in the lyrics: the line being sung and how many of its timed words are lit. */
function placeOf(lines: readonly SyncedLine[], positionMs: number): string {
  const line = activeLineIndex(lines, positionMs);
  const reached = lines[line]?.words?.filter(word => word.timeMs <= positionMs).length ?? 0;
  return `${String(line)}:${String(reached)}`;
}

/**
 * The position the synced `lines` are drawn at: the playback position `aheadMs` early, moved on between the player's
 * once-a-second updates while the song is `running`, so that lines and words light up on time rather than at the next
 * update. It changes between updates only when a line or a word lights up, so the list is not drawn again ten times a
 * second. `smoothNow` is the moved-on playback position at this moment, for a tap.
 */
function useLyricsPosition(
  lines: readonly SyncedLine[] | undefined,
  progressMs: number,
  aheadMs: number,
  running: boolean
): { positionMs: number; smoothNow: () => number } {
  const [tick, setTick] = useState({ progressMs, aheadMs, positionMs: progressMs + aheadMs });
  const startRef = useRef(0);
  useEffect(() => {
    const start = performance.now();
    startRef.current = start;
    if (!running || !lines) return;
    let place = placeOf(lines, progressMs + aheadMs);
    const timer = setInterval(() => {
      const positionMs = progressMs + Math.min(performance.now() - start, MAX_RUN_ON_MS) + aheadMs;
      const next = placeOf(lines, positionMs);
      if (next === place) return;
      place = next;
      setTick({ progressMs, aheadMs, positionMs });
    }, SMOOTH_STEP_MS);
    return () => clearInterval(timer);
  }, [lines, progressMs, aheadMs, running]);
  const isCurrent = running && tick.progressMs === progressMs && tick.aheadMs === aheadMs;
  return {
    positionMs: isCurrent ? tick.positionMs : progressMs + aheadMs,
    smoothNow: () => (running ? progressMs + Math.min(performance.now() - startRef.current, MAX_RUN_ON_MS) : progressMs)
  };
}

function EmptyState({ title, text }: Readonly<{ title: string; text: string }>) {
  return (
    <div className="queue-empty">
      <div className="empty-record">
        <MicVocal size={28} strokeWidth={1.25} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

function LyricsPanelContent({
  track,
  progressMs,
  playing = false,
  syncing = false,
  onSynced,
  shown = true,
  lookup,
  provider
}: Readonly<LyricsPanelProps>) {
  const t = useT();
  const own = useLyrics(track, shown && !lookup, provider);
  const { status, lyrics, error, retry } = lookup ?? own;
  // Settings > Spotify > Synced Lyrics: the type size and alignment, which apply the moment they change.
  const look = useSyncExternalStore(subscribeLyricsStyle, getLyricsStyle);
  // A tap in sync mode moves this song's lyrics earlier or later; the panel is remade for every song, so it starts at 0.
  const [shiftMs, setShiftMs] = useState(0);
  const synced = lyrics?.kind === 'synced' ? lyrics.lines : undefined;
  const { positionMs: position, smoothNow } = useLyricsPosition(
    synced,
    progressMs,
    LYRICS_LEAD_MS + shiftMs,
    playing && shown
  );
  // An empty synced line is an instrumental break.
  const lines = useMemo(() => {
    if (lyrics?.kind === 'synced') return lyrics.lines.map(line => line.text || MUSIC_NOTE);
    return lyrics?.kind === 'plain' ? lyrics.lines : [];
  }, [lyrics]);
  const keys = useMemo(() => lineKeys(lines), [lines]);
  const listRef = useRef<HTMLOListElement | null>(null);
  const [isFollowing, setIsFollowing] = useState(true);
  // The same as isFollowing, but set the moment the reader touches the list. A line change rendered just before the touch
  // runs its scroll effect just after it, with the old isFollowing; this stops that scroll from undoing the reader's.
  const followingRef = useRef(true);
  const active = lyrics?.kind === 'synced' ? activeLineIndex(lyrics.lines, position) : -1;

  useEffect(() => {
    const list = listRef.current;
    if (!list || lyrics?.kind !== 'synced') return;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    // Reading pauses the following; leaving the lyrics alone for a while picks it up again.
    const pauseFollow = () => {
      followingRef.current = false;
      setIsFollowing(false);
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        followingRef.current = true;
        setIsFollowing(true);
      }, FOLLOW_RESUME_MS);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) pauseFollow();
    };
    list.addEventListener('wheel', pauseFollow, { passive: true });
    list.addEventListener('pointerdown', pauseFollow);
    list.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(resumeTimer);
      list.removeEventListener('wheel', pauseFollow);
      list.removeEventListener('pointerdown', pauseFollow);
      list.removeEventListener('keydown', onKeyDown);
    };
  }, [lyrics]);

  // The line being sung sits one line above the middle, so one more of the lines still to come shows below it. The list is
  // positioned, so a line's offsetTop is measured from the list's top.
  useEffect(() => {
    const list = listRef.current;
    const line = list?.children[Math.max(0, active)];
    if (!isFollowing || !list || !followingRef.current || lyrics?.kind !== 'synced' || !(line instanceof HTMLElement)) {
      return;
    }
    list.scrollTop = line.offsetTop - list.clientHeight / 2 - line.clientHeight / 2;
  }, [active, lyrics, isFollowing]);

  /** Sync mode: the tapped line is the one being sung now, so the timing moves to match, and the mode ends. */
  const syncTo = (lineMs: number) => {
    const shift = lineMs - (smoothNow() + LYRICS_LEAD_MS);
    setShiftMs(Math.max(-MAX_SYNC_SHIFT_MS, Math.min(MAX_SYNC_SHIFT_MS, shift)));
    onSynced?.();
    followingRef.current = true;
    setIsFollowing(true);
  };

  const body = () => {
    switch (status) {
      case 'idle': {
        return <EmptyState title={t('lyrics.idle_title')} text={t('lyrics.idle_text')} />;
      }
      case 'loading': {
        return (
          <div className="queue-empty" role="status">
            <p>{t('lyrics.looking')}</p>
          </div>
        );
      }
      case 'error': {
        return (
          <div className="queue-empty">
            <p role="alert" className="queue-error">
              {error}
            </p>
            <button type="button" className="button button-secondary" onClick={retry}>
              <RotateCcw size={14} /> {t('common.try_again')}
            </button>
          </div>
        );
      }
      default:
    }
    if (!lyrics) {
      return <EmptyState title={t('lyrics.none_title')} text={t('lyrics.none_text')} />;
    }
    if (lyrics.kind === 'instrumental') {
      return <EmptyState title={t('lyrics.instrumental_title')} text={t('lyrics.instrumental_text')} />;
    }
    const songTitle = track?.name || track?.title;
    return (
      <ol
        ref={listRef}
        className={`lyrics-list ${lyrics.kind === 'synced' ? 'is-synced' : ''}`}
        style={{ '--lyrics-scale': lyricsScale(look.size), textAlign: look.align } as CSSProperties}
        data-following={isFollowing}
        data-syncing={syncing}
        // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- Keyboard users need focus for native list scrolling.
        tabIndex={0}
        aria-label={songTitle ? t('lyrics.of', { title: songTitle }) : t('lyrics.of_this_song')}
      >
        {lines.map((line, idx) => {
          // The line being sung lights up word by word when its source times each word, otherwise all at once.
          const words = idx === active && lyrics.kind === 'synced' ? lyrics.lines[idx]?.words : undefined;
          const lineMs = lyrics.kind === 'synced' ? lyrics.lines[idx]?.timeMs : undefined;
          const content = words
            ? words.map(word => (
                <span
                  key={`${word.timeMs}:${word.text}`}
                  className={`lyrics-word ${word.timeMs <= position ? 'is-reached' : ''}`}
                >
                  {word.text}
                </span>
              ))
            : line || NO_BREAK_SPACE;
          return (
            <li
              key={keys[idx]}
              className={`lyrics-line ${idx < active || (idx === active && !words) ? 'is-reached' : ''}`}
              aria-current={idx === active ? 'true' : undefined}
            >
              {syncing && lineMs !== undefined ? (
                <button type="button" className="lyrics-sync-line" onClick={() => syncTo(lineMs)}>
                  {content}
                </button>
              ) : (
                content
              )}
            </li>
          );
        })}
      </ol>
    );
  };

  return (
    <div className="lyrics-panel" role="region" aria-label={t('lyrics.region')}>
      {body()}
    </div>
  );
}

/** A track change resets reading mode, including when returning to a previously viewed song. */
export default function LyricsPanel(props: Readonly<LyricsPanelProps>) {
  const { track } = props;
  const key =
    track?.id ||
    track?.uri ||
    JSON.stringify([track?.name || track?.title, track?.artists?.[0]?.name || track?.artist]);
  return <LyricsPanelContent key={key} {...props} />;
}
