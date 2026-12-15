import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { BoardProps } from '../../dashboard/props';
import type { ArrivalsTransition } from '../../utils/arrivalsTransition';
import BikesBoard from './BikesBoard';
import { runBoardTransition } from './boardTransitions';
import DepartureBoard from './DepartureBoard';

interface BoardSlotProps {
  /** Which of the two places along the bottom: 0 on the left, 1 on the right. */
  slot: number;
  board: BoardProps;
  transition: ArrivalsTransition;
}

/** A stop's board, or the scooters card. */
function Board({ board }: Readonly<{ board: BoardProps }>) {
  return 'scooters' in board ? <BikesBoard {...board} /> : <DepartureBoard {...board} />;
}

/**
 * One of the two places along the bottom of the Dashboard, showing a stop's board or the scooters card. When what it
 * shows changes, the old board stays laid under the new one while their lines change over (boardTransitions), then goes.
 */
export default function BoardSlot({ slot, board, transition }: Readonly<BoardSlotProps>) {
  // The board last shown, and the one leaving while a change runs; brought into step as it renders.
  const [state, setState] = useState<{ board: BoardProps; leaving: BoardProps | null }>({
    board,
    leaving: null
  });
  if (state.board !== board) {
    setState({ board, leaving: state.board.id === board.id ? state.leaving : state.board });
  }
  const { leaving } = state;

  const fromRef = useRef<HTMLDivElement>(null);
  const toRef = useRef<HTMLDivElement>(null);
  const transitionRef = useRef(transition);
  // A layout effect, before the one below that reads it: the board and the transition can change in the same render.
  useLayoutEffect(() => {
    transitionRef.current = transition;
  }, [transition]);
  useLayoutEffect(() => {
    const from = fromRef.current;
    const to = toRef.current;
    if (!leaving || !from || !to) return;
    return runBoardTransition(transitionRef.current, from, to, () =>
      setState(current => (current.leaving === leaving ? { ...current, leaving: null } : current))
    );
  }, [leaving]);

  return (
    <div
      className="dashboard-departures-slot"
      data-slot={slot}
      data-board={board.id}
      data-turning={leaving ? 'true' : undefined}
      style={{ '--slot': slot } as CSSProperties}
    >
      {leaving && (
        <div key={leaving.id} ref={fromRef} className="dashboard-board-layer" data-leaving="true" inert>
          <Board board={leaving} />
        </div>
      )}
      <div key={board.id} ref={toRef} className="dashboard-board-layer">
        <Board board={board} />
      </div>
    </div>
  );
}
