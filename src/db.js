import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const path = resolve(process.env.RELAY_DB_PATH || 'data/relay-capstone.sqlite');
mkdirSync(dirname(path), { recursive: true });
export const db = new DatabaseSync(path);
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('draft','published')),
    definition_json TEXT NOT NULL, webhook_secret_hash TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES workflows(id),
    definition_json TEXT NOT NULL, input_json TEXT NOT NULL,
    status TEXT NOT NULL, current_node_id TEXT, trigger_type TEXT NOT NULL,
    error TEXT, steps_executed INTEGER NOT NULL DEFAULT 0, ai_tokens_used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS steps (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), sequence INTEGER NOT NULL,
    node_id TEXT NOT NULL, node_type TEXT NOT NULL, status TEXT NOT NULL,
    resolved_input_json TEXT, output_json TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    idempotency_key TEXT, tokens_prompt INTEGER, tokens_completion INTEGER,
    started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER, error TEXT,
    UNIQUE(run_id, sequence)
  );
  CREATE INDEX IF NOT EXISTS steps_run_idx ON steps(run_id,sequence);
  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), node_id TEXT NOT NULL,
    step_sequence INTEGER NOT NULL, message TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','cancelled')),
    decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status,created_at);
`);

export const now = () => new Date().toISOString();
export const json = value => JSON.stringify(value ?? null);
export function parse(value, fallback = null) { try { return JSON.parse(value); } catch { return fallback; } }
export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
