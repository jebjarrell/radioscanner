import { useGPS } from '../contexts/GPSContext';

export interface Position {
  lat: number;
  lon: number;
}

export function useUserPosition(): Position | null {
  const { position, connected } = useGPS();
  return connected ? position : null;
}
