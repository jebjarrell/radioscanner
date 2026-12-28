// @vitest-environment node
import { once } from 'node:events';
import net from 'node:net';

import BetterSqlite3 from 'better-sqlite3';
import { it, expect, vi } from 'vitest';

import { SignalDatabase } from '../storage/signalDb';

import { RfController } from './rfController';

function samples(bin: number, blocks: number) {
  const block = Buffer.from(
    Array.from({ length: 2048 }, (_, i) =>
      Math.round(
        127.5 + 63.75 * Math.cos((2 * Math.PI * bin * (i >> 1)) / 1024 - ((i % 2) * Math.PI) / 2),
      ),
    ),
  );
  return Buffer.concat(Array(blocks).fill(block));
}

it('retunes one socket, clears partial input, records only the current range and wraps', async () => {
  const db = new BetterSqlite3(':memory:');
  const signals = new SignalDatabase(db);
  const commands: number[] = [];
  let connections = 0;
  const sockets: net.Socket[] = [];
  const server = net.createServer((s) => {
    connections++;
    sockets.push(s);
    s.on('error', () => s.destroy());
    s.write(Buffer.from('52544c30000000050000001d', 'hex'));
    let pending = Buffer.alloc(0);
    s.on('data', (data) => {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 5) {
        if (pending[0] === 1) {
          commands.push(pending.readUInt32BE(1));
          // Initial 50 ms settle and enough data to connect, no complete frame yet.
          if (pending.readUInt32BE(1) === 155936000 && (commands.length === 1 || connections > 1))
            s.write(samples(32, 101));
        }
        pending = pending.subarray(5);
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const radio = new RfController(signals, {
    host: '127.0.0.1',
    port: (server.address() as net.AddressInfo).port,
  });
  const start = radio.start({ band: 'marine', sweep: true });
  try {
    await vi.waitFor(() => expect(commands).toEqual([155936000]));
    await start;
    expect(radio.getStatus().coverage?.steps.every((s) => s.lastSampledAt === null)).toBe(true);
    const first = once(radio, 'spectrum');
    sockets[0].write(samples(32, 399));
    const [frame] = await first;
    expect(frame.startHz).toBe(156000000);
    expect(frame.peaks.map((p: { frequency: number }) => p.frequency)).toEqual([156000000]);
    expect(frame.coverage.steps[1].lastSampledAt).toBeNull();
    expect(signals.getRecent()).toMatchObject([{ frequency: 156, centerHz: 155936000 }]);
    // The negative-frequency half of the capture lies outside the assigned range.
    sockets[0].write(samples(-64, 400));
    await vi.waitFor(() => expect(commands).toEqual([155936000, 156704000]));
    expect(signals.getCount()).toBe(1);
    expect(radio.getStatus().coverage?.steps[1].lastSampledAt).toBeNull();
    for (let i = 1; i < 8; i++) {
      const data = Buffer.concat([samples(-64, 100), samples(32, 800)]);
      sockets[0].write(data.subarray(0, 511));
      sockets[0].write(data.subarray(511));
      await vi.waitFor(() => expect(commands.length).toBe(i + 2));
    }
    expect(commands[8]).toBe(155936000);
    expect(connections).toBe(1);
    expect(radio.getStatus().coverage?.steps.every((s) => s.lastSampledAt !== null)).toBe(true);
    expect(frame.coverage.steps[1].lastSampledAt).toBeNull();
    expect(signals.getCount()).toBe(15);
    expect(signals.getRecent().some((row) => row.frequency === 161.376)).toBe(true);
    // A retry is a new acquisition and must begin with an empty coverage map.
    await radio.retry();
    expect(connections).toBe(2);
    expect(radio.getStatus().coverage?.steps.every((s) => s.lastSampledAt === null)).toBe(true);
    expect(radio.getStatus().commandedCenterHz).toBe(155936000);
    radio.setPeakSensitivity('low');
    const narrow = once(radio, 'spectrum');
    sockets[1].write(samples(32, 399));
    const [result] = await narrow;
    expect(result.peaks.map((p: { frequency: number }) => p.frequency)).toEqual([156000000]);
    await radio.stop();
    expect(radio.getStatus().connected).toBe(false);
    expect(radio.getStatus().coverage).toBeUndefined();
  } finally {
    await radio.stop();
    await start.catch(() => undefined);
    for (const s of sockets) s.destroy();
    server.close();
    db.close();
  }
}, 10000);
