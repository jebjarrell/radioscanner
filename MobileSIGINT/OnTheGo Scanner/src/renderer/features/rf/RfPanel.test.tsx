import { render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { RfPanel } from './RfPanel';

const state = vi.hoisted(() => ({
  frame: { startHz: 156000000, binSizeHz: 2000, bins: [-70, -60], ts: 123 },
  cleared: vi.fn(),
  pushed: vi.fn(),
}));
vi.mock('../../hooks/useRfStream', () => ({
  useRfStream: () => state.frame,
}));
vi.mock('./EnhancedRfSpectrum', () => ({ EnhancedRfSpectrum: () => null }));
vi.mock('./RfControls', () => ({ RfControls: () => null }));
vi.mock('../../waterfall/WaterfallCanvas', () => ({
  WaterfallCanvas: class {
    terminate = state.cleared;
    pushRow = state.pushed;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('clears the waterfall on a new sweep range without fetching settings again', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ performance: { waterfallMaxRows: 100 } }),
  });
  vi.stubGlobal('fetch', fetchMock);
  const view = render(<RfPanel />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  state.frame = { ...state.frame, startHz: state.frame.startHz + 768000 };
  view.rerender(<RfPanel />);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(state.cleared).toHaveBeenCalledTimes(1);
  expect(state.pushed).toHaveBeenCalledTimes(2);
});
