// @vitest-environment node
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { afterEach, expect, it, vi } from 'vitest';

import { BluetoothRidClient } from './clients/bluetoothRidClient';
import { KismetRidClient } from './clients/kismetRid';
import { GpsClient } from './gpsClient';
import { HealthMonitor } from './health';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('suppresses invalid, missing, expired and disconnected GPS positions', async () => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const gps = new GpsClient('127.0.0.1', (server.address() as net.AddressInfo).port);
  const connection = once(server, 'connection');
  const opening = gps.start();
  const [socket] = await connection;
  try {
    const [watch] = await once(socket, 'data');
    await opening;
    expect(watch.toString()).toContain('"enable":true');
    expect(gps.getStatus().lastFix).toBeNull();
    socket.write('{"class":"TPV","mode":3,"lat":35,');
    await delay(10);
    expect(gps.getStatus().lastFix).toBeNull();
    socket.write('"lon":-85}\n');
    await vi.waitFor(() => expect(gps.getStatus().lastFix?.lat).toBe(35));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11000);
    expect(gps.getStatus().lastFix).toBeNull();
    clock.mockRestore();
    socket.write('bad line\n{"class":"TPV","mode":1}\n');
    await vi.waitFor(() => expect(gps.getStatus().lastFix).toBeNull());
    socket.write('{"class":"TPV","mode":2,"lat":0,"lon":-1}\n');
    await vi.waitFor(() => expect(gps.getStatus().lastFix?.lat).toBe(0));
    socket.end();
    await vi.waitFor(() => expect(gps.getStatus().connected).toBe(false));
    expect(gps.getStatus().lastFix).toBeNull();
  } finally {
    gps.stop();
    socket.destroy();
    server.close();
  }
});

it('normalizes Kismet seconds, rejects stale detections and distinguishes unavailable feeds', async () => {
  const now = Math.floor(Date.now() / 1000);
  const client = new KismetRidClient();
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          [now, now - 60, undefined].map((time) => ({
            'uav.id': 'test',
            'kismet.device.base.last_time': time,
          })),
        ),
      )
      .mockResolvedValueOnce(new Response('', { status: 401 })),
  );
  expect(await client.fetchRemoteId()).toMatchObject([{ lastSeen: now * 1000, source: 'kismet' }]);
  expect(client.available).toBe(true);
  expect(await client.fetchRemoteId()).toEqual([]);
  expect(client.available).toBe(false);
});

it('never contacts live services during a demo', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const bluetooth = vi.spyOn(BluetoothRidClient.prototype, 'start').mockResolvedValue();
  const radio = vi.spyOn(net, 'createConnection');
  const monitor = new HealthMonitor({ useMockData: true, disableWebSocket: true });
  try {
    await monitor.start();
    const frame = await monitor.getSnapshot();
    expect(frame.mode).toBe('mock');
    expect(frame.aircraft.length).toBeGreaterThan(0);
    expect(frame.drone.ridAvailable).toBe(false);
    expect(bluetooth).not.toHaveBeenCalled();
    expect(radio).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    monitor.stop();
  }
});
