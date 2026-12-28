import BetterSqlite3 from 'better-sqlite3';

type SqliteDatabase = BetterSqlite3.Database;

type Capture = {
  centerHz: number;
  requestedCenterHz?: number;
  sampleRate: number;
  gain: number | 'auto';
  fix: { lat: number; lon: number; timestamp: number } | null;
};
type RecentSignalRow = {
  deviceLat: number | null;
  deviceLon: number | null;
  centerHz: number | null;
  requestedCenterHz: number | null;
  sampleRate: number | null;
  gain: string | null;
  fixTime: number | null;
  ts: number;
  frequency: number;
  signalStrength: number;
  bandwidth: number;
};

export class SignalDatabase {
  private readonly insertStmt: BetterSqlite3.Statement;
  private readonly recentStmt: BetterSqlite3.Statement;
  private readonly exportStmt: BetterSqlite3.Statement;

  constructor(private readonly db: SqliteDatabase) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS signals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        frequency REAL NOT NULL,
        signalStrength REAL NOT NULL,
        bandwidth REAL NOT NULL,
        deviceLat REAL,
        deviceLon REAL
      );
      CREATE INDEX IF NOT EXISTS idx_signals_ts ON signals(ts);
      CREATE INDEX IF NOT EXISTS idx_signals_freq ON signals(frequency);
    `);

    const columns = db.pragma('table_info(signals)') as { name: string }[];
    for (const [key, type] of Object.entries({
      centerHz: 'INTEGER',
      requestedCenterHz: 'INTEGER',
      sampleRate: 'INTEGER',
      gain: 'TEXT',
      fixTime: 'INTEGER',
    })) {
      if (!columns.some((c) => c.name === key))
        db.exec('ALTER TABLE signals ADD COLUMN ' + key + ' ' + type);
    }
    this.insertStmt = this.db.prepare(`
      INSERT INTO signals(ts,frequency,signalStrength,bandwidth,deviceLat,deviceLon,centerHz,sampleRate,gain,fixTime,requestedCenterHz)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)
    `);
    this.recentStmt = this.db.prepare(`
      SELECT ts, frequency, signalStrength, bandwidth,deviceLat,deviceLon,centerHz,sampleRate,gain,fixTime,requestedCenterHz
      FROM signals
      ORDER BY ts DESC
      LIMIT ?
    `);
    this.exportStmt = this.db.prepare(`
      SELECT ts, frequency, signalStrength, bandwidth,deviceLat,deviceLon,centerHz,sampleRate,gain,fixTime,requestedCenterHz
      FROM signals
      WHERE (? IS NULL OR ts >= ?)
        AND (? IS NULL OR ts <= ?)
      ORDER BY ts DESC
    `);
  }

  insertPeak(
    ts: number,
    frequencyMHz: number,
    dBfs: number,
    bandwidthHz: number,
    capture?: Capture,
  ): void {
    this.insertStmt.run(
      ts,
      frequencyMHz,
      dBfs,
      bandwidthHz,
      capture?.fix?.lat ?? null,
      capture?.fix?.lon ?? null,
      capture?.centerHz ?? null,
      capture?.sampleRate ?? null,
      capture ? String(capture.gain) : null,
      capture?.fix?.timestamp ?? null,
      capture?.requestedCenterHz ?? null,
    );
  }

  getRecent(limit = 200): RecentSignalRow[] {
    try {
      return this.recentStmt.all(limit) as RecentSignalRow[];
    } catch (error) {
      console.error('Failed to fetch recent signals:', { limit }, error);
      return [];
    }
  }

  getActive(now: number): RecentSignalRow[] {
    return this.db
      .prepare(
        `
      SELECT * FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY frequency ORDER BY ts DESC, id DESC) AS position
        FROM signals WHERE ts BETWEEN ? AND ? AND centerHz IS NOT NULL
      ) WHERE position=1 ORDER BY ts DESC
    `,
      )
      .all(now - 10000, now) as RecentSignalRow[];
  }

  getCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM signals').get() as { n: number }).n;
  }

  exportToCsv(start?: number, end?: number): string {
    try {
      const rows = this.exportStmt.all(
        start ?? null,
        start ?? null,
        end ?? null,
        end ?? null,
      ) as RecentSignalRow[];
      const header =
        'TimestampISO,FrequencyMHz,SignalStrength_dBFS,Bandwidth_Hz,Source,CommandedCenter_Hz,CommandedRate_Hz,CommandedGain_dB,DeviceLat,DeviceLon,FixTimestampISO,RequestedCenter_Hz\n';
      const lines = rows.map(
        (row) =>
          `${new Date(row.ts).toISOString()},${row.frequency},${row.signalStrength},${row.bandwidth},${row.centerHz == null ? 'legacy-unverified' : 'rtl_tcp-commanded'},${row.centerHz ?? ''},${row.sampleRate ?? ''},${row.gain ?? ''},${row.deviceLat ?? ''},${row.deviceLon ?? ''},${row.fixTime ? new Date(row.fixTime).toISOString() : ''},${row.requestedCenterHz ?? ''}`,
      );
      return header + lines.join('\n');
    } catch (error) {
      console.error('Failed to export signals to CSV:', error);
      throw new Error(
        `Signal export failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
  }
}
