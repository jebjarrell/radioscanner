import React, { useEffect, useState } from 'react';

import { BACKEND_URL } from '../../config/client.js';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useAircraft } from '../features/aircraft/hooks/useAircraft';
import { useDrones } from '../features/drone/hooks/useDrones';
import {
  determineSignalBand,
  RF_BANDS,
  RF_BAND_OPTIONS,
  type RfBandKey,
} from '../features/rf/bands';
import { useSignals } from '../hooks/useSignals';

const COMMERCIAL_REGEX = /^[A-Z]{3}\d{1,4}$/;

export const DashboardCounters: React.FC = () => {
  const { telemetry } = useTelemetry();
  const aircraft = useAircraft();
  const drones = useDrones();
  const signals = useSignals();

  const [activeBand, setActiveBand] = useState<RfBandKey>('airband');
  const scanning = !!telemetry?.signals.rtlTcpConnected;
  const [error, setError] = useState('');
  const [scanBusy, setScanBusy] = useState(false);

  useEffect(() => {
    if (scanning) {
      setError('');
      const name = telemetry?.health.rtlTcp.band;
      if (name && name in RF_BANDS) setActiveBand(name as RfBandKey);
    }
  }, [scanning, telemetry?.health.rtlTcp.band]);

  const now = Date.now();

  const recentAircraft = aircraft.filter((item) => now - item.lastSeen <= 60_000);
  const commercialCount = recentAircraft.filter((item) =>
    COMMERCIAL_REGEX.test(item.callsign ?? ''),
  ).length;
  const privateCount = Math.max(0, recentAircraft.length - commercialCount);

  const recentDrones = drones.filter((item) => now - item.lastSeen <= 30_000);
  const droneCounts = new Map<string, number>();
  recentDrones.forEach((drone) => {
    const manufacturer = (drone.manufacturer ?? 'Unknown').trim() || 'Unknown';
    droneCounts.set(manufacturer, (droneCounts.get(manufacturer) ?? 0) + 1);
  });
  const droneBreakdown = Array.from(droneCounts.entries()).sort((a, b) => b[1] - a[1]);

  const recentSignals = Array.from(
    new Map(signals.filter((item) => now - item.ts <= 10000).map((s) => [s.frequency, s])).values(),
  );
  const signalCounts = new Map<string, number>();
  recentSignals.forEach((signal) => {
    const band = determineSignalBand(signal.frequency);
    signalCounts.set(band, (signalCounts.get(band) ?? 0) + 1);
  });
  const signalBreakdown = Array.from(signalCounts.entries()).sort((a, b) => b[1] - a[1]);

  const handleScanToggle = async () => {
    setScanBusy(true);
    setError('');
    try {
      if (scanning) {
        const response = await fetch(`${BACKEND_URL}/api/scan/stop`, { method: 'POST' });
        if (!response.ok) {
          throw new Error(`Stop failed: ${response.status}`);
        }
      } else {
        const preset = RF_BANDS[activeBand];
        const response = await fetch(`${BACKEND_URL}/api/scan/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            band: activeBand,
            centerHz: preset.centerHz,
            sampleRate: preset.sampleRate,
            spanHz: preset.sampleRate,
          }),
        });
        if (!response.ok) {
          throw new Error(`Start failed: ${response.status}`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan failed');
      if (import.meta.env.DEV) {
        console.error('[rf] scan toggle failed', err);
      }
    } finally {
      setScanBusy(false);
    }
  };

  return (
    <div className="dashboard-counters">
      <section className="dashboard-card">
        <header className="dashboard-card__header">
          <h3>Aircraft (last 60s)</h3>
          <span className="dashboard-card__metric">{recentAircraft.length}</span>
        </header>
        <ul className="dashboard-card__breakdown">
          <li>
            <span>Commercial</span>
            <span>{commercialCount}</span>
          </li>
          <li>
            <span>Private</span>
            <span>{privateCount}</span>
          </li>
        </ul>
      </section>

      <section className="dashboard-card">
        <header className="dashboard-card__header">
          <h3>Drones (last 30s)</h3>
          <span className="dashboard-card__metric">{recentDrones.length}</span>
        </header>
        {recentDrones.length === 0 ? (
          <div className="dashboard-card__empty">
            {telemetry?.drone.ridAvailable ? 'No drones detected' : 'Detection unavailable'}
          </div>
        ) : (
          <ul className="dashboard-card__breakdown">
            {droneBreakdown.map(([manufacturer, count]) => (
              <li key={manufacturer}>
                <span>{manufacturer}</span>
                <span>{count}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dashboard-card">
        <header className="dashboard-card__header">
          <h3>Peak frequencies (10s)</h3>
          <span className="dashboard-card__metric">{recentSignals.length}</span>
        </header>
        {recentSignals.length === 0 ? (
          <div className="dashboard-card__empty">
            {scanning ? 'No peaks detected' : 'Scan inactive'}
          </div>
        ) : (
          <ul className="dashboard-card__breakdown">
            {signalBreakdown.map(([band, count]) => (
              <li key={band}>
                <span>{band}</span>
                <span>{count}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dashboard-card dashboard-card--controls">
        <header className="dashboard-card__header">
          <h3>Quick RF Controls</h3>
        </header>
        <div className="dashboard-card__control-row">
          <label htmlFor="dashboard-band">Active Band</label>
          <select
            disabled={scanning || scanBusy}
            id="dashboard-band"
            value={activeBand}
            onChange={(event) => setActiveBand(event.target.value as RfBandKey)}
          >
            {RF_BAND_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleScanToggle}
            disabled={scanBusy || telemetry?.mode !== 'live'}
          >
            {scanning ? 'Stop Scan' : 'Start Scan'}
          </button>
          {(error || telemetry?.health.rtlTcp.lastError) && (
            <span role="alert">{error || telemetry?.health.rtlTcp.lastError}</span>
          )}
        </div>
      </section>
    </div>
  );
};
