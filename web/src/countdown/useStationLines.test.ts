import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as search from './search';
import { ASK_AGAIN_MS, useStationLines } from './useStationLines';

const keep = (id: string, lines: string[]) =>
  search.rememberStop({
    key: `mta:${id}`,
    name: 'Times Sq-42 St',
    detail: '',
    lines,
    indent: false,
    value: { source: 'mta', id }
  });

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useStationLines', () => {
  it('gives the lines kept, and looks for none it has or with no station', () => {
    const learn = vi.spyOn(search, 'learnStopNames').mockResolvedValue(false);
    keep('MTA:127', ['1', '2', '3']);
    expect(renderHook(() => useStationLines('MTA:127')).result.current).toEqual(['1', '2', '3']);
    expect(renderHook(() => useStationLines(undefined)).result.current).toBeUndefined();
    expect(learn).not.toHaveBeenCalled();
  });

  it('looks for the lines it lacks, and gives them once found', async () => {
    vi.spyOn(search, 'learnStopNames').mockImplementation(() => {
      keep('MTA:902', ['S']);
      return Promise.resolve(true);
    });
    const { result } = renderHook(() => useStationLines('MTA:902'));
    await waitFor(() => expect(result.current).toEqual(['S']));
  });

  it('asks once an hour at most for lines that are not found, however often the board comes round', () => {
    vi.useFakeTimers();
    const learn = vi.spyOn(search, 'learnStopNames').mockResolvedValue(false);
    const comesRound = () => renderHook(() => useStationLines('MTA:901')).unmount();
    comesRound();
    comesRound();
    expect(learn).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(ASK_AGAIN_MS);
    comesRound();
    expect(learn).toHaveBeenCalledTimes(2);
  });
});
