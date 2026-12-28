import React, { createContext, useContext, useEffect } from 'react';

import { WEBSOCKET_URL } from '../../config/client.js';
import { useWebSocket } from '../hooks/useWebSocket';
import { telemetryCache } from '../services/telemetryCache';
import type { TelemetryFrame } from '../types';

interface TelemetryContextValue {
  telemetry: TelemetryFrame | null;
  connected: boolean;
  isFromCache?: boolean;
  cacheTimestamp?: number;
}

const TelemetryContext = createContext<TelemetryContextValue>({
  telemetry: null,
  connected: false,
  isFromCache: false,
});

export const useTelemetry = (): TelemetryContextValue => useContext(TelemetryContext);

export const TelemetryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { telemetry, connected } = useWebSocket(WEBSOCKET_URL);
  useEffect(() => {
    if (telemetry?.persistent && telemetry.mode === 'live' && connected) {
      void telemetryCache.saveFrame(telemetry).catch((error) => console.error('[cache]', error));
    }
  }, [telemetry, connected]);
  const value = { telemetry: connected ? telemetry : null, connected };
  return <TelemetryContext.Provider value={value}>{children}</TelemetryContext.Provider>;
};
