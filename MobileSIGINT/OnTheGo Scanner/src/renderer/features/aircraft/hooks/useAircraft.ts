import { useMemo } from 'react';

import { useTelemetry } from '../../../contexts/TelemetryContext';
import { useUserPosition } from '../../../hooks/useUserPosition';
import { haversineDistance } from '../../../utils/geo';
import { fromTelemetry } from '../adapters';
import type { Aircraft } from '../types';

export const useAircraft = (): Aircraft[] => {
  const { telemetry } = useTelemetry();
  const userPosition = useUserPosition();

  return useMemo(() => {
    if (!telemetry?.aircraft?.length) {
      return [];
    }
    const now = Date.now();

    return telemetry.aircraft
      .map((item) => fromTelemetry(item, now))
      .filter((item): item is Aircraft => item !== null)
      .map((aircraft) => ({
        ...aircraft,
        distance: userPosition
          ? haversineDistance(userPosition.lat, userPosition.lon, aircraft.lat, aircraft.lon)
          : undefined,
      }));
  }, [telemetry?.aircraft, userPosition]);
};
