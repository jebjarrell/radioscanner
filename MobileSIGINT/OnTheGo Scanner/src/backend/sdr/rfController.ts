import { RF_BANDS, isRfBand, type SweepCoverage, type RtlTcpStatus } from '../../types/rf.js';
import type { GpsFix } from '../gpsClient.js';
import { SignalDatabase } from '../storage/signalDb.js';
import { TypedEventEmitter } from '../utils/typedEventEmitter.js';

import { PeakDetector } from './peakDetector.js';
import { PsdEngine, type SpectrumFrame } from './psdEngine.js';
import { RtlTcpClient } from './rtlTcpClient.js';
import { FFT_SIZE, offsetCenter, sweepSteps } from './tuning.js';

export type ScanParams = {
  band?: string;
  centerHz?: number;
  sampleRate?: number;
  gain?: number | 'auto';
  spanHz?: number;
  sweep?: boolean;
};

type RfControllerEvents = {
  spectrum: (
    frame: SpectrumFrame & {
      coverage?: SweepCoverage;
      commandedCenterHz: number;
      peaks: Array<{ frequency: number; power: number }>;
    },
  ) => void;
  error: (err: Error) => void;
  disconnect: () => void;
  reset: () => void;
  recordingError: (err: Error) => void;
};

export class RfController extends TypedEventEmitter<RfControllerEvents> {
  private rtl: RtlTcpClient | null = null;
  private psd: PsdEngine | null = null;
  private current: ScanParams | null = null;
  private readonly peakDetector: PeakDetector;

  private coverage?: SweepCoverage;
  private commandedCenterHz = 0;
  private startedAt?: number;
  private lastError?: string;
  private generation = 0;
  constructor(
    private readonly signalDb: SignalDatabase,
    private readonly endpoint: { host?: string; port?: number } = {},
    private readonly position: () => GpsFix | null = () => null,
  ) {
    super();
    // Configure advanced peak detection
    this.peakDetector = new PeakDetector({
      minSnrDb: 6, // 6 dB above noise floor
      minPower: -80, // Minimum -80 dBFS
      minWidth: 1, // At least 1 bin wide
      maxPeaks: 50, // Top 50 peaks
      noiseMethod: 'median',
      excludeDc: true, // Exclude DC bin
    });
  }

  isRunning(): boolean {
    return this.rtl?.isConnected() ?? false;
  }

  async start(params: ScanParams): Promise<void> {
    const band = isRfBand(params.band) ? params.band : undefined;
    if (params.sweep && !band) throw new Error('A sweep requires a known band');
    const preset = band ? RF_BANDS[band] : undefined;
    const centerHz = params.centerHz ?? preset?.centerHz ?? 118_000_000;
    const sampleRate = params.sampleRate ?? preset?.sampleRate ?? 2_048_000;
    if (params.sweep && (sampleRate !== preset?.sampleRate || centerHz !== preset?.centerHz))
      throw new Error('Use the preset center and sample rate for sweeps');
    const version = ++this.generation;
    this.release();
    this.lastError = undefined;
    const gain = params.gain ?? 'auto';
    this.current = { ...params, centerHz, sampleRate, gain };
    this.coverage = band && params.sweep ? { activeStep: 0, steps: sweepSteps(band) } : undefined;
    this.beginWindow(centerHz, sampleRate, gain);
    const rtl = new RtlTcpClient({
      ...this.endpoint,
      centerHz: this.commandedCenterHz,
      sampleRate,
      gain,
    });
    this.rtl = rtl;
    rtl.on('iq', (buffer) => this.psd?.pushIq(buffer, this.commandedCenterHz));
    this.rtl.on('error', (err) => {
      this.lastError = err.message;
      this.emit('error', err);
    });
    this.rtl.on('disconnect', () => {
      this.release();
      this.emit('disconnect');
    });

    try {
      await this.rtl.start();
      if (version !== this.generation || !this.isRunning()) throw new Error('Scan cancelled');
      this.startedAt = Date.now();
    } catch (error) {
      if (version === this.generation) {
        this.lastError = String(error);
        this.release();
      }
      throw error;
    }
  }

  private beginWindow(centerHz: number, sampleRate: number, gain: number | 'auto') {
    const step = this.coverage?.steps[this.coverage.activeStep];
    const commandedCenterHz = offsetCenter(step?.fromHz ?? centerHz, sampleRate);
    this.commandedCenterHz = commandedCenterHz;
    this.psd?.removeAllListeners();
    this.peakDetector.clearHistory();
    const psd = new PsdEngine({ fftSize: FFT_SIZE, frameRateHz: 5, sampleRate });
    this.psd = psd;
    let frames = 0;
    psd.on('spectrum', (frame) => {
      const { ts, binSizeHz } = frame;
      const peaks = this.peakDetector.detectPeaks(frame.bins, frame.startHz, binSizeHz, step);
      const fix = this.position();
      const requestedCenterHz = step ? (step.fromHz + step.toHz) / 2 : centerHz;
      try {
        for (const peak of peaks) {
          this.signalDb.insertPeak(ts, peak.frequency / 1e6, peak.power, peak.width * binSizeHz, {
            centerHz: commandedCenterHz,
            requestedCenterHz,
            sampleRate,
            gain,
            fix,
          });
        }
      } catch (error) {
        this.emit('recordingError', error as Error);
        this.fail(error);
        return;
      }
      let display = frame;
      if (step && this.coverage) {
        const { activeStep, steps } = this.coverage;
        // Each publication owns an immutable snapshot of the completed ranges.
        this.coverage = {
          activeStep,
          steps: steps.map((entry, i) =>
            i === activeStep ? { ...entry, lastSampledAt: ts } : entry,
          ),
        };
        const first = Math.round((step.fromHz - frame.startHz) / binSizeHz);
        const count = Math.ceil((step.toHz - step.fromHz) / binSizeHz);
        display = { ...frame, startHz: step.fromHz, bins: frame.bins.slice(first, first + count) };
      }
      this.emit('spectrum', { ...display, commandedCenterHz, coverage: this.coverage, peaks });
      if (this.psd !== psd || !this.rtl || !this.coverage || ++frames < 2) return;
      const { activeStep, steps } = this.coverage;
      this.coverage = { activeStep: (activeStep + 1) % steps.length, steps };
      // Detach the old engine before consuming any more bytes from this callback.
      this.beginWindow(centerHz, sampleRate, gain);
      try {
        this.rtl.retune(this.commandedCenterHz);
      } catch (error) {
        this.fail(error);
      }
    });
  }

  private fail(error: unknown) {
    this.lastError = String(error);
    this.release();
    this.emit('error', error instanceof Error ? error : new Error(String(error)));
    this.emit('disconnect');
  }

  getStatus(): RtlTcpStatus {
    return {
      connected: this.isRunning(),
      lastConnectedAt: this.startedAt,
      lastError: this.lastError,
      ...(this.isRunning()
        ? { ...this.current, commandedCenterHz: this.commandedCenterHz, coverage: this.coverage }
        : {}),
    };
  }

  async retry() {
    if (!this.current) return false;
    await this.start(this.current);
    return true;
  }

  async stop(): Promise<void> {
    this.generation++;
    this.current = null;
    this.release();
  }

  private release(): void {
    this.coverage = undefined;
    this.peakDetector.clearHistory();
    if (this.rtl) {
      this.rtl.removeAllListeners();
      this.rtl.stop();
      this.rtl = null;
      this.emit('reset');
    }
    if (this.psd) {
      this.psd.removeAllListeners();
      this.psd = null;
    }
  }

  /**
   * Set peak detection sensitivity level
   * @param level 'low' (fewer peaks, higher SNR) | 'medium' (default) | 'high' (more peaks, lower SNR)
   */
  setPeakSensitivity(level: 'low' | 'medium' | 'high'): void {
    switch (level) {
      case 'low':
        // Less sensitive - higher SNR threshold, fewer peaks
        this.peakDetector.setSensitivity({
          minSnrDb: 10, // 10 dB above noise floor
          minPower: -75, // Higher minimum power
          minWidth: 1, // A strong, bin-centered signal can occupy a single bin.
          maxPeaks: 30, // Fewer peaks
        });
        break;

      case 'medium':
        // Default balanced settings
        this.peakDetector.setSensitivity({
          minSnrDb: 6, // 6 dB above noise floor
          minPower: -80, // Standard minimum power
          minWidth: 1, // At least 1 bin wide
          maxPeaks: 50, // Standard peak count
        });
        break;

      case 'high':
        // More sensitive - lower SNR threshold, more peaks
        this.peakDetector.setSensitivity({
          minSnrDb: 3, // 3 dB above noise floor
          minPower: -85, // Lower minimum power
          minWidth: 1, // Any width
          maxPeaks: 100, // More peaks
        });
        break;
    }
  }
}
