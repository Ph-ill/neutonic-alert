import Database from 'better-sqlite3';
import { readdirSync, readFileSync } from 'node:fs';
const migrationsDirectory = new URL('./migrations/', import.meta.url);
export function migrate(db: Database.Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT');
  for (const name of readdirSync(migrationsDirectory).filter(n => /^\d+.*\.sql$/.test(n)).sort()) {
    db.transaction(() => {
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(name)) return;
      db.exec(readFileSync(new URL(name, migrationsDirectory), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(name, Date.now());
    })();
  }
}
export function openDatabase(path: string): Database.Database {
  const db = new Database(path);
  try {
    db.pragma('foreign_keys = ON'); db.pragma('journal_mode = WAL'); db.pragma('busy_timeout = 5000');
    migrate(db); return db;
  } catch (error) { db.close(); throw error; }
}
