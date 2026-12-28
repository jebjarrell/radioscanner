// @vitest-environment node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import BetterSqlite3 from 'better-sqlite3';
import { it, expect, vi } from 'vitest';
import { WebSocket } from 'ws';

async function listen(server: net.Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return String((server.address() as net.AddressInfo).port);
}

it('connects to one receiver on the saved port and exports only measured samples with a GPS fix', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scanner-api-'));
  const settings = path.join(dir, 'settings.sqlite');
  const saved = path.join(dir, 'snapshot.sqlite');
  const sockets = new Set<net.Socket>();
  const observe = (s: net.Socket) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
    s.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code !== 'ECONNRESET') throw e;
    });
  };
  let connections = 0;
  const references = [
    { requested: 127500000, command: 127436000, target: 127564000, rate: 2048000 },
    { requested: 156800000, command: 156736000, target: 156800000, rate: 2048000 },
    { requested: 462625000, command: 462550000, target: 462625000, rate: 2400000 },
    { requested: 467562500, command: 467487500, target: 467562500, rate: 2400000 },
  ];
  const received: number[] = [];
  const rtl = net.createServer((s) => {
    observe(s);
    const scanNumber = ++connections;
    s.write(Buffer.from('52544c30000000050000001d', 'hex'));
    let commands = Buffer.alloc(0);
    s.on('data', (chunk) => {
      commands = Buffer.concat([commands, chunk]);
      if (commands.length === 15) {
        const tune = commands.readUInt32BE(6);
        const rate = commands.readUInt32BE(1);
        received.push(tune);
        // The simulated station stays fixed as the receiver tunes.
        const delta = (references[scanNumber - 1]?.target ?? 156000000) - tune;
        const block = Buffer.from(
          Array.from({ length: 2048 }, (_, i) =>
            Math.round(
              127.5 *
                (1 +
                  0.5 *
                    Math.cos((2 * Math.PI * delta * (i >> 1)) / rate - ((i % 2) * Math.PI) / 2)),
            ),
          ),
        );
        // On retry, give the receiver enough samples to connect but no full spectrum.
        const seconds = scanNumber > 5 ? 0.05 : 0.25;
        s.write(Buffer.concat(Array(Math.ceil((rate * seconds) / 1024) + 1).fill(block)));
      }
    });
  });
  const gps = net.createServer((s) => {
    observe(s);
    s.once('data', () => s.write('{"class":"TPV","mode":3,"lat":35,"lon":-85}\n'));
  });
  const feed = http.createServer((req, res) => {
    const now = Math.floor(Date.now() / 1000);
    res.end(
      JSON.stringify(
        req.url?.includes('aircraft')
          ? {
              now,
              aircraft: Array.from({ length: 501 }, (_, i) => ({
                hex: (0x123abc + i).toString(16),
                lat: 32,
                lon: -84,
                seen: 1,
                seen_pos: 2,
              })),
            }
          : req.url?.includes('devices')
            ? [{ 'uav.id': 'TEST-123', 'kismet.device.base.last_time': now }]
            : {},
      ),
    );
  });
  const port = await listen(rtl);
  const gpsPort = await listen(gps);
  const feedPort = await listen(feed);
  const backend = net.createServer();
  const api = await listen(backend);
  await new Promise<void>((resolve) => backend.close(() => resolve()));
  const seed = new BetterSqlite3(settings);
  seed.exec('CREATE TABLE user_settings(key TEXT PRIMARY KEY,value TEXT, updated_at INTEGER)');
  seed.prepare('INSERT INTO user_settings VALUES(?,?,0)').run('services.rtlTcpPort', port);
  seed.close();
  const token = randomUUID();
  const child = spawn(process.execPath, ['--import', 'tsx/esm', 'src/backend/server.ts'], {
    windowsHide: true,
    env: {
      ...process.env,
      USE_MOCK_DATA: '0',
      NODE_ENV: 'production',
      BACKEND_HOST: '127.0.0.1',
      BACKEND_PORT: api,
      DUMP1090_HOST: '127.0.0.1',
      DUMP1090_PORT: feedPort,
      KISMET_HOST: '127.0.0.1',
      KISMET_PORT: feedPort,
      RTL_TCP_HOST: '127.0.0.1',
      RTL_TCP_PORT: '',
      GPSD_HOST: '127.0.0.1',
      GPSD_PORT: gpsPort,
      SCANNER_DESKTOP: '1',
      SCANNER_DISABLE_BLE: '1',
      SESSION_DB_FILE: ':memory:',
      SETTINGS_DB_FILE: settings,
      SESSION_SAVE_TOKEN: token,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', (b) => {
    errors += b;
  });
  const exit = once(child, 'exit');
  const base = 'http://127.0.0.1:' + api;
  const post = (route: string, payload: object) =>
    fetch(base + '/api/' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-scanner-save': token },
      body: JSON.stringify(payload),
    });
  try {
    await vi.waitFor(
      async () => {
        if (child.exitCode !== null) throw new Error(errors);
        const status = (await (await fetch(base + '/health')).json()) as {
          gps: { lastFix?: object };
        };
        expect(status.gps.lastFix).toBeTruthy();
      },
      { timeout: 7000 },
    );
    const stream = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: 'file://' });
    try {
      const [message] = await once(stream, 'message');
      expect(JSON.parse(message.toString()).mode).toBe('live');
    } finally {
      stream.close();
    }
    expect(
      (await fetch(base + '/health', { headers: { Origin: 'http://localhost:5173.invalid' } })).ok,
    ).toBe(false);
    expect((await post('scan/start', { sweep: true, band: 'missing' })).status).toBe(400);
    expect(
      (await post('scan/start', { sweep: true, band: 'marine', sampleRate: 2400000 })).status,
    ).toBe(400);
    expect(connections).toBe(0);
    for (const { requested, command, target, rate } of references) {
      expect((await post('scan/start', { centerHz: requested, sampleRate: rate })).status).toBe(
        200,
      );
      expect(received[received.length - 1]).toBe(command);
      await vi.waitFor(
        async () => {
          const csv = await (await fetch(base + '/api/export/csv?table=signals')).text();
          const [header, ...rows] = csv.trim().split('\n');
          expect(header).toContain('RequestedCenter_Hz');
          const matches = rows
            .map((row) => row.split(','))
            .filter((row) => Number(row[5]) === command);
          expect(matches).toHaveLength(1);
          const row = matches[0];
          expect(Number(row[1])).toBe(target / 1e6);
          expect(Number(row[2])).toBeCloseTo(-6.02, 1);
          expect(row.slice(4, 10)).toEqual([
            'rtl_tcp-commanded',
            String(command),
            String(rate),
            'auto',
            '35',
            '-85',
          ]);
          expect(Number(row[header.split(',').indexOf('RequestedCenter_Hz')])).toBe(requested);
        },
        { timeout: 3000 },
      );
    }
    expect(connections).toBe(4);
    expect((await post('scan/start', { sweep: true, band: 'marine' })).status).toBe(200);
    expect(received[4]).toBe(155936000);
    await vi.waitFor(async () => {
      const health = await (await fetch(base + '/health')).json();
      expect(health.sdr.coverage.steps[0].lastSampledAt).toBeGreaterThan(0);
      expect(health.sdr.coverage.steps[1].lastSampledAt).toBeNull();
    });
    const monitor = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: 'file://' });
    const seen: string[] = [];
    monitor.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      seen.push(
        msg.type === 'rf_spectrum'
          ? 'spectrum'
          : msg.signals.rtlTcpConnected
            ? 'connected'
            : 'reset',
      );
    });
    try {
      await vi.waitFor(() => expect(seen).toContain('spectrum'));
      seen.length = 0;
      expect(await (await post('service/retry', { service: 'rtlTcp' })).json()).toEqual({
        success: true,
      });
      await vi.waitFor(() => expect(seen).toContain('reset'));
      expect(seen).not.toContain('spectrum');
      const status = await (await fetch(base + '/health')).json();
      expect(status.sdr.coverage.steps[0].lastSampledAt).toBeNull();
    } finally {
      monitor.close();
    }
    expect((await post('scan/stop', {})).status).toBe(200);
    const droneCsv = await (await fetch(base + '/api/export/csv?table=drones')).text();
    expect(droneCsv).toContain('TEST-123');
    expect(droneCsv).not.toContain('1970-');
    expect((await post('session/save', { path: saved })).status).toBe(200);
    expect((await post('session/save', { path: saved })).status).toBe(409);
    const db = new BetterSqlite3(saved, { readonly: true });
    try {
      expect(
        db.prepare('SELECT COUNT(DISTINCT icao) AS n FROM aircraft_observations').get(),
      ).toEqual({ n: 501 });
      expect(
        db.prepare('SELECT speed,heading,altitude FROM aircraft_observations LIMIT 1').get(),
      ).toEqual({ speed: null, heading: null, altitude: null });
      expect(
        db.prepare('SELECT centerHz,requestedCenterHz FROM signals ORDER BY id LIMIT 4').all(),
      ).toEqual(references.map((r) => ({ centerHz: r.command, requestedCenterHz: r.requested })));
      for (const table of ['signals', 'drone_observations', 'aircraft_observations'])
        expect(db.prepare('SELECT 1 FROM ' + table).get()).toBeTruthy();
    } finally {
      db.close();
    }
    await post('session/shutdown', {});
    expect((await exit)[0]).toBe(0);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await exit;
    }
    for (const s of sockets) s.destroy();
    feed.closeAllConnections();
    feed.close();
    gps.close();
    rtl.close();
    for (const f of [settings, settings + '-shm', settings + '-wal', saved]) {
      if (existsSync(f)) unlinkSync(f);
    }
    rmdirSync(dir);
  }
}, 18000);
