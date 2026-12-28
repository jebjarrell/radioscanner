import BetterSqlite3 from 'better-sqlite3';

import type { AircraftRecord } from './validation.js';

export const csvEscape = (value: unknown): string => {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

export class AircraftDatabase {
  private readonly insertStmt: BetterSqlite3.Statement<AircraftRecord & { source: string }>;

  constructor(
    private readonly db: BetterSqlite3.Database,
    private readonly source: 'live' | 'mock' = 'live',
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS aircraft_observations(
        icao TEXT NOT NULL,callsign TEXT,altitude REAL,speed REAL,heading REAL,
        lat REAL,lon REAL,vertical_rate REAL,squawk TEXT,last_seen INTEGER NOT NULL,
        source TEXT NOT NULL,PRIMARY KEY(icao,last_seen,source)
      );
      CREATE INDEX IF NOT EXISTS idx_aircraft_time ON aircraft_observations(last_seen);
    `);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='aircraft'").get()) {
      db.exec(`INSERT OR IGNORE INTO aircraft_observations
        SELECT icao,callsign,altitude,speed,heading,lat,lon,vertical_rate,squawk,last_seen,'legacy-unverified'
        FROM aircraft WHERE last_seen IS NOT NULL`);
    }
    this.insertStmt = db.prepare(`INSERT OR IGNORE INTO aircraft_observations
      VALUES(@icao,@callsign,@altitude,@speed,@heading,@lat,@lon,@verticalRate,@squawk,@ts,@source)`);
  }
  insertBatch(records: AircraftRecord[]): void {
    this.db.transaction(() => {
      for (const row of records) this.insertStmt.run({ ...row, source: this.source });
    })();
  }

  getCount(): number {
    return (
      this.db.prepare('SELECT COUNT(*) AS n FROM aircraft_observations').get() as { n: number }
    ).n;
  }

  getRecent(limit: number = 200): Array<{
    icao: string;
    callsign: string | null;
    altitude: number | null;
    speed: number | null;
    heading: number | null;
    lat: number | null;
    lon: number | null;
    vertical_rate: number | null;
    squawk: string | null;
    last_seen: number;
  }> {
    return this.db
      .prepare(
        `
      SELECT icao, callsign, altitude, speed, heading, lat, lon, vertical_rate, squawk, last_seen
      FROM (SELECT *,ROW_NUMBER() OVER(PARTITION BY icao ORDER BY last_seen DESC) AS rank FROM aircraft_observations)
      WHERE rank=1
      ORDER BY last_seen DESC
      LIMIT ?
    `,
      )
      .all(limit) as Array<{
      icao: string;
      callsign: string | null;
      altitude: number | null;
      speed: number | null;
      heading: number | null;
      lat: number | null;
      lon: number | null;
      vertical_rate: number | null;
      squawk: string | null;
      last_seen: number;
    }>;
  }

  exportToCsv(start?: number, end?: number): string {
    try {
      const rows = this.db
        .prepare(
          `
        SELECT icao, callsign, altitude, speed, heading, lat, lon, last_seen,source
        FROM aircraft_observations
        WHERE (? IS NULL OR last_seen >= ?)
          AND (? IS NULL OR last_seen <= ?)
        ORDER BY last_seen DESC
      `,
        )
        .all(start ?? null, start ?? null, end ?? null, end ?? null) as Array<{
        icao: string;
        callsign: string | null;
        altitude: number | null;
        speed: number | null;
        heading: number | null;
        lat: number | null;
        lon: number | null;
        last_seen: number;
        source: string;
      }>;

      const header = 'ICAO,Callsign,Altitude,Speed,Heading,Latitude,Longitude,LastSeen,Source\n';
      const body = rows
        .map((row) =>
          [
            csvEscape(row.icao),
            csvEscape(row.callsign),
            csvEscape(row.altitude),
            csvEscape(row.speed),
            csvEscape(row.heading),
            csvEscape(row.lat),
            csvEscape(row.lon),
            csvEscape(new Date(row.last_seen).toISOString()),
            row.source,
          ].join(','),
        )
        .join('\n');

      return `${header}${body}${body ? '\n' : ''}`;
    } catch (error) {
      console.error('Failed to export aircraft to CSV:', error);
      throw new Error(
        `Aircraft export failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }
}
