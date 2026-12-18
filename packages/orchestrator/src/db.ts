import type { DatabaseSync } from 'node:sqlite';

/** Migração própria e idempotente do orquestrador (tabelas orch_*-independentes: runs, tasks, ...). */
export function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_roles (
      id TEXT PRIMARY KEY,
      position INTEGER NOT NULL DEFAULT 0,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      client_key TEXT UNIQUE,
      title TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      project_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      mode TEXT NOT NULL,
      state TEXT NOT NULL,
      limits_json TEXT NOT NULL,
      plan_approved INTEGER NOT NULL DEFAULT 0,
      isolation TEXT NOT NULL DEFAULT 'none',
      base_commit TEXT,
      attention TEXT,
      deliverable_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id),
      seq INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL,
      role_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      role_json TEXT NOT NULL,
      permissions TEXT NOT NULL,
      heavy INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      session_id TEXT,
      result_text TEXT,
      error TEXT,
      cycle INTEGER NOT NULL DEFAULT 0,
      worktree_path TEXT,
      cwd TEXT,
      not_before INTEGER NOT NULL DEFAULT 0,
      lease_owner TEXT,
      lease_until INTEGER,
      heartbeat_at INTEGER,
      idempotency_key TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_run ON tasks(run_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_state ON tasks(state);
    CREATE TABLE IF NOT EXISTS task_dependencies (
      task_id TEXT NOT NULL REFERENCES tasks(id),
      depends_on TEXT NOT NULL REFERENCES tasks(id),
      PRIMARY KEY (task_id, depends_on)
    );
    CREATE TABLE IF NOT EXISTS handoffs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_handoffs_task ON handoffs(task_id);
  `);
}
