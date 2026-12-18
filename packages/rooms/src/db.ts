import type { DatabaseSync } from 'node:sqlite';

/** Migração própria e idempotente das salas (tabelas rooms/room_*). */
export function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      project_id TEXT,
      cwd TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'idle',
      settings_json TEXT NOT NULL,
      queue_json TEXT NOT NULL DEFAULT '[]',
      current_speaker TEXT,
      last_preview TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS room_participants (
      room_id TEXT NOT NULL REFERENCES rooms(id),
      id TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      json TEXT NOT NULL,
      session_id TEXT,
      last_seen_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (room_id, id)
    );
    CREATE TABLE IF NOT EXISTS room_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id),
      seq INTEGER NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL,
      speaker_json TEXT NOT NULL,
      text TEXT NOT NULL,
      mentions_json TEXT NOT NULL DEFAULT '[]',
      consensus INTEGER NOT NULL DEFAULT 0,
      session_id TEXT,
      client_message_id TEXT,
      UNIQUE (room_id, seq),
      UNIQUE (room_id, client_message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_room_messages_room ON room_messages(room_id, seq);
    CREATE TABLE IF NOT EXISTS room_usage (
      room_id TEXT PRIMARY KEY REFERENCES rooms(id),
      turns INTEGER NOT NULL DEFAULT 0,
      rounds INTEGER NOT NULL DEFAULT 0,
      elapsed_ms INTEGER NOT NULL DEFAULT 0,
      by_participant_json TEXT NOT NULL DEFAULT '{}'
    );
  `);
}
