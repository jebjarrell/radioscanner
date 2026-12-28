import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { RfControls } from './RfControls';

const state = vi.hoisted(() => ({ radio: { connected: false } as Record<string, unknown> }));
vi.mock('../../contexts/TelemetryContext', () => ({
  useTelemetry: () => ({
    telemetry: {
      mode: 'live',
      health: { rtlTcp: state.radio },
      signals: { rtlTcpConnected: state.radio.connected },
    },
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  state.radio = { connected: false };
});

it('allows a preset sweep without sending a stale manual target', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
  render(<RfControls />);
  fireEvent.change(screen.getByLabelText('Band'), { target: { value: 'marine' } });
  fireEvent.click(screen.getByLabelText('Sweep full preset'));
  expect(screen.queryByLabelText('Target (MHz)')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    band: 'marine',
    sweep: true,
    gain: 'auto',
  });
});

it('shows sampled ranges, ages and gaps without confusing them with live coverage', () => {
  const coverage = {
    activeStep: 0,
    steps: [
      { fromHz: 156000000, toHz: 156768000, lastSampledAt: Date.now() - 3100 },
      { fromHz: 156768000, toHz: 157536000, lastSampledAt: null },
    ],
  };
  state.radio = {
    connected: true,
    band: 'marine',
    sweep: true,
    commandedCenterHz: 155936000,
    coverage,
  };
  render(
    <RfControls
      frame={{
        startHz: 156000000,
        commandedCenterHz: 155936000,
        binSizeHz: 2000,
        bins: [-33],
        ts: Date.now(),
        coverage,
      }}
    />,
  );
  expect(screen.getByText(/Displayed range 156.000/)).toBeInTheDocument();
  expect(screen.getByText(/1 of 2 ranges sampled/)).toBeInTheDocument();
  expect(screen.getByText(/3s ago/)).toBeInTheDocument();
  expect(screen.getByText(/Unsampled/)).toBeInTheDocument();
  expect(screen.getByText(/155.936000 MHz/)).toBeInTheDocument();
});
