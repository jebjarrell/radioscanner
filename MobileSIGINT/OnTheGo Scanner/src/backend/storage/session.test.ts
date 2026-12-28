// @vitest-environment node
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import BetterSqlite3 from 'better-sqlite3';
import { expect, it, vi } from 'vitest';

import { AircraftDatabase } from './aircraftDb';
import { DroneDatabase } from './droneDb';
import { SettingsDatabase } from './settingsDb';
import { SignalDatabase } from './signalDb';

it('preserves legacy disk mode on restart and keeps an explicit current preference', () => {
  const db = new BetterSqlite3(':memory:');
  db.exec(`CREATE TABLE user_settings(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);
           INSERT INTO user_settings VALUES('session_storage_mode','disk',1)`);
  const settings = new SettingsDatabase(db);
  expect(settings.getAll()['session.storageMode']).toBe('disk');
  settings.set('session.storageMode', 'memory');
  expect(new SettingsDatabase(db).getAll()['session.storageMode']).toBe('memory');
  db.close();
});

it('isolates demo settings and sessions, and refuses a demo backup as a live database', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scanner-demo-'));
  const file = path.join(dir, 'demo.sqlite');
  try {
    vi.stubEnv('USE_MOCK_DATA', '1');
    vi.stubEnv('SETTINGS_DB_FILE', path.join(dir, 'live-settings.sqlite'));
    vi.stubEnv('SESSION_DB_FILE', path.join(dir, 'live-session.sqlite'));
    const { settingsDb, sessionDb } = await import('./db.js');
    try {
      expect(settingsDb.memory).toBe(true);
      expect(sessionDb.memory).toBe(true);
      await sessionDb.backup(file);
    } finally {
      sessionDb.close();
      settingsDb.close();
    }
    vi.resetModules();
    vi.stubEnv('USE_MOCK_DATA', '0');
    vi.stubEnv('SETTINGS_DB_FILE', ':memory:');
    vi.stubEnv('SESSION_DB_FILE', file);
    await expect(import('./db.js')).rejects.toThrow('Demo backup');
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    unlinkSync(file);
    rmdirSync(dir);
  }
});

it('keeps the old command but leaves the historical requested center unknown', () => {
  const db = new BetterSqlite3(':memory:');
  db.exec(`CREATE TABLE signals(id INTEGER PRIMARY KEY,ts INTEGER,frequency REAL,signalStrength REAL,bandwidth REAL,deviceLat REAL,deviceLon REAL,centerHz INTEGER);
    INSERT INTO signals(id,ts,frequency,signalStrength,bandwidth,centerHz) VALUES(1,1000,156.8,-24,2000,156800000)`);
  const signals = new SignalDatabase(db);
  expect(signals.getRecent()).toMatchObject([{ centerHz: 156800000, requestedCenterHz: null }]);
  const [header, row] = signals.exportToCsv().trim().split('\n');
  expect(row.split(',')[header.split(',').indexOf('RequestedCenter_Hz')]).toBe('');
  db.close();
});

it('counts active frequencies across a busy interval and excludes old or unverified rows', () => {
  const db = new BetterSqlite3(':memory:');
  const signals = new SignalDatabase(db);
  const capture = { centerHz: 127500000, sampleRate: 2048000, gain: 20, fix: null };
  const now = Date.now();
  signals.insertPeak(now - 11000, 127.5, -5, 2000, capture);
  signals.insertPeak(now, 127.4, -5, 2000);
  signals.insertPeak(now - 1000, 127.56, -6, 2000, capture);
  for (let i = 0; i < 250; i++) signals.insertPeak(now - i, 127.58, -7, 2000, capture);
  expect(signals.getActive(now).map((row) => row.frequency)).toEqual([127.58, 127.56]);
  db.close();
});

it('saves and reopens full histories without duplicating repeated frames or pruning old peaks', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scanner-test-'));
  const file = path.join(dir, 'saved.sqlite');
  const db = new BetterSqlite3(':memory:');
  const aircraft = new AircraftDatabase(db);
  const signals = new SignalDatabase(db);
  const drones = new DroneDatabase(db);
  const t = Date.now() - 7200000;
  const ac = {
    ts: t,
    icao: 'A234BC',
    callsign: 'ABC',
    lat: 30,
    lon: -85,
    altitude: 1000,
    speed: 100,
    heading: 55,
    verticalRate: null,
    squawk: null,
  };
  const drone = {
    droneId: 'Test,123',
    manufacturer: null,
    model: null,
    droneLat: 30,
    droneLon: -85,
    droneAltitude: 40,
    operatorLat: null,
    operatorLon: null,
    speed: null,
    heading: null,
    uaType: null,
    lastSeen: t,
    source: 'bluetooth' as const,
  };
  aircraft.insertBatch([ac, ac, { ...ac, ts: t + 1000, lat: 31 }]);
  drones.insertBatch([drone, drone, { ...drone, lastSeen: t + 1000 }]);
  signals.insertPeak(t, 127.564, -6.02, 2000, {
    centerHz: 127500000,
    sampleRate: 2048000,
    gain: 20,
    fix: { lat: 35, lon: -85, timestamp: t },
  });
  signals.insertPeak(Date.now(), 127.564, -6.02, 2000);
  await db.backup(file);
  db.close();
  const saved = new BetterSqlite3(file);
  try {
    expect(saved.pragma('integrity_check', { simple: true })).toBe('ok');
    const restored = new AircraftDatabase(saved);
    expect(restored.getCount()).toBe(2);
    expect(restored.getRecent()).toMatchObject([{ lat: 31 }]);
    expect(restored.exportToCsv(t, t)).toContain('ABC');
    const rid = new DroneDatabase(saved);
    expect(rid.getCount()).toBe(2);
    expect(rid.exportToCsv(t, t)).toContain('"Test,123"');
    expect(rid.exportToCsv(t, t)).not.toContain(new Date(t + 1000).toISOString());
    const radio = new SignalDatabase(saved);
    expect(radio.getCount()).toBe(2);
    expect(radio.exportToCsv(t, t)).toContain(
      '127.564,-6.02,2000,rtl_tcp-commanded,127500000,2048000,20,35,-85',
    );
  } finally {
    saved.close();
    unlinkSync(file);
    rmdirSync(dir);
  }
});
