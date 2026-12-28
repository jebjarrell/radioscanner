import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';

import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';

import { BACKEND_CONFIG } from '../config/index.js';
import { RF_BANDS, isRfBand } from '../types/rf.js';

import { HealthMonitor, TelemetryFrame } from './health.js';
import type { SpectrumFrame } from './sdr/psdEngine.js';
import { RfController } from './sdr/rfController.js';
import { parseSettings, requiresRestart } from './services/settingsParser.js';
import { AircraftDatabase } from './storage/aircraftDb.js';
import { mockMode, sessionDb, settingsDb as settingsConnection } from './storage/db.js';
import { DroneDatabase } from './storage/droneDb.js';
import { SettingsDatabase } from './storage/settingsDb.js';
import { SignalDatabase } from './storage/signalDb.js';
import { ICAO, clamp, validateAircraft, type AircraftRecord } from './storage/validation.js';

const BACKEND_HOST = BACKEND_CONFIG.host;
const DEFAULT_PORT = 3000;
const BROADCAST_MS = 1_000;
const MAX_ALTITUDE_FT = 60_000;
const MAX_SPEED_KTS = 1_000;

type RfSpectrumPayload = SpectrumFrame & {
  peaks: Array<{ frequency: number; power: number }>;
};

const ScanStartSchema = z.object({
  sweep: z.boolean().optional(),
  band: z.string().min(1).optional(),
  centerHz: z.number().int().positive().max(0xffffffff).optional(),
  sampleRate: z
    .number()
    .int()
    .min(225001)
    .max(3200000)
    .refine((v) => v <= 300000 || v > 900000)
    .optional(),
  gain: z.union([z.literal('auto'), z.number().int().min(0).max(100)]).optional(),
  spanHz: z.number().int().positive().optional(),
});

const RetrySchema = z.object({
  service: z.string().min(1),
});

const SettingsSchema = z.object({
  key: z.string().min(1),
  value: z.string().optional(),
});

function normalizeHeading(value: number): number {
  const normalized = ((Math.round(value) % 360) + 360) % 360;
  return clamp(normalized, 0, 359);
}

function sanitizeAircraft(entry: TelemetryFrame['aircraft'][number]) {
  const hex = entry.hex?.trim();
  if (!hex || !ICAO.test(hex)) {
    return null;
  }

  const result: Record<string, unknown> = { hex };

  if (typeof entry.flight === 'string' && entry.flight.trim().length > 0) {
    result.flight = entry.flight.trim();
  }

  if (typeof entry.lat === 'number' && Number.isFinite(entry.lat)) {
    result.lat = clamp(entry.lat, -90, 90);
  }
  if (typeof entry.lon === 'number' && Number.isFinite(entry.lon)) {
    result.lon = clamp(entry.lon, -180, 180);
  }

  const altitude = typeof entry.alt_baro === 'number' ? entry.alt_baro : undefined;
  if (typeof altitude === 'number' && Number.isFinite(altitude)) {
    result.altitude = clamp(Math.round(altitude), 0, MAX_ALTITUDE_FT);
  }

  const record = entry as Record<string, unknown>;
  const groundSpeed =
    typeof record.gs === 'number'
      ? (record.gs as number)
      : typeof record.speed === 'number'
        ? (record.speed as number)
        : undefined;
  if (typeof groundSpeed === 'number' && Number.isFinite(groundSpeed)) {
    result.speed = clamp(Math.round(groundSpeed), 0, MAX_SPEED_KTS);
  }

  const heading =
    typeof record.track === 'number'
      ? (record.track as number)
      : typeof record.heading === 'number'
        ? (record.heading as number)
        : undefined;
  if (typeof heading === 'number' && Number.isFinite(heading)) {
    result.heading = normalizeHeading(heading);
  }

  if (typeof entry.seen === 'number' && Number.isFinite(entry.seen)) {
    result.lastSeen = Math.max(0, entry.seen);
  }

  return result;
}

function toAircraftRecord(
  entry: TelemetryFrame['aircraft'][number],
  timestamp: number,
): AircraftRecord | null {
  const icao = typeof entry.hex === 'string' ? entry.hex.trim().toUpperCase() : '';
  if (!icao || !ICAO.test(icao)) {
    return null;
  }

  const lat = typeof entry.lat === 'number' ? entry.lat : NaN;
  const lon = typeof entry.lon === 'number' ? entry.lon : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }

  const recordProps = entry as Record<string, unknown>;
  const speed =
    typeof recordProps.gs === 'number'
      ? recordProps.gs
      : typeof recordProps.speed === 'number'
        ? recordProps.speed
        : null;
  const heading =
    typeof recordProps.track === 'number'
      ? recordProps.track
      : typeof recordProps.heading === 'number'
        ? recordProps.heading
        : null;

  let verticalRate: number | null = null;
  if (typeof recordProps.baro_rate === 'number') {
    verticalRate = recordProps.baro_rate;
  } else if (typeof recordProps.vert_rate === 'number') {
    verticalRate = recordProps.vert_rate;
  }

  const squawk =
    typeof recordProps.squawk === 'string' && recordProps.squawk.trim().length > 0
      ? recordProps.squawk.trim()
      : null;

  const callsign =
    typeof entry.flight === 'string' && entry.flight.trim().length > 0 ? entry.flight.trim() : null;

  return {
    ts: entry.observedAt ?? timestamp,
    icao,
    callsign,
    lat,
    lon,
    altitude: entry.alt_baro ?? null,
    speed,
    heading,
    verticalRate,
    squawk,
  };
}

async function buildServer(): Promise<FastifyInstance> {
  const server = Fastify({ logger: false });

  await server.register(cors, {
    credentials: true,
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, true);
        return;
      }
      const allowed = [
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'http://localhost:4173',
        'http://127.0.0.1:4173',
      ];
      if (
        allowed.includes(origin) ||
        (process.env.SCANNER_DESKTOP === '1' && (origin === 'null' || origin === 'file://'))
      ) {
        cb(null, true);
        return;
      }
      cb(new Error('Origin not allowed by CORS'), false);
    },
  });

  await server.register(websocket);

  const settingsDb = new SettingsDatabase(settingsConnection);
  const { services } = parseSettings(settingsDb.getAll());
  const signalDb = new SignalDatabase(sessionDb);
  const rfController: RfController = new RfController(
    signalDb,
    {
      host: process.env.RTL_TCP_HOST || services.rtlTcpHost,
      port: Number(process.env.RTL_TCP_PORT) || services.rtlTcpPort,
    },
    () => healthMonitor.getGpsFix(),
  );
  const healthMonitor: HealthMonitor = new HealthMonitor({
    services,
    radio: rfController,
    useMockData: mockMode,
    disableWebSocket: true,
  });

  // Initialize with empty frame, will be populated after start
  let latestFrame: TelemetryFrame = {
    mode: mockMode ? 'mock' : 'live',
    timestamp: new Date().toISOString(),
    health: {
      rtlTcp: { connected: false },
      dump1090: { healthy: false },
      kismet: { available: false, ridEnabled: false },
      gps: { connected: false },
      timestamp: Date.now(),
    },
    aircraft: [],
    drone: { ridAvailable: false, bluetoothAvailable: false, detections: [] },
    signals: { rtlTcpConnected: false, gpsConnected: false },
  };
  const clients = new Set<WebSocket>();
  let broadcastTimer: NodeJS.Timeout | null = null;
  let shuttingDown = false;
  let lastProcessedTimestamp = 0;
  let latestRfFrame: RfSpectrumPayload | null = null;

  const aircraftDb = new AircraftDatabase(sessionDb, mockMode ? 'mock' : 'live');
  const droneDb = new DroneDatabase(sessionDb);
  let recordingError: string | undefined;
  // Capture observations at the source. Display limits, refresh intervals and
  // the map's combined view of drone feeds must never determine what is saved.
  function record(update: () => void) {
    if (shuttingDown) return;
    try {
      update();
    } catch (error) {
      recordingError = String(error);
      console.error('[recording]', error);
    }
  }
  healthMonitor.on('aircraft', ({ aircraft, now }) =>
    record(() => {
      const rows = aircraft
        .map((a) => toAircraftRecord(a, now))
        .filter((r): r is AircraftRecord => r !== null)
        .map(validateAircraft)
        .filter((r): r is AircraftRecord => r !== null);
      aircraftDb.insertBatch(rows);
    }),
  );
  healthMonitor.on('detections', (rows) => record(() => droneDb.insertBatch(rows)));
  rfController.on('recordingError', (error) => {
    recordingError = String(error);
  });

  const recordFrame = (frame: TelemetryFrame) => {
    if (shuttingDown || frame.health.timestamp < lastProcessedTimestamp) return;
    latestFrame = frame;
    lastProcessedTimestamp = frame.health.timestamp;
    frame.recordingError = recordingError;
    frame.persistent = !sessionDb.memory;
  };

  /**
   * Apply dynamic performance settings that don't require restart
   */
  const applyPerformanceSettings = (key: string, value: string): void => {
    if (key === 'performance.peakDetectionSensitivity') {
      const level = value as 'low' | 'medium' | 'high';
      if (level === 'low' || level === 'medium' || level === 'high') {
        rfController.setPeakSensitivity(level);
        if (process.env.NODE_ENV !== 'production') {
          console.log(`[server] Applied peak sensitivity: ${level}`);
        }
      }
    }
  };

  // Initialize peak sensitivity from settings on startup
  const initializeSettings = (): void => {
    const flat = settingsDb.getAll();
    const sensitivity = flat['performance.peakDetectionSensitivity'];
    if (sensitivity === 'low' || sensitivity === 'medium' || sensitivity === 'high') {
      rfController.setPeakSensitivity(sensitivity);
    }
  };

  initializeSettings();

  healthMonitor.on('health', (frame) => {
    recordFrame(frame);
  });

  healthMonitor.on('error', (err) => {
    if (process.env.NODE_ENV !== 'production') {
      console.error('[backend][health-monitor]', err);
    }
  });

  await healthMonitor.start();
  const snapshot = await healthMonitor.getSnapshot();
  recordFrame(snapshot);

  const sendToClients = (payload: string) => {
    for (const client of clients) {
      if (client.readyState !== client.OPEN) {
        clients.delete(client);
        continue;
      }
      try {
        client.send(payload);
      } catch (err) {
        // Log send failures even in production
        console.error('[websocket] Failed to send to client:', err);
        try {
          clients.delete(client);
          client.terminate();
        } catch (termErr) {
          // Log termination issues
          console.error('[websocket] Failed to terminate client:', termErr);
        }
      }
    }
  };

  const telemetry = () => {
    const rtlTcp = rfController.getStatus();
    return {
      ...latestFrame,
      health: { ...latestFrame.health, rtlTcp },
      signals: { ...latestFrame.signals, rtlTcpConnected: rtlTcp.connected },
    };
  };

  const broadcast = () => {
    const payload = JSON.stringify(telemetry());
    sendToClients(payload);
  };

  const broadcastRfFrame = (frame: RfSpectrumPayload) => {
    const payload = JSON.stringify({ type: 'rf_spectrum', payload: frame });
    sendToClients(payload);
  };

  rfController.on('spectrum', (frame) => {
    latestRfFrame = frame;
    broadcastRfFrame(frame);
  });

  rfController.on('error', (err) => {
    if (process.env.NODE_ENV !== 'production') {
      console.error('[backend][rf-controller]', err);
    }
  });

  // Clear stale spectra for open and reconnecting clients, including on retry.
  rfController.on('reset', () => {
    latestRfFrame = null;
    broadcast();
  });

  rfController.on('disconnect', () => {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('[backend][rf-controller] rtl_tcp disconnected');
    }
  });

  server.get('/ws', { websocket: true }, (socket: WebSocket) => {
    clients.add(socket);
    try {
      socket.send(JSON.stringify(telemetry()));
      if (latestRfFrame) {
        socket.send(JSON.stringify({ type: 'rf_spectrum', payload: latestRfFrame }));
      }
    } catch {
      clients.delete(socket);
      socket.close();
    }
    socket.on('close', () => {
      clients.delete(socket);
    });
    socket.on('error', () => {
      clients.delete(socket);
    });
  });

  server.get('/health', async (_request, reply) => {
    const snapshot = latestFrame.health;
    reply.send({
      pid: process.pid,
      mode: latestFrame.mode,
      sdr: rfController.getStatus(),
      gps: { ...snapshot.gps },
      adsb: { ...snapshot.dump1090 },
      kismet: { ...snapshot.kismet },
      timestamp: snapshot.timestamp,
    });
  });

  server.get('/api/aircraft', async (_request, reply) => {
    const aircraft = latestFrame.aircraft
      .map((entry) => sanitizeAircraft(entry))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry));
    reply.send({ aircraft });
  });

  server.get('/api/aircraft/cached', async (request, reply) => {
    const { limit } = request.query as { limit?: string };
    const limitNum = limit ? parseInt(limit, 10) : 200;
    const cachedAircraft = aircraftDb.getRecent(limitNum);
    reply.send({ aircraft: cachedAircraft });
  });

  server.get('/api/drones', async (_request, reply) => {
    reply.send({ drones: latestFrame.drone.detections });
  });
  server.get('/api/export/drone/:droneId', async (request, reply) => {
    const { droneId } = request.params as { droneId: string };
    const csv = droneDb.exportToCsv(undefined, undefined, droneId);
    reply.header('Content-Type', 'text/csv');
    reply.header(
      'Content-Disposition',
      `attachment; filename="drone_${encodeURIComponent(droneId)}_${Date.now()}.csv"`,
    );
    return csv;
  });

  server.get('/api/signals', async (request, reply) => {
    const active = (request.query as { active?: string }).active === '1';
    reply.send({ signals: active ? signalDb.getActive(Date.now()) : signalDb.getRecent(200) });
  });

  server.post('/api/session/save', async (request, reply) => {
    if (
      !process.env.SESSION_SAVE_TOKEN ||
      request.headers['x-scanner-save'] !== process.env.SESSION_SAVE_TOKEN
    ) {
      return reply.code(403).send({ error: 'Save requires the desktop session' });
    }
    const { path: targetPath } = (request.body ?? {}) as { path?: string };
    if (
      typeof targetPath !== 'string' ||
      !path.isAbsolute(targetPath) ||
      !/\.(sqlite|db)$/i.test(targetPath)
    ) {
      reply.code(400).send({ error: 'Missing path' });
      return;
    }

    try {
      const resolvedPath = path.resolve(targetPath);
      if (fs.existsSync(resolvedPath))
        return reply.code(409).send({ error: 'Choose a new session filename' });
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });

      await sessionDb.backup(resolvedPath);

      reply.send({ success: true, path: resolvedPath });
    } catch (err) {
      console.error('[session/save] backup failed', err);
      reply
        .code(500)
        .send({ success: false, error: err instanceof Error ? err.message : 'Unknown error' });
    }
  });

  server.get('/api/stats', async () => ({
    aircraftCount: aircraftDb.getCount(),
    droneCount: droneDb.getCount(),
    recordingError,
    mode: mockMode ? 'mock' : 'live',
    signalCount: signalDb.getCount(),
  }));

  // Get all settings (structured response)
  server.get('/api/settings', async () => {
    const flat = settingsDb.getAll();
    const structured = parseSettings(flat);
    return structured;
  });

  // Update single setting
  server.post('/api/settings', async (request, reply) => {
    const parsed = SettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return { success: false };
    }
    const { key, value } = parsed.data;
    settingsDb.set(key, value ?? '');

    // Apply dynamic settings that don't require restart
    applyPerformanceSettings(key, value ?? '');

    const needsRestart = requiresRestart([{ key, value: value ?? '' }]);
    return { success: true, requiresRestart: needsRestart };
  });

  // Bulk update settings
  server.post('/api/settings/bulk', async (request, reply) => {
    const body = request.body as { updates?: Array<{ key: string; value: string }> };
    if (!body?.updates || !Array.isArray(body.updates)) {
      reply.code(400).send({ success: false, error: 'Invalid updates array' });
      return;
    }

    try {
      settingsDb.setMany(body.updates);

      // Apply dynamic settings that don't require restart
      for (const { key, value } of body.updates) {
        applyPerformanceSettings(key, value);
      }

      const needsRestart = requiresRestart(body.updates);
      return { success: true, requiresRestart: needsRestart };
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      reply.code(500).send({ success: false, error: error.message });
    }
  });

  // Test service connection
  server.post('/api/settings/test-connection', async (request, reply) => {
    if (mockMode)
      return reply
        .code(409)
        .send({ success: false, message: 'Device checks disabled in demo mode' });
    const body = request.body as {
      service?: 'dump1090' | 'kismet' | 'rtlTcp' | 'gpsd';
      host?: string;
      port?: number;
    };

    if (!body?.service || !body?.host || !body?.port) {
      reply.code(400).send({ success: false, error: 'Missing service, host, or port' });
      return;
    }

    const { host, port } = body;
    const startTime = Date.now();
    try {
      // Raw TCP connect probe: works for HTTP services (dump1090, Kismet) and
      // plain-socket services (rtl_tcp, gpsd) alike; an HTTP request would
      // report raw-TCP services as down and a 404 as a failure.
      await new Promise<void>((resolve, rejectProbe) => {
        const socket = net.connect({ host, port });
        const timer = setTimeout(() => {
          socket.destroy();
          rejectProbe(new Error('Connection timed out'));
        }, 5000);
        socket.once('connect', () => {
          clearTimeout(timer);
          socket.end();
          resolve();
        });
        socket.once('error', (err) => {
          clearTimeout(timer);
          socket.destroy();
          rejectProbe(err);
        });
      });

      return { success: true, latencyMs: Date.now() - startTime };
    } catch (err) {
      const latencyMs = Date.now() - startTime;
      const error = err instanceof Error ? err.message : 'Connection failed';
      return { success: false, latencyMs, error };
    }
  });

  // Reset settings to defaults
  server.post('/api/settings/reset', async (request, reply) => {
    const body = request.body as {
      section?: 'services' | 'preferences' | 'notifications' | 'performance';
    };

    try {
      settingsDb.reset(body?.section);
      return { success: true, requiresRestart: body?.section === 'services' };
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      reply.code(500).send({ success: false, error: error.message });
    }
  });

  // Legacy endpoint for backward compatibility
  server.post('/api/settings/session-storage', async (request, reply) => {
    const body = request.body as { mode?: 'memory' | 'disk' };
    if (body?.mode !== 'memory' && body?.mode !== 'disk') {
      reply.code(400).send({ success: false, error: 'Invalid mode' });
      return;
    }
    settingsDb.set('session.storageMode', body.mode);
    reply.send({ success: true, message: 'Will apply on next restart.' });
  });

  server.post('/api/scan/start', async (request, reply) => {
    if (mockMode)
      return reply
        .code(409)
        .send({ success: false, message: 'Radio acquisition is disabled in demo mode' });
    const parseResult = ScanStartSchema.safeParse(request.body ?? {});
    if (!parseResult.success) {
      reply.code(400).send({
        success: false,
        message: 'Invalid scan request payload',
        issues: parseResult.error.issues,
      });
      return;
    }
    const { sweep, band, centerHz, spanHz } = parseResult.data;
    const preset = isRfBand(band) ? RF_BANDS[band] : undefined;
    const sampleRate = parseResult.data.sampleRate ?? preset?.sampleRate ?? 2048000;
    if (
      sweep &&
      (!preset ||
        sampleRate !== preset.sampleRate ||
        (centerHz !== undefined && centerHz !== preset.centerHz))
    )
      return reply
        .code(400)
        .send({ success: false, message: 'Sweeps require a known band and its preset settings' });
    if (spanHz !== undefined && spanHz !== sampleRate)
      return reply.code(400).send({ success: false, message: 'Span must match sample rate' });
    try {
      await rfController.start(parseResult.data);
      broadcast();
      reply.send({ success: true, message: 'RF scanning started' });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      reply.code(500).send({ success: false, message: error.message });
    }
  });

  server.post('/api/scan/stop', async (_request, reply) => {
    await rfController.stop();
    reply.send({ success: true });
  });

  server.get('/api/export/csv', async (request, reply) => {
    const query = request.query as
      | { table?: string; startTime?: string; endTime?: string }
      | undefined;
    if (!query?.table) {
      reply.code(400).send({ error: 'table query parameter required' });
      return;
    }
    const start = query.startTime ? Number.parseInt(query.startTime, 10) : undefined;
    const end = query.endTime ? Number.parseInt(query.endTime, 10) : undefined;
    const normalizedStart = Number.isFinite(start ?? NaN) ? start : undefined;
    const normalizedEnd = Number.isFinite(end ?? NaN) ? end : undefined;

    if (query.table === 'drones') {
      reply.header('Content-Type', 'text/csv');
      reply.header('Content-Disposition', 'attachment; filename="drones_' + Date.now() + '.csv"');
      return droneDb.exportToCsv(normalizedStart, normalizedEnd);
    }
    if (query.table === 'aircraft') {
      const csv = aircraftDb.exportToCsv(normalizedStart, normalizedEnd);
      reply.header('Content-Type', 'text/csv');
      reply.header('Content-Disposition', `attachment; filename="aircraft_${Date.now()}.csv"`);
      return csv;
    }
    if (query.table === 'signals') {
      const csv = signalDb.exportToCsv(normalizedStart, normalizedEnd);
      reply.header('Content-Type', 'text/csv');
      reply.header('Content-Disposition', `attachment; filename="signals_${Date.now()}.csv"`);
      return csv;
    }
    reply.code(400).send({ error: 'Unsupported table' });
  });

  server.post('/api/service/retry', async (request, reply) => {
    const parseResult = RetrySchema.safeParse(request.body);
    if (!parseResult.success) {
      reply.code(400).send({ success: false });
      return;
    }
    const success = await healthMonitor.retry(parseResult.data.service);
    if (parseResult.data.service.trim() === 'rtlTcp') broadcast();
    reply.send({ success });
  });

  // Broadcast cadence comes from performance.telemetryUpdateInterval
  // (restart-applied; see requiresRestart in settingsParser)
  const resolveBroadcastMs = (): number => {
    const raw = Number(settingsDb.getAll()['performance.telemetryUpdateInterval']);
    return Number.isFinite(raw) && raw >= 500 && raw <= 5000 ? raw : BROADCAST_MS;
  };
  broadcastTimer = setInterval(broadcast, resolveBroadcastMs());

  const shutdown = async (signal?: NodeJS.Signals | string, code = 0) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    if (broadcastTimer) {
      clearInterval(broadcastTimer);
      broadcastTimer = null;
    }

    for (const client of clients) {
      try {
        client.close();
      } catch {
        // ignore
      }
    }
    clients.clear();

    try {
      await server.close();
    } catch {
      // ignore close errors
    }

    try {
      await rfController.stop();
      latestRfFrame = null;
    } catch (err) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[backend] rf controller shutdown error', err);
      }
    }

    try {
      healthMonitor.stop();
    } catch (err) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[backend] health monitor shutdown error', err);
      }
    }

    try {
      sessionDb.close();
    } catch (err) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[backend] session DB close error', err);
      }
    }

    try {
      settingsDb.close();
    } catch (err) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[backend] settings DB close error', err);
      }
    }

    if (signal && process.env.NODE_ENV !== 'production') {
      console.info(`[backend] exiting via ${signal}`);
    }
    process.exit(code);
  };

  server.post('/api/session/shutdown', async (request, reply) => {
    if (
      !process.env.SESSION_SAVE_TOKEN ||
      request.headers['x-scanner-save'] !== process.env.SESSION_SAVE_TOKEN
    )
      return reply.code(403).send();
    reply.raw.once('finish', () => void shutdown('desktop'));
    return { success: true };
  });

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('uncaughtException', (err) => {
    console.error('[backend] uncaught exception', err);
    void shutdown('uncaughtException', 1);
  });

  const port = Number.parseInt(process.env.BACKEND_PORT ?? '', 10) || DEFAULT_PORT;

  try {
    await server.listen({ host: BACKEND_HOST, port });
    if (process.env.NODE_ENV !== 'production') {
      console.info(`[backend] listening on http://${BACKEND_HOST}:${port}`);
    }
  } catch (err) {
    console.error('[backend] failed to start server', err);
    await shutdown('startup-error', 1);
  }

  return server;
}

void buildServer();
