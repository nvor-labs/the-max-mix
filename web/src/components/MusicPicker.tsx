import { useCallback, useEffect, useRef, useState } from 'react';
import { Heart, Library, X } from 'lucide-react';
import { getLikedSongs, getPlaylists, getRecentlyPlayed, searchMusic } from '../spotify/api';
import { recordSpotifyRetryAfter, SpotifyApiError } from '../spotify/http';
import { errorMessage } from '../utils/errorMessage';
import { useOnScreenKeyboard } from '../hooks/useOnScreenKeyboard';
import type { MusicChoice } from '../types';
import { useT } from '../i18n/translate';
import type { StringId } from '../i18n/strings';
import { Artwork } from './TrackImages';
import Modal from './Modal';

type Tab = 'playlists' | 'recent' | 'search';
const TABS: readonly { id: Tab; label: StringId }[] = [
  { id: 'playlists', label: 'music.playlists' },
  { id: 'recent', label: 'music.recent' },
  { id: 'search', label: 'music.search' }
];

/** How long typing must pause before Spotify is asked, so each key press does not send a search. */
const SEARCH_DELAY_MS = 400;

/** Reads one list tab's choices: Liked Songs and the playlists, or the tracks played lately. */
async function loadChoices(tab: Exclude<Tab, 'search'>): Promise<MusicChoice[]> {
  if (tab === 'recent') return getRecentlyPlayed();
  const [liked, playlists] = await Promise.all([getLikedSongs(), getPlaylists()]);
  return [liked, ...playlists];
}

function ChoiceRow({
  choice,
  disabled,
  onPick
}: Readonly<{ choice: MusicChoice; disabled: boolean; onPick: (choice: MusicChoice) => void }>) {
  const t = useT();
  const liked = choice.uri.endsWith(':collection');
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onPick(choice)}
      className="modal-option music-choice w-full p-2 flex gap-3 items-center text-left rounded-xl border"
    >
      {liked ? (
        <span className="music-choice-art music-choice-liked" aria-hidden="true">
          <Heart size={22} fill="currentColor" />
        </span>
      ) : (
        <Artwork src={choice.image} alt="" className="music-choice-art" />
      )}
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-semibold truncate">{liked ? t('music.liked') : choice.name}</span>
        {choice.detail && <span className="block text-xs text-muted truncate">{choice.detail}</span>}
      </span>
    </button>
  );
}

function ChoiceList({
  label,
  choices,
  disabled,
  onPick
}: Readonly<{ label: string; choices: MusicChoice[]; disabled: boolean; onPick: (choice: MusicChoice) => void }>) {
  return (
    <ul className="space-y-2" aria-label={label}>
      {choices.map(choice => (
        <li key={choice.uri}>
          <ChoiceRow choice={choice} disabled={disabled} onPick={onPick} />
        </li>
      ))}
    </ul>
  );
}

function FailedRead({ error, onRetry }: Readonly<{ error: string; onRetry: () => void }>) {
  const t = useT();
  return (
    <div className="space-y-2">
      <p role="alert" className="text-xs status-danger">
        {error}
      </p>
      <button type="button" className="button button-secondary" onClick={onRetry}>
        {t('common.try_again')}
      </button>
    </div>
  );
}

/** A search box and what Spotify finds for it. On the kiosk the on-screen keyboard types in the box. */
function SearchPanel({ disabled, onPick }: Readonly<{ disabled: boolean; onPick: (choice: MusicChoice) => void }>) {
  const t = useT();
  const fieldRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; choices?: MusicChoice[]; error?: string }>();
  const [searchVersion, setSearchVersion] = useState(0);
  const wanted = query.trim();

  useOnScreenKeyboard(fieldRef);

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void searchMusic(wanted)
        .then(choices => ({ query: wanted, choices }))
        .catch((caught: unknown) => {
          if (caught instanceof SpotifyApiError) recordSpotifyRetryAfter(caught);
          return { query: wanted, error: errorMessage(caught) };
        })
        .then(found => {
          if (!cancelled) setResult(found);
        });
    }, SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [wanted, searchVersion]);

  const shown = result?.query === wanted ? result : undefined;
  return (
    <>
      <input
        ref={fieldRef}
        type="search"
        value={query}
        onChange={event => setQuery(event.target.value)}
        aria-label={t('music.search_spotify')}
        placeholder={t('music.placeholder')}
        autoComplete="off"
        spellCheck={false}
        className="music-search w-full min-h-11 px-3 rounded-xl border text-sm mb-3"
      />
      <div className="music-picker-results">
        {!wanted && <p className="text-xs text-muted py-2">{t('music.type_to_search')}</p>}
        {wanted && !shown && (
          <p role="status" className="text-xs text-muted py-2">
            {t('music.searching')}
          </p>
        )}
        {shown?.error !== undefined && (
          <FailedRead
            error={shown.error}
            onRetry={() => {
              setResult(undefined);
              setSearchVersion(version => version + 1);
            }}
          />
        )}
        {shown?.choices && (
          <ChoiceList label={t('music.results')} choices={shown.choices} disabled={disabled} onPick={onPick} />
        )}
        {shown?.choices?.length === 0 && <p className="text-xs text-muted py-2">{t('common.nothing_found')}</p>}
      </div>
    </>
  );
}

function MusicPickerContent({
  onClose,
  onPlay,
  disabled
}: Readonly<{ onClose: () => void; onPlay: (choice: MusicChoice) => Promise<unknown>; disabled: boolean }>) {
  const t = useT();
  const [tab, setTab] = useState<Tab>('playlists');
  // Each list tab is read once per opening; switching back shows what was read without asking Spotify again.
  const [choices, setChoices] = useState<Partial<Record<Tab, MusicChoice[]>>>({});
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [readVersion, setReadVersion] = useState(0);
  const shown = choices[tab];

  const read = useCallback(async (which: Exclude<Tab, 'search'>, isCancelled: () => boolean) => {
    try {
      const list = await loadChoices(which);
      if (isCancelled()) return;
      setChoices(current => ({ ...current, [which]: list }));
      setError(null);
    } catch (caught) {
      if (isCancelled()) return;
      if (caught instanceof SpotifyApiError) recordSpotifyRetryAfter(caught);
      setError(errorMessage(caught));
    }
  }, []);

  const loaded = shown !== undefined;
  useEffect(() => {
    if (loaded || tab === 'search') return;
    let cancelled = false;
    void read(tab, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [tab, loaded, read, readVersion]);

  const pick = async (choice: MusicChoice) => {
    setStarting(true);
    try {
      await onPlay(choice);
      // A choice that failed closes too: the player's banner then says why and how to recover.
      onClose();
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal
      labelledBy="music-title"
      onClose={onClose}
      className="app-modal-panel music-picker border rounded-3xl p-6 max-w-lg relative shadow-2xl text-left select-none"
    >
      <div className="modal-header flex items-center justify-between gap-2">
        <h3 id="music-title" className="text-lg font-semibold flex items-center gap-2">
          <Library className="w-5 h-5 text-accent" />
          {t('tabs.choose_music')}
        </h3>
        <button
          type="button"
          data-modal-autofocus
          onClick={onClose}
          aria-label={t('music.close')}
          className="modal-icon-button w-11 h-11 rounded-full flex items-center justify-center"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="music-tabs flex mb-3" role="group" aria-label={t('music.tabs')}>
        {TABS.map(({ id, label }) => (
          <button
            type="button"
            key={id}
            aria-pressed={tab === id}
            onClick={() => {
              setTab(id);
              setError(null);
            }}
            className="modal-option flex-1 min-h-11 rounded-xl border text-xs font-bold"
          >
            {t(label)}
          </button>
        ))}
      </div>
      {tab === 'search' ? (
        <SearchPanel disabled={disabled || starting} onPick={picked => void pick(picked)} />
      ) : (
        <div className="music-picker-results">
          {error && (
            <FailedRead
              error={error}
              onRetry={() => {
                setError(null);
                setReadVersion(version => version + 1);
              }}
            />
          )}
          {shown && (
            <ChoiceList
              label={t(TABS.find(({ id }) => id === tab)?.label ?? 'music.playlists')}
              choices={shown}
              disabled={disabled || starting}
              onPick={picked => void pick(picked)}
            />
          )}
          {!shown && !error && (
            <p role="status" className="text-xs text-muted py-2">
              {t('common.loading')}
            </p>
          )}
          {shown?.length === 0 && <p className="text-xs text-muted py-2">{t('music.empty')}</p>}
        </div>
      )}
    </Modal>
  );
}

/** Lets the user start a playlist, Liked Songs, a recently played track or something searched for from the screen. */
export default function MusicPicker({
  isOpen,
  ...props
}: Readonly<{
  isOpen: boolean;
  onClose: () => void;
  /** Starts the choice; the picker closes once it settles. */
  onPlay: (choice: MusicChoice) => Promise<unknown>;
  /** True while playback cannot be started (offline, signed out, waiting for Spotify). */
  disabled: boolean;
}>) {
  return isOpen ? <MusicPickerContent {...props} /> : null;
}
