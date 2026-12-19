import fs from 'node:fs';
import type { DB } from './client.js';

/**
 * Versioned, idempotent migrations keyed on PRAGMA user_version.
 * Existing databases (created before migrations existed) have
 * user_version = 0 but already contain the base tables, so every step
 * checks before it alters. Safe to run on every open.
 */
const POST_COLUMNS: [string, string][] = [
  ['user_state', 'TEXT'],
  ['state_at', 'INTEGER'],
  ['notified_at', 'INTEGER'],
  ['discord_message_id', 'TEXT'],
  ['id_source', 'TEXT'],
];

function columns(db: DB, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

function addColumnIfMissing(db: DB, table: string, name: string, type: string): void {
  if (!columns(db, table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}

const MIGRATIONS: { version: number; up: (db: DB) => void }[] = [
  {
    version: 1,
    up(db) {
      db.exec(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
    },
  },
  {
    version: 2,
    up(db) {
      // User classification + notification outbox state on posts.
      for (const [name, type] of POST_COLUMNS) addColumnIfMissing(db, 'posts', name, type);
      // Run outcome, so a checkpoint-killed run is not "finished".
      addColumnIfMissing(db, 'runs', 'status', 'TEXT');
      db.exec(
        `UPDATE runs SET status = CASE WHEN finished_at IS NOT NULL THEN 'success' ELSE 'failed' END
         WHERE status IS NULL`,
      );
      db.exec('CREATE INDEX IF NOT EXISTS idx_posts_outbox ON posts(matched, notified_at, user_state)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status, id)');
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

export function migrate(db: DB): number {
  let version = Number(db.pragma('user_version', { simple: true }) ?? 0);
  for (const m of MIGRATIONS) {
    if (version >= m.version) continue;
    const tx = db.transaction(() => {
      m.up(db);
      db.pragma(`user_version = ${m.version}`);
    });
    tx();
    version = m.version;
  }
  return version;
}
