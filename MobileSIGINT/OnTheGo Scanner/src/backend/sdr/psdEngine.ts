import FFT from 'fft.js';

import { TypedEventEmitter } from '../utils/typedEventEmitter.js';

export interface PsdConfig {
  fftSize: number;
  frameRateHz: number;
  sampleRate: number;
}

export type SpectrumFrame = {
  startHz: number;
  binSizeHz: number;
  bins: number[];
  ts: number;
};

type PsdEvents = {
  spectrum: (frame: SpectrumFrame) => void;
};

export class PsdEngine extends TypedEventEmitter<PsdEvents> {
  private readonly fft: FFT;
  private readonly input: Float64Array;
  private readonly output: Float64Array;
  private readonly power: Float64Array;
  private readonly window: Float64Array;
  private readonly scale: number;
  private readonly pending: Uint8Array;
  private used = 0;
  private blocks = 0;
  private phase = 0;

  constructor(private readonly cfg: PsdConfig) {
    super();
    const n = cfg.fftSize;
    this.fft = new FFT(n);
    this.input = new Float64Array(n * 2);
    this.output = new Float64Array(n * 2);
    this.power = new Float64Array(n);
    this.pending = new Uint8Array(n * 2);
    this.window = Float64Array.from(
      { length: n },
      (_, i) => 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1))),
    );
    // A complex, full-scale, bin-centred tone is 0 dBFS after Hann coherent-gain correction.
    this.scale = 1 / (127.5 * this.window.reduce((a, b) => a + b, 0));
  }

  pushIq(iq: Uint8Array, centerHz: number): void {
    let offset = 0;
    while (offset < iq.length) {
      const count = Math.min(this.pending.length - this.used, iq.length - offset);
      this.pending.set(iq.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      if (this.used === this.pending.length) {
        this.used = 0;
        this.integrate(centerHz);
      }
    }
  }

  private integrate(centerHz: number): void {
    const { fftSize: n, frameRateHz, sampleRate } = this.cfg;
    for (let i = 0; i < n; i++) {
      const w = this.window[i] * this.scale;
      this.input[2 * i] = (this.pending[2 * i] - 127.5) * w;
      this.input[2 * i + 1] = (this.pending[2 * i + 1] - 127.5) * w;
    }
    this.fft.transform(this.output, this.input);
    for (let i = 0; i < n; i++) {
      const re = this.output[2 * i],
        im = this.output[2 * i + 1];
      this.power[(i + n / 2) % n] += re * re + im * im;
    }
    // Count samples, independent of the number and timing of socket callbacks.
    this.blocks++;
    this.phase += n * frameRateHz;
    if (this.phase < sampleRate) return;
    this.phase -= sampleRate;
    const bins = Array.from(this.power, (p) => 10 * Math.log10(Math.max(p / this.blocks, 1e-15)));
    this.blocks = 0;
    this.power.fill(0);
    this.emit('spectrum', {
      startHz: centerHz - sampleRate / 2,
      binSizeHz: sampleRate / n,
      bins,
      ts: Date.now(),
    });
  }
}
