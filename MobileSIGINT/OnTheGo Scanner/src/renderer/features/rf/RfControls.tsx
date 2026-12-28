import React, { useEffect, useMemo, useState } from 'react';

import { BACKEND_URL } from '../../../config/client.js';
import { isRfBand, type SweepCoverage, type SweepRange } from '../../../types/rf.js';
import { useTelemetry } from '../../contexts/TelemetryContext';
import type { RfSpectrumFrame } from '../../hooks/useRfStream';

import { RF_BANDS, type RfBandKey } from './bands';

type GainValue = 'auto' | number;

const rangeLabel = ({ fromHz, toHz }: Pick<SweepRange, 'fromHz' | 'toHz'>) =>
  (fromHz / 1e6).toFixed(3) + ' - ' + (toHz / 1e6).toFixed(3) + ' MHz';

function CoverageIndicator({ coverage, hasFrame }: { coverage: SweepCoverage; hasFrame: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const { steps, activeStep } = coverage;
  const sampled = steps.filter((s) => s.lastSampledAt !== null).length;
  const age = (ts: number | null) =>
    ts === null ? 'Unsampled' : Math.max(0, Math.floor((now - ts) / 1000)) + 's ago';
  return (
    <section className="rf-coverage" aria-label="Sweep coverage">
      <strong>
        {sampled} of {steps.length} ranges sampled
      </strong>
      <div className="rf-coverage__strip" aria-hidden="true">
        {steps.map((s, i) => (
          <span
            key={s.fromHz}
            style={{ flexGrow: s.toHz - s.fromHz }}
            className={
              i === activeStep ? 'active' : s.lastSampledAt === null ? 'pending' : 'sampled'
            }
            title={rangeLabel(s) + ' / ' + age(s.lastSampledAt)}
          />
        ))}
      </div>
      <div>
        {hasFrame ? 'Displayed range' : 'Commanded range'} {rangeLabel(steps[activeStep])}
      </div>
      <details>
        <summary>Last sample by range</summary>
        <ul>
          {steps.map((s) => (
            <li key={s.fromHz}>
              <span>{rangeLabel(s)}</span>
              <span>{age(s.lastSampledAt)}</span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
export const RfControls: React.FC<{ frame?: RfSpectrumFrame | null }> = ({ frame }) => {
  const { telemetry } = useTelemetry();
  const running = !!telemetry?.signals.rtlTcpConnected;
  const [error, setError] = useState('');

  const [band, setBand] = useState<RfBandKey>('airband');
  const [centerHz, setCenterHz] = useState<number>(RF_BANDS.airband.centerHz);
  const [sampleRate, setSampleRate] = useState<number>(RF_BANDS.airband.sampleRate);

  const [sweep, setSweep] = useState(false);
  const [gain, setGain] = useState<GainValue>('auto');

  const [busy, setBusy] = useState(false);

  const radio = telemetry?.health.rtlTcp;
  useEffect(() => {
    if (!radio?.connected) return;
    if (isRfBand(radio.band)) setBand(radio.band);
    setSweep(!!radio.sweep);
    if (radio.centerHz) setCenterHz(radio.centerHz);
    if (radio.sampleRate) setSampleRate(radio.sampleRate);
    setGain(radio.gain ?? 'auto');
  }, [radio]);
  const gainOptions = useMemo(() => ['auto', 0, 10, 20, 30, 40] as Array<'auto' | number>, []);

  const applyPreset = (key: RfBandKey) => {
    setBand(key);
    const preset = RF_BANDS[key];
    setCenterHz(preset.centerHz);
    setSampleRate(preset.sampleRate);
  };

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${BACKEND_URL}/api/scan/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          sweep
            ? { band, sweep: true, gain }
            : {
                band,
                centerHz,
                sampleRate,
                spanHz: sampleRate,
                gain,
              },
        ),
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(text || `start failed with status ${response.status}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      console.error('[rf] failed to start scan', err);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${BACKEND_URL}/api/scan/stop`, { method: 'POST' });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(text || `stop failed with status ${response.status}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      console.error('[rf] failed to stop scan', err);
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/api/export/csv?table=signals`);
      if (!res.ok) {
        throw new Error(`export csv failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `signals_${Date.now()}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      console.error('[rf] failed to export signals CSV', err);
    }
  };

  const disableStart = busy || running || telemetry?.mode !== 'live';
  const disableStop = busy || !running;
  const coverage = running && radio?.sweep ? (frame?.coverage ?? radio.coverage) : undefined;
  const command = coverage && frame?.coverage ? frame.commandedCenterHz : radio?.commandedCenterHz;

  return (
    <div className="rf-controls">
      <div className="row">
        <label htmlFor="rf-band">Band</label>
        <select
          disabled={running || busy}
          id="rf-band"
          value={band}
          onChange={(event) => applyPreset(event.target.value as RfBandKey)}
        >
          {Object.entries(RF_BANDS).map(([key, value]) => (
            <option key={key} value={key}>
              {value.label}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <label>
          <input
            type="checkbox"
            checked={sweep}
            disabled={running || busy}
            onChange={(event) => {
              setSweep(event.target.checked);
              if (event.target.checked) applyPreset(band);
            }}
          />{' '}
          Sweep full preset
        </label>
      </div>
      {sweep ? (
        <p className="rf-controls__range">
          {rangeLabel(RF_BANDS[band])}. Sequential sampling can miss brief signals.
        </p>
      ) : (
        <>
          <div className="row">
            <label htmlFor="rf-center">Target (MHz)</label>
            <input
              disabled={running || busy}
              id="rf-center"
              type="number"
              step="0.000001"
              value={centerHz / 1_000_000}
              onChange={(event) => setCenterHz(Math.round(Number(event.target.value) * 1_000_000))}
            />
          </div>
          <div className="row">
            <label htmlFor="rf-srate">Sample Rate (MHz)</label>
            <input
              disabled={running || busy}
              id="rf-srate"
              type="number"
              step="0.001"
              value={(sampleRate / 1_000_000).toFixed(3)}
              onChange={(event) => setSampleRate(Number(event.target.value) * 1_000_000)}
            />
          </div>
        </>
      )}
      <div className="row">
        <label htmlFor="rf-gain">Gain</label>
        <select
          disabled={running || busy}
          id="rf-gain"
          value={String(gain)}
          onChange={(event) => {
            const value = event.target.value;
            setGain(value === 'auto' ? 'auto' : Number(value));
          }}
        >
          {gainOptions.map((option) => (
            <option key={option} value={option}>
              {option === 'auto' ? 'Auto' : `${option} dB`}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <button type="button" onClick={start} disabled={disableStart}>
          Start
        </button>
        <button type="button" onClick={stop} disabled={disableStop}>
          Stop
        </button>
        <button type="button" onClick={exportCsv}>
          Export CSV
        </button>
      </div>
      {(error || radio?.lastError) && <p role="alert">{error || radio?.lastError}</p>}
      {coverage && <CoverageIndicator coverage={coverage} hasFrame={!!frame?.coverage} />}
      <p className="rf-controls__hint">
        {telemetry?.mode === 'mock'
          ? 'Demo mode. Receiver disabled.'
          : running && command
            ? `Commanded ${(command / 1_000_000).toFixed(6)} MHz. No receiver readback.`
            : sweep
              ? 'Coverage updates after each complete spectrum.'
              : 'The receiver tunes off target to avoid the center spike.'}
      </p>
    </div>
  );
};
