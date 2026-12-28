import { RF_BANDS, type RfBandKey, type SweepRange } from '../../types/rf.js';

export const FFT_SIZE = 1024;
const OFFSET_BINS = 32;

// Move the requested channel away from the FFT bin occupied by receiver DC.
// rtl_tcp commands take integer Hz. Reverse the offset near the lower bound.
export function offsetCenter(targetHz: number, sampleRate: number): number {
  const offset = Math.round((sampleRate * OFFSET_BINS) / FFT_SIZE);
  return targetHz > offset ? targetHz - offset : targetHz + offset;
}

// Keep each interval on one side of DC with 96 bins of edge margin.
export function sweepSteps(band: RfBandKey): SweepRange[] {
  const { fromHz, toHz, sampleRate } = RF_BANDS[band];
  const width = (sampleRate * 384) / FFT_SIZE;
  const steps: SweepRange[] = [];
  for (let start = fromHz; start < toHz; start += width) {
    steps.push({ fromHz: start, toHz: Math.min(toHz, start + width), lastSampledAt: null });
  }
  return steps;
}
