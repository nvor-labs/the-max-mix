import { useState } from 'react';
import { GUIDE_NAME } from '../../../../shared/src/guide';
import { useClaudeGuide } from '../../hooks/useClaudeGuide';
import { useT } from '../../i18n/translate';
import ClaudeFigure from './ClaudeFigure';

/**
 * Claude as the setup's guide: he leans in from the edge of the screen beside the setup's page, with what he says in a
 * bubble and a few answers to tap under it. Tapping him puts the bubble away, and brings it back; what he says about a
 * new page brings it back too. When he can't be reached he sleeps, and tapping him asks again: the page beside him says
 * what to do either way.
 */
export default function ClaudeGuide({
  scene,
  isNew,
  isBesideWindow = false
}: Readonly<{
  scene: string | null;
  isNew: boolean;
  /** Whether a window is open over the setup, whose keyboard covers the lower half of the screen. */
  isBesideWindow?: boolean;
}>) {
  const t = useT();
  const { reply, state, answer, wake } = useClaudeGuide(scene, isNew);
  // The reply that was put away, so the next one shows again.
  const [hidden, setHidden] = useState<typeof reply>(null);
  const isHidden = reply !== null && hidden === reply;
  const isAsleep = state === 'asleep';
  let label = t(isHidden ? 'claude.show' : 'claude.hide');
  if (isAsleep) label = t('claude.wake');
  return (
    <aside className={`claude-guide${isBesideWindow ? ' is-beside-window' : ''}`} aria-label={GUIDE_NAME}>
      {!isAsleep && !isHidden && (
        <div className="claude-guide-talk">
          <div className="claude-guide-bubble" role="status" aria-busy={state === 'thinking'}>
            {state === 'thinking' ? (
              <span className="claude-guide-dots" role="img" aria-label={t('claude.thinking')}>
                <i />
                <i />
                <i />
              </span>
            ) : (
              <p key={reply?.say}>{reply?.say}</p>
            )}
          </div>
          {state === 'talking' && reply && reply.chips.length > 0 && (
            <div className="claude-guide-chips">
              {reply.chips.map(chip => (
                <button key={chip} type="button" onClick={() => answer(chip)}>
                  {chip}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        className="claude-guide-figure"
        aria-label={label}
        onClick={() => {
          if (isAsleep) wake();
          else setHidden(isHidden ? null : reply);
        }}
      >
        <ClaudeFigure mood={isHidden ? 'idle' : state} />
      </button>
    </aside>
  );
}
