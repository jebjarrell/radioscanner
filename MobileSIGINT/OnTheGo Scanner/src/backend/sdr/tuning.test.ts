// @vitest-environment node
import { it, expect } from 'vitest';

import { offsetCenter, sweepSteps } from './tuning';

it.each([
  ['airband', 108000000, 137000000, 768000],
  ['marine', 156000000, 162000000, 768000],
  ['gmrs', 462000000, 468000000, 900000],
  ['frs', 462000000, 468000000, 900000],
  ['2m_amateur', 144000000, 148000000, 768000],
  ['70cm_amateur', 420000000, 450000000, 900000],
] as const)('covers every requested interval in %s without gaps', (band, low, high, limit) => {
  const steps = sweepSteps(band);
  expect(steps[0].fromHz).toBe(low);
  expect(steps[steps.length - 1].toHz).toBe(high);
  steps.forEach((step, i) => {
    if (i) expect(step.fromHz).toBe(steps[i - 1].toHz);
    expect(step.toHz - step.fromHz).toBeGreaterThan(0);
    expect(step.toHz - step.fromHz).toBeLessThanOrEqual(limit);
    expect(step.lastSampledAt).toBeNull();
  });
});

it.each([
  [156800000, 2048000, 156736000],
  [462625000, 2400000, 462550000],
  [467562500, 2400000, 467487500],
  [1, 2048000, 64001],
  [64000, 2048000, 128000],
  [4294967295, 2400000, 4294892295],
  [100000000, 1000017, 99968749],
])('commands a valid offset for %i Hz at %i samples/s', (target, rate, expected) => {
  expect(offsetCenter(target, rate)).toBe(expected);
});
