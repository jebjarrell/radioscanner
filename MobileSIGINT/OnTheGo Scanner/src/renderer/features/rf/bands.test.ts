import { expect, it } from 'vitest';

import { determineSignalBand } from './bands';

it.each([
  [108, 'Airband'],
  [110, 'Airband'],
  [136.5, 'Airband'],
  [137, 'Other'],
  [145, '2m Amateur'],
  [445, '70cm Amateur'],
  [156.8, 'Marine'],
  [462.625, 'GMRS / FRS'],
  [467.5625, 'GMRS / FRS'],
  [468, 'Other'],
] as const)('groups %f MHz by the actual sweep ranges', (mhz, label) => {
  expect(determineSignalBand(mhz)).toBe(label);
});
