import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BoardProps } from '../../dashboard/props';
import BoardSlot from './BoardSlot';
import { runBoardTransition } from './boardTransitions';

vi.mock('./boardTransitions', () => ({ runBoardTransition: vi.fn(() => () => {}) }));
vi.mock('./DepartureBoard', () => ({ default: ({ id }: { id: string }) => <p>{id}</p> }));
vi.mock('./BikesBoard', () => ({ default: () => null }));

const board = (id: string) => ({ id }) as BoardProps;

describe('BoardSlot', () => {
  it('changes boards over with the transition given in the same render as the new board', () => {
    const { rerender } = render(<BoardSlot slot={0} board={board('bus')} transition="slide" />);
    rerender(<BoardSlot slot={0} board={board('tube')} transition="flip" />);
    expect(runBoardTransition).toHaveBeenCalledExactlyOnceWith(
      'flip',
      expect.any(HTMLElement),
      expect.any(HTMLElement),
      expect.any(Function)
    );
  });
});
