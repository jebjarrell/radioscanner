import fs from 'node:fs';
import path from 'node:path';

import BetterSqlite3 from 'better-sqlite3';

const ensureDir = (p: string) => {
  if (!fs.existsSync(p)) {
    fs.mkdirSync(p, { recursive: true });
  }
};

export const mockMode = ['1', 'true', 'yes', 'on'].includes(
  process.env.USE_MOCK_DATA?.trim().toLowerCase() ?? '',
);
const SETTINGS_DB_FILE = mockMode
  ? ':memory:'
  : process.env.SETTINGS_DB_FILE || path.join('.', 'data', 'settings.sqlite');
ensureDir(path.dirname(path.resolve(SETTINGS_DB_FILE)));

const settingsDb = new BetterSqlite3(SETTINGS_DB_FILE);
settingsDb.exec(`
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS user_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at INTEGER DEFAULT (strftime('%s','now')*1000)
  );
`);

const resolveSessionDbPath = (): string => {
  if (mockMode) return ':memory:';
  if (process.env.SESSION_DB_FILE) {
    return process.env.SESSION_DB_FILE;
  }
  // An unreadable or invalid disk preference must not silently start an
  // in-memory session. New sessions without a preference still use memory.
  const setting = settingsDb
    .prepare(
      `
    SELECT value FROM user_settings
    WHERE key IN ('session.storageMode', 'session_storage_mode')
    ORDER BY key = 'session.storageMode' DESC LIMIT 1
  `,
    )
    .get() as { value: string } | undefined;
  if (setting?.value === 'disk') return path.join('.', 'data', 'session.sqlite');
  if (setting && setting.value !== 'memory') throw new Error('Invalid session storage mode');
  return ':memory:';
};

const SESSION_DB_FILE = resolveSessionDbPath();
if (SESSION_DB_FILE !== ':memory:') {
  ensureDir(path.dirname(path.resolve(SESSION_DB_FILE)));
}

export const sessionDb = new BetterSqlite3(SESSION_DB_FILE);
// Backups include this marker. A demo saved explicitly must never become a live session.
if (
  !mockMode &&
  sessionDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scanner_demo'").get()
) {
  sessionDb.close();
  settingsDb.close();
  throw new Error('Demo backup selected as a live session. Choose a different session file.');
}
if (mockMode) sessionDb.exec('CREATE TABLE scanner_demo (is_demo INTEGER)');
export { settingsDb };

console.log(
  `[db] platform=${process.platform} session=${SESSION_DB_FILE} settings=${SETTINGS_DB_FILE}`,
);
