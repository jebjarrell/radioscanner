// @vitest-environment node
import { once } from 'node:events';
import net from 'node:net';

import { describe, it, expect } from 'vitest';

import { PeakDetector } from './peakDetector';
import { PsdEngine, type SpectrumFrame } from './psdEngine';
import { RtlTcpClient } from './rtlTcpClient';

const centerHz = 127500000;
const sampleRate = 2048000;
const tone = Buffer.from(
  Array.from({ length: 2048 }, (_, i) =>
    Math.round(
      127.5 * (1 + 0.5 * Math.cos((2 * Math.PI * 32 * (i >> 1)) / 1024 - ((i % 2) * Math.PI) / 2)),
    ),
  ),
);
function spectrum(input: Buffer, stride: number) {
  const engine = new PsdEngine({ sampleRate, fftSize: 1024, frameRateHz: 5 });
  const frames: SpectrumFrame[] = [];
  engine.on('spectrum', (frame) => frames.push(frame));
  for (let i = 0; i < input.length; i += stride)
    engine.pushIq(input.subarray(i, i + stride), centerHz);
  return frames;
}
describe('Radio acquisition', () => {
  it('keeps every IQ pair across TCP splits, scales a half-level tone and emits at the sample cadence', () => {
    const input = Buffer.concat(Array(800).fill(tone));
    const whole = spectrum(input, input.length);
    const split = spectrum(input, 999);
    expect(whole).toHaveLength(2);
    expect(split.map((f) => f.bins)).toEqual(whole.map((f) => f.bins));
    const frame = whole[0];
    const peaks = new PeakDetector().detectPeaks(frame.bins, frame.startHz, frame.binSizeHz);
    expect(peaks.map((p) => p.frequency)).toEqual([127564000]);
    const [peak] = peaks;
    expect(peak.frequency).toBe(127564000);
    expect(peak.power).toBeCloseTo(-6.02, 1);
    expect(peak.width).toBe(1);
  });
  it.each([
    { amplitude: 63.75, dither: 0, bin: 31.3 },
    { amplitude: 63.75, dither: 0, bin: 32.5 },
    { amplitude: 63.75, dither: 0, bin: 32.75 },
    { amplitude: 63.75, dither: 0.3, bin: 32 },
    { amplitude: 63.75, dither: 0.5, bin: 32 },
    { amplitude: 63.75, dither: 0.7, bin: 32 },
    { amplitude: 63.75, dither: 0.5, bin: 31.3 },
    { amplitude: 120, dither: 0, bin: 31.3 },
    { amplitude: 0.5, dither: 0, bin: 32.5 },
  ])(
    'keeps one carrier with $amplitude counts and $dither counts of noise at bin $bin',
    ({ amplitude, dither, bin }) => {
      let seed = 42;
      const input = Buffer.alloc(819200);
      for (let i = 0; i < input.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const noise = dither * (seed / 4294967296 - 0.5);
        const phase = (2 * Math.PI * bin * (i >> 1)) / 1024 - ((i % 2) * Math.PI) / 2;
        input[i] = Math.round(127.5 + amplitude * Math.cos(phase) + noise);
      }
      const [f] = spectrum(input, 3333);
      const peaks = new PeakDetector({ noiseMethod: 'median' }).detectPeaks(
        f.bins,
        f.startHz,
        f.binSizeHz,
      );
      expect(peaks).toHaveLength(1);
      expect(Math.abs(peaks[0].frequency - (centerHz + bin * f.binSizeHz))).toBeLessThanOrEqual(
        f.binSizeHz / 2,
      );
    },
  );

  it.each([1.25, 4])(
    'keeps a weak neighbor as a carrier drifts through %f counts of noise',
    (width) => {
      let seed = 42;
      const noise = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (seed / 4294967296 - 0.5) * width;
      };
      const input = Buffer.alloc(2 * 819200);
      for (let i = 0; i < input.length; i++) {
        const phase = (2 * Math.PI * ((i >> 1) % 1024)) / 1024;
        const q = ((i % 2) * Math.PI) / 2;
        const dominant = i < 819200 ? 32 : 33;
        input[i] = Math.round(
          127.5 + 63.75 * Math.cos(phase * dominant - q) + 0.4 * Math.cos(phase * 37 - q) + noise(),
        );
      }
      const detector = new PeakDetector({ noiseMethod: 'median' });
      const frames = spectrum(input, 1777);
      expect(
        frames.map((f) =>
          detector.detectPeaks(f.bins, f.startHz, f.binSizeHz).map((p) => p.frequency),
        ),
      ).toEqual([
        [127564000, 127574000],
        [127566000, 127574000],
      ]);
    },
  );

  it('preserves two close carriers above the 8-bit rounding limit', () => {
    const block = Buffer.from(
      Array.from({ length: 2048 }, (_, i) => {
        const phase = (2 * Math.PI * (i >> 1)) / 1024;
        const q = ((i % 2) * Math.PI) / 2;
        return Math.round(127.5 + 63.75 * Math.cos(phase * 32 - q) + 16 * Math.cos(phase * 36 - q));
      }),
    );
    const [frame] = spectrum(Buffer.concat(Array(400).fill(block)), 4096);
    const peaks = new PeakDetector({ noiseMethod: 'median' }).detectPeaks(
      frame.bins,
      frame.startHz,
      frame.binSizeHz,
    );
    expect(peaks.map((p) => p.frequency)).toEqual([127564000, 127572000]);
  });

  it('rejects shifted DC and seeded noise after integration', () => {
    let seed = 2468;
    const noise = Buffer.from(
      Array.from({ length: 819200 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return 124 + (seed >>> 29);
      }),
    );
    const frames = spectrum(noise, 6151);
    expect(frames).toHaveLength(1);
    const f = frames[0];
    const detector = new PeakDetector({ noiseMethod: 'median' });
    expect(detector.detectPeaks(f.bins, f.startHz, f.binSizeHz)).toEqual([]);
    f.bins[512] = 0;
    expect(detector.detectPeaks(f.bins, f.startHz, f.binSizeHz)).toEqual([]);
  });
  it('waits for a fragmented header and valid samples and sends receiver commands', async () => {
    let commands = Buffer.alloc(0);
    const server = net.createServer((sock) => {
      sock.on('error', (e: NodeJS.ErrnoException) => {
        if (e.code !== 'ECONNRESET') throw e;
      });
      sock.write('RT');
      setTimeout(() => sock.write(Buffer.from('4c30000000050000001d', 'hex')), 10);
      sock.on('data', (data) => {
        commands = Buffer.concat([commands, data]);
        if (commands.length === 20) sock.write(Buffer.alloc(300000, 128));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as net.AddressInfo).port;
    const client = new RtlTcpClient({ centerHz, sampleRate, port, host: '127.0.0.1', gain: 20 });
    let bytes = 0;
    client.on('iq', (b) => {
      bytes += b.length;
    });
    try {
      await client.start();
      expect(bytes).toBeGreaterThanOrEqual(2048);
      const sent = new Map<number, number>();
      for (let i = 0; i < commands.length; i += 5)
        sent.set(commands[i], commands.readUInt32BE(i + 1));
      expect(sent).toEqual(
        new Map([
          [1, centerHz],
          [2, sampleRate],
          [3, 1],
          [4, 200],
        ]),
      );
    } finally {
      client.stop();
      server.close();
    }
  });
  it('rejects a non-radio server', async () => {
    const server = net.createServer((sock) => {
      sock.on('error', (e: NodeJS.ErrnoException) => {
        if (e.code !== 'ECONNRESET') throw e;
      });
      sock.end('not-radio!!!');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = new RtlTcpClient({
      centerHz,
      sampleRate,
      host: '127.0.0.1',
      port: (server.address() as net.AddressInfo).port,
    });
    try {
      await expect(client.start()).rejects.toThrow(/header/);
    } finally {
      client.stop();
      server.close();
    }
  });
});
