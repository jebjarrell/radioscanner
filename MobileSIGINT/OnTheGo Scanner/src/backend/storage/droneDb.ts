import type BetterSqlite3 from 'better-sqlite3';

import type { RemoteIdPayload } from '../clients/kismetRid.js';

import { csvEscape } from './aircraftDb.js';

export class DroneDatabase {
  private readonly insert: BetterSqlite3.Statement;
  constructor(private readonly db: BetterSqlite3.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS drone_observations(
     drone_id TEXT NOT NULL,manufacturer TEXT,model TEXT,drone_lat REAL,drone_lon REAL,
     drone_altitude REAL,operator_lat REAL,operator_lon REAL,speed REAL,heading REAL,last_seen INTEGER NOT NULL,
     source TEXT NOT NULL,PRIMARY KEY(drone_id,last_seen,source));
     CREATE INDEX IF NOT EXISTS idx_drone_time ON drone_observations(last_seen);`);
    this.insert = db.prepare(
      'INSERT OR IGNORE INTO drone_observations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    );
  }
  insertBatch(rows: RemoteIdPayload[]): void {
    if (!rows.length) return;
    this.db.transaction(() => {
      for (const d of rows)
        this.insert.run(
          d.droneId,
          d.manufacturer,
          d.model,
          d.droneLat,
          d.droneLon,
          d.droneAltitude,
          d.operatorLat,
          d.operatorLon,
          d.speed,
          d.heading,
          d.lastSeen,
          d.source ?? 'unknown',
        );
    })();
  }
  getCount() {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM drone_observations').get() as { n: number })
      .n;
  }
  exportToCsv(start?: number, end?: number, id?: string): string {
    const rows = this.db
      .prepare(
        `SELECT * FROM drone_observations WHERE last_seen BETWEEN ? AND ?
     AND (? IS NULL OR drone_id=?) ORDER BY last_seen DESC`,
      )
      .raw()
      .all(start ?? 0, end ?? Number.MAX_SAFE_INTEGER, id ?? null, id ?? null) as unknown[][];
    const header =
      'DroneId,Manufacturer,Model,DroneLat,DroneLon,DroneAltitude,OperatorLat,OperatorLon,Speed,Heading,LastSeen,Source\n';
    return (
      header +
      rows
        .map((row) => {
          row[10] = new Date(Number(row[10])).toISOString();
          return row.map(csvEscape).join(',');
        })
        .join('\n')
    );
  }
}
