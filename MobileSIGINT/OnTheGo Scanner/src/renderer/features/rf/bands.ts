import { RF_BANDS, type RfBandKey } from '../../../types/rf.js';

export { RF_BANDS, type RfBandKey };

export const RF_BAND_OPTIONS: Array<{ key: RfBandKey; label: string }> = Object.entries(
  RF_BANDS,
).map(([key, value]) => ({
  key: key as RfBandKey,
  label: value.label,
}));

export const determineSignalBand = (frequencyMHz: number): string => {
  const hz = frequencyMHz * 1e6;
  const matches = Object.values(RF_BANDS).filter(({ fromHz, toHz }) => hz >= fromHz && hz < toHz);
  // A frequency in overlapping preset ranges cannot identify the service.
  return matches.map(({ label }) => label).join(' / ') || 'Other';
};
