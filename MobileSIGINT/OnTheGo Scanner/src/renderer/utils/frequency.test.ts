import { describe, expect, it } from 'vitest';

import { formatFrequency, formatPower, frequencyTicks } from './frequency';

describe('formatFrequency', () => {
  it('formats GHz values', () => {
    expect(formatFrequency(2.4e9)).toBe('2.40 GHz');
  });

  it('formats MHz values', () => {
    expect(formatFrequency(118e6)).toBe('118.00 MHz');
    expect(formatFrequency(915e6)).toBe('915.00 MHz');
  });

  it('preserves the measured GMRS and FRS channel frequency on peak labels', () => {
    expect(formatFrequency(462625000)).toBe('462.625 MHz');
    expect(formatFrequency(467562500)).toBe('467.5625 MHz');
  });

  it('formats kHz values', () => {
    expect(formatFrequency(455e3)).toBe('455.0 kHz');
  });

  it('formats Hz values', () => {
    expect(formatFrequency(60)).toBe('60 Hz');
  });

  it('handles zero', () => {
    expect(formatFrequency(0)).toBe('0 Hz');
  });
});

describe('frequencyTicks', () => {
  it('labels the first and last plotted bin and avoids crowding narrow RF panels', () => {
    const axis = { startHz: 156000000, binSizeHz: 2000, bins: new Array(384).fill(-80) };
    const ticks = frequencyTicks(axis, 200);
    expect(ticks.map((t) => t.label)).toEqual(['156.00 MHz', '156.766 MHz']);
    expect(ticks.map((t) => t.fraction)).toEqual([0, 1]);
    expect(frequencyTicks(axis, 400).length).toBeGreaterThan(2);
  });
});

describe('formatPower', () => {
  it('formats dB with one decimal', () => {
    expect(formatPower(-42.34)).toBe('-42.3 dB');
    expect(formatPower(0)).toBe('0.0 dB');
  });
});
