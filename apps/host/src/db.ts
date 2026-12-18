import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE devices(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, last_seen_at INTEGER, revoked_at INTEGER, ip TEXT);
CREATE TABLE pairing_codes(
  code_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE TABLE pairing_requests(
  id TEXT PRIMARY KEY, device_name TEXT NOT NULL, ip TEXT, state TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, decided_at INTEGER,
  device_id TEXT, delivered INTEGER NOT NULL DEFAULT 0);
CREATE TABLE projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE COLLATE NOCASE, added_at INTEGER NOT NULL);
CREATE TABLE sessions(
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, external_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '', title_override TEXT, cwd TEXT NOT NULL DEFAULT '',
  project_id TEXT, updated_at INTEGER NOT NULL, created_at INTEGER,
  origin TEXT NOT NULL DEFAULT 'local', pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
  git_branch TEXT, state TEXT NOT NULL DEFAULT 'idle', last_preview TEXT, options TEXT NOT NULL DEFAULT '{}',
  UNIQUE(provider, external_id));
CREATE INDEX sessions_updated ON sessions(pinned DESC, updated_at DESC);
CREATE INDEX sessions_project ON sessions(project_id);
CREATE TABLE messages_cache(
  session_id TEXT NOT NULL, message_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL,
  PRIMARY KEY(session_id, message_id));
CREATE TABLE events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, occurred_at INTEGER NOT NULL,
  session_id TEXT, task_id TEXT, run_id TEXT, type TEXT NOT NULL, envelope TEXT NOT NULL);
CREATE INDEX events_session ON events(session_id, seq);
CREATE TABLE approvals(
  id TEXT PRIMARY KEY, adapter_approval_id TEXT NOT NULL, session_id TEXT NOT NULL, provider TEXT NOT NULL,
  request TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', resolved_by TEXT,
  requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, resolved_at INTEGER);
CREATE INDEX approvals_status ON approvals(status);
CREATE TABLE idempotency(
  client_message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL,
  response TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE audit_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, device_id TEXT, action TEXT NOT NULL,
  detail TEXT, ip TEXT);
CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`,
  },
  {
    version: 2,
    sql: `
ALTER TABLE sessions ADD COLUMN approval_override TEXT;
ALTER TABLE sessions ADD COLUMN delegated_from TEXT;
ALTER TABLE sessions ADD COLUMN delegation_depth INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 3,
    sql: `
ALTER TABLE sessions ADD COLUMN room_id TEXT;
ALTER TABLE sessions ADD COLUMN participant_id TEXT;
ALTER TABLE sessions ADD COLUMN participant_name TEXT;
CREATE INDEX sessions_room ON sessions(room_id);
ALTER TABLE events ADD COLUMN room_id TEXT;
CREATE INDEX events_room ON events(room_id, seq);
`,
  },
  {
    version: 4,
    sql: `
CREATE TABLE accounts(
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, label TEXT NOT NULL, home_dir TEXT NOT NULL,
  created_at INTEGER NOT NULL, is_default INTEGER NOT NULL DEFAULT 0);
ALTER TABLE sessions ADD COLUMN profile_id TEXT;
ALTER TABLE sessions ADD COLUMN guest_of TEXT;
CREATE INDEX sessions_profile ON sessions(provider, profile_id);
CREATE INDEX sessions_guest ON sessions(guest_of);
CREATE TABLE guest_messages(
  id TEXT PRIMARY KEY, parent_session_id TEXT NOT NULL, request_id TEXT NOT NULL, role TEXT NOT NULL,
  provider TEXT NOT NULL, profile_id TEXT, name TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL,
  share_back INTEGER NOT NULL DEFAULT 0, shared INTEGER NOT NULL DEFAULT 0,
  UNIQUE(request_id, role));
CREATE INDEX guest_parent ON guest_messages(parent_session_id, ts);
`,
  },
];

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(m.version, Date.now());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

export function kvGet(db: DatabaseSync, key: string): string | null {
  const r = db.prepare('SELECT value FROM kv WHERE key=?').get(key) as { value: string } | undefined;
  return r ? r.value : null;
}
export function kvSet(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
}

export function audit(db: DatabaseSync, action: string, deviceId: string | null, detail?: unknown, ip?: string | null): void {
  try {
    db.prepare('INSERT INTO audit_logs(ts, device_id, action, detail, ip) VALUES (?,?,?,?,?)').run(
      Date.now(), deviceId, action, detail === undefined ? null : JSON.stringify(detail), ip ?? null,
    );
  } catch {
    /* auditoria nunca derruba o fluxo */
  }
}
