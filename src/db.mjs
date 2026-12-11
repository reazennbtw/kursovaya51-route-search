import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, ensureDataDirectories } from './config.mjs';

ensureDataDirectories();

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
`);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'failed')),
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    params_json TEXT NOT NULL,
    error_json TEXT,
    results_json TEXT NOT NULL DEFAULT '[]',
    pid INTEGER,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_jobs_state_created
    ON jobs(state, created_at, id);
`);

export function utcNow() {
  return new Date().toISOString();
}

export function toPublicJob(row) {
  if (!row) return null;
  let error = null;
  let results = [];
  try { error = row.error_json ? JSON.parse(row.error_json) : null; } catch { error = null; }
  try { results = row.results_json ? JSON.parse(row.results_json) : []; } catch { results = []; }
  return {
    id: row.id,
    state: row.state,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error,
    results,
  };
}
