import type { DatabaseSync } from 'node:sqlite';
import type { WsEnvelope, WsEvent } from '../../../packages/contracts/src/index.ts';
import { kvGet, kvSet } from './db.ts';
import { uuid } from './util.ts';

export type EmitCtx = { sessionId?: string; taskId?: string; runId?: string; roomId?: string };

/** Tipos entregues a todos os clientes (os demais só a quem se inscreveu na sessão). */
export const GLOBAL_TYPES = new Set([
  'account.login', 'room.state', 'room.turn.started', 'room.message.delta', 'room.message.completed', 'room.limit',
  'session.updated', 'approval.requested', 'approval.resolved', 'quota.updated', 'host.telemetry', 'task.state', 'run.updated', 'error',
]);

export class EventBus {
  db: DatabaseSync;
  retention: number;
  listeners = new Set<(env: WsEnvelope) => void>();
  /** Sessões ocultas de sala: o envelope herda o roomId. */
  resolveRoom: ((sessionId: string) => string | undefined) | null = null;
  private inserts = 0;
  private insert;

  constructor(db: DatabaseSync, retention: number) {
    this.db = db;
    this.retention = retention;
    this.insert = db.prepare(
      'INSERT INTO events(event_id, occurred_at, session_id, task_id, run_id, type, envelope, room_id) VALUES (?,?,?,?,?,?,?,?)',
    );
  }

  emit(event: WsEvent, ctx: EmitCtx = {}): WsEnvelope {
    const eventId = uuid();
    const occurredAt = Date.now();
    if (ctx.sessionId && !ctx.roomId) {
      const rid = this.resolveRoom?.(ctx.sessionId);
      if (rid) ctx = { ...ctx, roomId: rid };
    }
    const body = { eventId, occurredAt, ...ctx, event };
    if (event.type === 'host.telemetry') this.db.prepare("DELETE FROM events WHERE type='host.telemetry'").run();
    const r = this.insert.run(eventId, occurredAt, ctx.sessionId ?? null, ctx.taskId ?? null, ctx.runId ?? null, event.type, JSON.stringify(body), ctx.roomId ?? null);
    const env: WsEnvelope = { seq: Number(r.lastInsertRowid), ...body };
    if (++this.inserts % 500 === 0) this.prune();
    for (const l of this.listeners) {
      try { l(env); } catch { /* listener ruim não afeta os demais */ }
    }
    return env;
  }

  lastSeq(): number {
    const r = this.db.prepare('SELECT MAX(seq) AS m FROM events').get() as { m: number | null };
    if (r.m !== null) return r.m;
    const seqRow = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='events'").get() as { seq: number } | undefined;
    return seqRow?.seq ?? 0;
  }

  prunedUpTo(): number {
    return Number(kvGet(this.db, 'events_pruned_upto') ?? 0);
  }

  firstSeq(): number {
    const r = this.db.prepare('SELECT MIN(seq) AS m FROM events').get() as { m: number | null };
    return r.m ?? this.lastSeq() + 1;
  }

  prune(): void {
    const last = this.lastSeq();
    const cut = last - this.retention;
    if (cut <= 0) return;
    this.db.prepare('DELETE FROM events WHERE seq <= ?').run(cut);
    kvSet(this.db, 'events_pruned_upto', String(Math.max(cut, this.prunedUpTo())));
  }

  /** after mais antigo que a retenção (ou futuro) = lacuna: o cliente precisa recarregar snapshots. */
  isGap(after: number): boolean {
    if (after <= 0) return false;
    return after < this.prunedUpTo() || after > this.lastSeq();
  }

  replay(after: number, opts: { sessionId?: string; roomId?: string; globalOnly?: boolean } = {}): WsEnvelope[] {
    let rows: { seq: number; envelope: string; type: string }[];
    if (opts.roomId) {
      rows = this.db.prepare('SELECT seq, envelope, type FROM events WHERE seq > ? AND room_id = ? ORDER BY seq').all(after, opts.roomId) as typeof rows;
    } else if (opts.sessionId) {
      rows = this.db.prepare('SELECT seq, envelope, type FROM events WHERE seq > ? AND session_id = ? ORDER BY seq').all(after, opts.sessionId) as typeof rows;
    } else {
      rows = this.db.prepare('SELECT seq, envelope, type FROM events WHERE seq > ? ORDER BY seq').all(after) as typeof rows;
    }
    const out: WsEnvelope[] = [];
    for (const r of rows) {
      if (opts.globalOnly && !GLOBAL_TYPES.has(r.type)) continue;
      out.push({ seq: r.seq, ...JSON.parse(r.envelope) });
    }
    return out;
  }
}
