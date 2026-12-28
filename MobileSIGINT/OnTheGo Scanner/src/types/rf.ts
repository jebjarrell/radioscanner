export const RF_BANDS = {
  airband: {
    label: 'Airband',
    centerHz: 127_500_000,
    sampleRate: 2_048_000,
    fromHz: 108_000_000,
    toHz: 137_000_000,
  },
  marine: {
    label: 'Marine',
    centerHz: 156_800_000,
    sampleRate: 2_048_000,
    fromHz: 156_000_000,
    toHz: 162_000_000,
  },
  gmrs: {
    label: 'GMRS',
    centerHz: 462_625_000,
    sampleRate: 2_400_000,
    fromHz: 462_000_000,
    toHz: 468_000_000,
  },
  frs: {
    label: 'FRS',
    centerHz: 467_562_500,
    sampleRate: 2_400_000,
    fromHz: 462_000_000,
    toHz: 468_000_000,
  },
  '2m_amateur': {
    label: '2m Amateur',
    centerHz: 146_000_000,
    sampleRate: 2_048_000,
    fromHz: 144_000_000,
    toHz: 148_000_000,
  },
  '70cm_amateur': {
    label: '70cm Amateur',
    centerHz: 435_000_000,
    sampleRate: 2_400_000,
    fromHz: 420_000_000,
    toHz: 450_000_000,
  },
} as const;

export type RfBandKey = keyof typeof RF_BANDS;

export function isRfBand(name: string | undefined): name is RfBandKey {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(RF_BANDS, name);
}

export type SweepRange = { fromHz: number; toHz: number; lastSampledAt: number | null };
export type SweepCoverage = { activeStep: number; steps: SweepRange[] };

export interface RtlTcpStatus {
  connected: boolean;
  banner?: string;
  lastError?: string;
  lastConnectedAt?: number;
  centerHz?: number;
  commandedCenterHz?: number;
  sampleRate?: number;
  gain?: number | 'auto';
  band?: string;
  sweep?: boolean;
  coverage?: SweepCoverage;
}
