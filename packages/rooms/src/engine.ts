import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_ROOM_SETTINGS, PROVIDERS } from '@nexus/contracts';
import type {
  ApprovalLevel, ProviderId, QuotaSnapshot, RoomMessage, RoomParticipant, RoomRunner, RoomSettings, RoomState,
  RoomSummary, RoomUsage, WsEvent,
} from '@nexus/contracts';
import { migrate } from './db.ts';
import { trigramSimilarity, buildPrompt, DEFAULT_NAMES, detectConsensus, normName, parseMentions } from './prompt.ts';

export type EmitInfo = { event: WsEvent; roomId?: string };

export class RoomError extends Error {
  code: string; status: number;
  constructor(code: string, message: string, status = 400) { super(message); this.code = code; this.status = status; }
}

export type RoomEngineDeps = {
  db: DatabaseSync;
  runner: RoomRunner;
  emit: (info: EmitInfo) => void;
  quotas?: { get(refresh?: boolean): Promise<QuotaSnapshot[]> };
  now?: () => number;
  rng?: () => number;
  resolveProject?: (projectId: string) => string | null | undefined;
};

export type ParticipantInput = {
  id?: string; provider: ProviderId; name?: string; model?: string; effort?: string; mode?: string;
  role?: string; canWrite?: boolean; enabled?: boolean; maxTurns?: number | null; profileId?: string | null;
};
export type CreateRoomInput = {
  title: string; projectId?: string | null; cwd?: string; participants: ParticipantInput[]; settings?: Partial<RoomSettings>;
  confirmAll?: boolean;
};
export type UpdateRoomInput = { title?: string; participants?: ParticipantInput[]; settings?: Partial<RoomSettings>; confirmAll?: boolean };
export type PostMessageResult = { message: RoomMessage; duplicate: boolean };

type Job = { to: string[] | null; messageSeq: number };
type Rt = {
  driving: boolean; paused: boolean; stopped: boolean; step: number;
  waiters: Array<() => void>; aborts: Set<AbortController>; done: Promise<void> | null; quotaWarned: Set<string>;
};
type JobState = { turns: number; limit: string | null; out: Set<string>; failures: Map<string, number>; produced: number };
type TurnOutcome = 'ok' | 'failed' | 'skipped' | 'limit' | 'stopped';

const MAX_PARTICIPANTS = 6;
const TRUNC_NOTE = '\n[…truncado pelo Nexus: excedeu o limite de tamanho]';
const APPROVALS: (ApprovalLevel | null)[] = ['ask', 'edits', 'all', null];
// Guarda contra saída descontrolada quando o usuário não definiu limite de caracteres (não é um limite de conversa).
const RUNAWAY_CHARS = 200_000;
const RATE_RE = /rate[_ -]?limit|\b429\b|usage limit|quota exceeded/i;

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v : null);

function validateSettings(base: RoomSettings, patch: unknown, participantIds: string[]): RoomSettings {
  if (patch === undefined || patch === null) return base;
  if (typeof patch !== 'object' || Array.isArray(patch)) throw new RoomError('invalid_request', 'settings inválido');
  const p = patch as Record<string, unknown>;
  const s: RoomSettings = { ...base };
  const num = (k: keyof RoomSettings, min: number, max: number, nullable = false) => {
    if (p[k] === undefined) return;
    const v = p[k];
    if (v === null && nullable) { (s as any)[k] = null; return; }
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new RoomError('invalid_request', `settings.${k} deve ser inteiro entre ${min} e ${max}`);
    (s as any)[k] = v;
  };
  const bool = (k: keyof RoomSettings) => {
    if (p[k] === undefined) return;
    if (typeof p[k] !== 'boolean') throw new RoomError('invalid_request', `settings.${k} deve ser booleano`);
    (s as any)[k] = p[k];
  };
  if (p.style !== undefined) {
    if (!['debate', 'parallel', 'roundrobin', 'free'].includes(p.style as string)) throw new RoomError('invalid_request', 'settings.style inválido');
    s.style = p.style as RoomSettings['style'];
  }
  num('maxRounds', 1, 1000, true); num('maxTotalTurns', 1, 5000, true); num('turnTimeoutMs', 100, 6 * 3_600_000);
  num('maxCharsPerTurn', 100, 100_000, true); num('pauseAtQuotaPercent', 1, 100);
  bool('stopOnConsensus'); bool('pauseBetweenRounds');
  if (p.synthesizerId !== undefined) {
    if (p.synthesizerId !== null && (typeof p.synthesizerId !== 'string' || !participantIds.includes(p.synthesizerId))) throw new RoomError('invalid_request', 'settings.synthesizerId deve ser o id (ou nome) de um participante');
    s.synthesizerId = p.synthesizerId as string | null;
  }
  if (p.approval !== undefined) {
    if (!APPROVALS.includes(p.approval as any)) throw new RoomError('invalid_request', 'settings.approval inválido');
    s.approval = p.approval as ApprovalLevel | null;
  }
  return s;
}

export function createRoomEngine(deps: RoomEngineDeps) {
  const { db, runner } = deps;
  const now = deps.now ?? (() => Date.now());
  const rng = deps.rng ?? Math.random;
  migrate(db);

  const rts = new Map<string, Rt>();
  const rtOf = (id: string): Rt => {
    let r = rts.get(id);
    if (!r) { r = { driving: false, paused: false, stopped: false, step: 0, waiters: [], aborts: new Set(), done: null, quotaWarned: new Set() }; rts.set(id, r); }
    return r;
  };
  const nonce = () => Array.from({ length: 12 }, () => Math.floor(rng() * 16).toString(16)).join('');

  // ---------- leitura ----------
  const roomRow = (id: string): any => db.prepare('SELECT * FROM rooms WHERE id = ? AND archived = 0').get(id);
  const requireRoom = (id: string): any => { const r = roomRow(id); if (!r) throw new RoomError('not_found', 'sala não encontrada', 404); return r; };
  function participantsOf(id: string): RoomParticipant[] {
    return (db.prepare('SELECT json FROM room_participants WHERE room_id = ? ORDER BY position').all(id) as any[]).map((r) => JSON.parse(r.json));
  }
  const settingsOf = (row: any): RoomSettings => ({ ...DEFAULT_ROOM_SETTINGS, ...JSON.parse(row.settings_json) });
  function usageOf(id: string): RoomUsage {
    const u: any = db.prepare('SELECT * FROM room_usage WHERE room_id = ?').get(id);
    if (!u) return { turns: 0, turnsByParticipant: {}, rounds: 0, elapsedMs: 0 };
    return { turns: u.turns, rounds: u.rounds, elapsedMs: u.elapsed_ms, turnsByParticipant: JSON.parse(u.by_participant_json) };
  }
  function summary(id: string): RoomSummary {
    const row = requireRoom(id);
    return {
      id, title: row.title, projectId: row.project_id ?? null, cwd: row.cwd, createdAt: row.created_at, updatedAt: row.updated_at,
      state: row.state as RoomState, participants: participantsOf(id), settings: settingsOf(row), usage: usageOf(id),
      currentSpeakerId: row.current_speaker ?? null, ...(row.last_preview ? { lastMessagePreview: row.last_preview } : {}),
    };
  }
  const toMessage = (r: any): RoomMessage => ({
    id: r.id, roomId: r.room_id, seq: r.seq, round: r.round, ts: r.ts, speaker: JSON.parse(r.speaker_json), text: r.text,
    mentions: JSON.parse(r.mentions_json), ...(r.consensus ? { consensus: true } : {}), ...(r.session_id ? { sessionId: r.session_id } : {}),
  });
  const maxSeq = (id: string): number => ((db.prepare('SELECT MAX(seq) AS m FROM room_messages WHERE room_id = ?').get(id) as any)?.m ?? 0);

  // ---------- escrita básica ----------
  const emitState = (id: string) => { try { deps.emit({ event: { type: 'room.state', room: summary(id) }, roomId: id }); } catch { /* sala arquivada */ } };
  function setState(id: string, state: RoomState, speaker?: string | null) {
    const cur = roomRow(id); if (!cur) return;
    db.prepare('UPDATE rooms SET state = ?, current_speaker = ?, updated_at = ? WHERE id = ?')
      .run(state, speaker === undefined ? cur.current_speaker ?? null : speaker, now(), id);
    emitState(id);
  }
  function appendMessage(id: string, m: { speaker: RoomMessage['speaker']; text: string; round?: number; mentions?: string[]; consensus?: boolean; sessionId?: string; clientMessageId?: string; messageId?: string }): RoomMessage {
    const seq = maxSeq(id) + 1;
    const msg: RoomMessage = {
      id: m.messageId ?? `rm_${randomUUID()}`, roomId: id, seq, round: m.round ?? 0, ts: now(), speaker: m.speaker, text: m.text,
      mentions: m.mentions ?? [], ...(m.consensus ? { consensus: true } : {}), ...(m.sessionId ? { sessionId: m.sessionId } : {}),
    };
    db.prepare('INSERT INTO room_messages (id, room_id, seq, round, ts, speaker_json, text, mentions_json, consensus, session_id, client_message_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(msg.id, id, seq, msg.round, msg.ts, JSON.stringify(msg.speaker), msg.text, JSON.stringify(msg.mentions), msg.consensus ? 1 : 0, msg.sessionId ?? null, m.clientMessageId ?? null);
    if (m.speaker.kind !== 'system') db.prepare('UPDATE rooms SET last_preview = ?, updated_at = ? WHERE id = ?').run(m.text.replace(/\s+/g, ' ').slice(0, 140), now(), id);
    deps.emit({ event: { type: 'room.message.completed', message: msg }, roomId: id });
    return msg;
  }
  const systemMsg = (id: string, text: string, round = 0) => appendMessage(id, { speaker: { kind: 'system', name: 'Nexus' }, text, round });
  const limitEvent = (id: string, reason: string, participantId?: string) =>
    deps.emit({ event: { type: 'room.limit', reason, ...(participantId ? { participantId } : {}) }, roomId: id });

  function bumpUsage(id: string, pid: string | null, elapsed: number, rounds = 0) {
    const u = usageOf(id);
    if (pid) { u.turns++; u.turnsByParticipant[pid] = (u.turnsByParticipant[pid] ?? 0) + 1; }
    u.rounds += rounds; u.elapsedMs += Math.max(0, elapsed);
    db.prepare('INSERT INTO room_usage (room_id, turns, rounds, elapsed_ms, by_participant_json) VALUES (?,?,?,?,?) ON CONFLICT(room_id) DO UPDATE SET turns=excluded.turns, rounds=excluded.rounds, elapsed_ms=excluded.elapsed_ms, by_participant_json=excluded.by_participant_json')
      .run(id, u.turns, u.rounds, u.elapsedMs, JSON.stringify(u.turnsByParticipant));
  }

  // ---------- criação / edição ----------
  function normalizeParticipants(inputs: unknown, existing: RoomParticipant[] = []): RoomParticipant[] {
    if (!Array.isArray(inputs) || inputs.length < 1) throw new RoomError('invalid_request', 'participants deve ter ao menos 1 item');
    if (inputs.length > MAX_PARTICIPANTS) throw new RoomError('invalid_request', `no máximo ${MAX_PARTICIPANTS} participantes`);
    const out: RoomParticipant[] = []; const names = new Set<string>(); const ids = new Set<string>();
    const explicit = new Set(inputs.map((o: any) => (typeof o?.name === 'string' ? normName(o.name) : '')).filter(Boolean));
    for (const raw of inputs) {
      if (!raw || typeof raw !== 'object') throw new RoomError('invalid_request', 'participante inválido');
      const r = raw as Record<string, unknown>;
      if (!PROVIDERS.includes(r.provider as ProviderId)) throw new RoomError('invalid_request', 'provedor inválido (codex|claude|antigravity)');
      const provider = r.provider as ProviderId;
      const prev = typeof r.id === 'string' ? existing.find((e) => e.id === r.id) : undefined;
      if (typeof r.id === 'string' && !prev && !/^[\w.-]{1,40}$/.test(r.id)) throw new RoomError('invalid_request', 'id de participante inválido');
      let name = r.name === undefined ? null : str(r.name, 30);
      if (r.name !== undefined && (name === null || !/^[\p{L}\p{N}_.-]+$/u.test(name))) throw new RoomError('invalid_request', 'name deve ter 1-30 caracteres (letras, números, _ . -) sem espaços');
      if (name === null) {
        const base = DEFAULT_NAMES[provider]; name = base; let n = 2;
        while (names.has(normName(name)) || explicit.has(normName(name))) name = `${base}${n++}`;
      }
      if (names.has(normName(name))) throw new RoomError('invalid_request', `nome de participante duplicado: ${name}`);
      names.add(normName(name));
      for (const k of ['model', 'effort', 'mode', 'role'] as const) if (r[k] !== undefined && r[k] !== null && (typeof r[k] !== 'string' || (r[k] as string).length > (k === 'role' ? 300 : 120))) throw new RoomError('invalid_request', `${k} inválido`);
      if (r.maxTurns !== undefined && r.maxTurns !== null && (!Number.isInteger(r.maxTurns) || (r.maxTurns as number) < 1 || (r.maxTurns as number) > 100_000)) throw new RoomError('invalid_request', 'maxTurns inválido');
      if (r.profileId !== undefined && r.profileId !== null && (typeof r.profileId !== 'string' || r.profileId.length > 80)) throw new RoomError('invalid_request', 'profileId inválido');
      for (const k of ['canWrite', 'enabled'] as const) if (r[k] !== undefined && typeof r[k] !== 'boolean') throw new RoomError('invalid_request', `${k} deve ser booleano`);
      const id = prev?.id ?? (typeof r.id === 'string' ? r.id : `p_${randomUUID().slice(0, 8)}`);
      if (ids.has(id)) throw new RoomError('invalid_request', 'id de participante duplicado');
      ids.add(id);
      out.push({
        id, provider, name,
        ...(r.model ? { model: r.model as string } : {}), ...(r.effort ? { effort: r.effort as string } : {}), ...(r.mode ? { mode: r.mode as string } : {}),
        ...(r.role ? { role: r.role as string } : {}),
        canWrite: r.canWrite === true, enabled: r.enabled !== false,
        ...(typeof r.maxTurns === 'number' ? { maxTurns: r.maxTurns } : {}),
        ...(typeof r.profileId === 'string' && r.profileId ? { profileId: r.profileId } : {}),
      });
    }
    if (!out.some((p) => p.enabled)) throw new RoomError('invalid_request', 'ao menos 1 participante deve estar habilitado');
    if (out.filter((p) => p.canWrite).length > 1) throw new RoomError('invalid_request', 'no máximo 1 participante com canWrite por sala');
    return out;
  }
  const checkApproval = (settings: RoomSettings, confirmAll?: boolean, patch?: unknown) => {
    const touched = patch === undefined || (patch as any)?.approval === 'all';
    if (touched && settings.approval === 'all' && confirmAll !== true) throw new RoomError('confirmation_required', "settings.approval = 'all' exige confirmAll:true", 400);
  };
  /** Aceita o NOME do participante em synthesizerId (a UI ainda não conhece os ids ao criar). */
  function withSynthName(sp: any, parts: RoomParticipant[]): any {
    if (!sp || typeof sp !== 'object' || typeof sp.synthesizerId !== 'string') return sp;
    const byName = parts.find((p) => normName(p.name) === normName(sp.synthesizerId));
    return byName ? { ...sp, synthesizerId: byName.id } : sp;
  }

  function createRoom(input: CreateRoomInput): RoomSummary {
    const title = str(input?.title, 120);
    if (!title) throw new RoomError('invalid_request', 'title obrigatório (até 120 caracteres)');
    let cwd: string | null = null; let projectId: string | null = null;
    if (typeof input.projectId === 'string' && input.projectId) {
      cwd = deps.resolveProject?.(input.projectId) ?? null;
      if (!cwd) throw new RoomError('not_found', 'projeto não encontrado', 404);
      projectId = input.projectId;
    } else if (typeof input.cwd === 'string' && input.cwd) cwd = input.cwd;
    if (!cwd) throw new RoomError('invalid_request', 'projectId ou cwd obrigatório');
    const participants = normalizeParticipants(input.participants);
    const settings = validateSettings({ ...DEFAULT_ROOM_SETTINGS }, withSynthName(input.settings, participants), participants.map((p) => p.id));
    checkApproval(settings, input.confirmAll);
    const id = `room_${randomUUID()}`; const t = now();
    db.exec('BEGIN');
    try {
      db.prepare('INSERT INTO rooms (id, title, project_id, cwd, state, settings_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, title, projectId, cwd, 'idle', JSON.stringify(settings), t, t);
      participants.forEach((p, i) => db.prepare('INSERT INTO room_participants (room_id, id, position, json) VALUES (?,?,?,?)').run(id, p.id, i, JSON.stringify(p)));
      db.prepare('INSERT INTO room_usage (room_id) VALUES (?)').run(id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    emitState(id);
    return summary(id);
  }

  const listRooms = (): RoomSummary[] =>
    (db.prepare('SELECT id FROM rooms WHERE archived = 0 ORDER BY updated_at DESC').all() as any[]).map((r) => summary(r.id));
  const getRoom = (id: string): RoomSummary | null => (roomRow(id) ? summary(id) : null);
  function getRoomWithMessages(id: string): RoomSummary & { messages: RoomMessage[] } {
    const s = summary(id);
    const rows = db.prepare('SELECT * FROM room_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 100').all(id) as any[];
    return { ...s, messages: rows.reverse().map(toMessage) };
  }
  function getMessages(id: string, opts: { cursor?: string | number; limit?: number } = {}): { messages: RoomMessage[]; nextCursor?: string } {
    requireRoom(id);
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const cur = opts.cursor === undefined || opts.cursor === '' ? Number.MAX_SAFE_INTEGER : Number(opts.cursor);
    if (!Number.isFinite(cur)) throw new RoomError('invalid_request', 'cursor inválido');
    const rows = db.prepare('SELECT * FROM room_messages WHERE room_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(id, cur, limit + 1) as any[];
    const page = rows.slice(0, limit).map(toMessage);
    return { messages: page, ...(rows.length > limit ? { nextCursor: String(page[page.length - 1]!.seq) } : {}) };
  }

  function updateRoom(id: string, input: UpdateRoomInput): RoomSummary {
    const row = requireRoom(id);
    if (!input || typeof input !== 'object') throw new RoomError('invalid_request', 'corpo inválido');
    let title = row.title as string;
    if (input.title !== undefined) { const t = str(input.title, 120); if (!t) throw new RoomError('invalid_request', 'title inválido'); title = t; }
    const existing = participantsOf(id);
    const next = input.participants !== undefined ? normalizeParticipants(input.participants, existing) : existing;
    let settings = validateSettings(settingsOf(row), withSynthName(input.settings, next), next.map((p) => p.id));
    if (settings.synthesizerId && !next.some((p) => p.id === settings.synthesizerId)) settings = { ...settings, synthesizerId: null };
    checkApproval(settings, input.confirmAll, input.settings ?? {});
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE rooms SET title = ?, settings_json = ?, updated_at = ? WHERE id = ?').run(title, JSON.stringify(settings), now(), id);
      if (input.participants !== undefined) {
        const keep = new Set(next.map((p) => p.id));
        for (const e of existing) if (!keep.has(e.id)) db.prepare('DELETE FROM room_participants WHERE room_id = ? AND id = ?').run(id, e.id);
        next.forEach((p, i) => {
          const prev = existing.find((e) => e.id === p.id);
          if (!prev) db.prepare('INSERT INTO room_participants (room_id, id, position, json) VALUES (?,?,?,?)').run(id, p.id, i, JSON.stringify(p));
          else {
            // trocar de provedor invalida a sessão oculta (nunca reaproveitar sessão de outro provedor)
            const reset = prev.provider !== p.provider;
            db.prepare(`UPDATE room_participants SET position = ?, json = ?${reset ? ', session_id = NULL, last_seen_seq = 0' : ''} WHERE room_id = ? AND id = ?`).run(i, JSON.stringify(p), id, p.id);
          }
        });
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    emitState(id);
    return summary(id);
  }

  function archiveRoom(id: string): void {
    requireRoom(id);
    stopRoom(id);
    db.prepare('UPDATE rooms SET archived = 1, updated_at = ? WHERE id = ?').run(now(), id);
  }

  // ---------- fila / mensagens ----------
  const queueOf = (row: any): Job[] => JSON.parse(row.queue_json);
  const saveQueue = (id: string, q: Job[]) => db.prepare('UPDATE rooms SET queue_json = ? WHERE id = ?').run(JSON.stringify(q), id);
  function takeJob(id: string): Job | null {
    const row = roomRow(id); if (!row) return null;
    const q = queueOf(row); const first = q.shift(); if (!first) return null;
    // junta mensagens seguintes com o mesmo destinatário numa única execução (evita debates repetidos)
    const sig = JSON.stringify(first.to);
    while (q.length && JSON.stringify(q[0]!.to) === sig) q.shift();
    saveQueue(id, q);
    return first;
  }

  function postMessage(id: string, input: { clientMessageId: string; text: string; to?: string[] }): PostMessageResult {
    const row = requireRoom(id);
    const cid = str(input?.clientMessageId, 120); const text = typeof input?.text === 'string' ? input.text : '';
    if (!cid) throw new RoomError('invalid_request', 'clientMessageId obrigatório');
    if (!text.trim() || text.length > 20_000) throw new RoomError('invalid_request', 'text obrigatório (até 20000 caracteres)');
    const dup = db.prepare('SELECT * FROM room_messages WHERE room_id = ? AND client_message_id = ?').get(id, cid) as any;
    if (dup) return { message: toMessage(dup), duplicate: true };
    const parts = participantsOf(id);
    let to: string[] | null = null;
    if (input.to !== undefined && input.to !== null) {
      if (!Array.isArray(input.to) || input.to.some((x) => typeof x !== 'string')) throw new RoomError('invalid_request', 'to deve ser string[]');
      const bad = input.to.find((x) => !parts.some((p) => p.id === x));
      if (bad) throw new RoomError('invalid_request', `participante desconhecido em to: ${bad}`);
      to = input.to.length ? [...new Set(input.to)] : null;
    }
    const mentions = parseMentions(text, parts);
    if (!to && mentions.length) to = mentions;
    const msg = appendMessage(id, { speaker: { kind: 'user', name: 'Usuário' }, text, mentions, clientMessageId: cid });
    const q = queueOf(row); q.push({ to, messageSeq: msg.seq }); saveQueue(id, q);
    // sala pausada (ativa ou após reinício) só retoma por resume/next; demais estados iniciam/continuam a fila
    if (!rtOf(id).driving && row.state !== 'paused') drive(id);
    return { message: msg, duplicate: false };
  }

  // ---------- controle ----------
  const releaseWaiters = (rt: Rt) => { rt.waiters.splice(0).forEach((f) => f()); };
  function pauseRoom(id: string): RoomSummary {
    const row = requireRoom(id); const rt = rtOf(id);
    if (row.state === 'paused') return summary(id);
    if (!rt.driving) throw new RoomError('conflict', 'a sala não está em execução', 409);
    rt.paused = true; // pausa suave: o turno atual termina; o próximo só começa após resume/next
    setState(id, 'paused');
    return summary(id);
  }
  function resumeRoom(id: string): RoomSummary {
    const row = requireRoom(id); const rt = rtOf(id);
    if (row.state !== 'paused') throw new RoomError('conflict', 'a sala não está pausada', 409);
    rt.paused = false; rt.step = 0;
    if (rt.driving) { releaseWaiters(rt); setState(id, 'running'); }
    else if (queueOf(row).length) drive(id);
    else setState(id, 'idle', null);
    return summary(id);
  }
  function nextTurn(id: string): RoomSummary {
    const row = requireRoom(id); const rt = rtOf(id);
    if (row.state !== 'paused') throw new RoomError('conflict', 'next só vale com a sala pausada', 409);
    if (!rt.driving && !queueOf(row).length) throw new RoomError('conflict', 'nada a avançar', 409);
    rt.paused = true; rt.step = 1;
    if (rt.driving) releaseWaiters(rt); else drive(id, true);
    return summary(id);
  }
  function stopRoom(id: string): RoomSummary {
    const row = requireRoom(id); const rt = rtOf(id);
    saveQueue(id, []);
    if (rt.driving) {
      rt.stopped = true; rt.paused = false;
      for (const ac of rt.aborts) ac.abort(new Error('stop'));
      releaseWaiters(rt);
    } else if (row.state !== 'idle' && row.state !== 'stopped') setState(id, 'stopped', null);
    return summary(id);
  }
  /** O host avisa que um participante aguarda aprovação humana (estado informativo). */
  function setWaitingApproval(id: string, waiting: boolean) {
    const row = roomRow(id); if (!row) return;
    if (waiting && row.state === 'running') setState(id, 'waiting_approval');
    else if (!waiting && row.state === 'waiting_approval') setState(id, 'running');
  }

  // ---------- quota ----------
  async function quotaBlock(id: string, rt: Rt, provider: ProviderId, limitPct: number): Promise<{ blocked: boolean; pct?: number }> {
    if (!deps.quotas) return { blocked: false };
    let snaps: QuotaSnapshot[] = [];
    try { snaps = await deps.quotas.get(); } catch { snaps = []; }
    const snap = snaps.find((s) => s.provider === provider);
    const pcts = (snap?.windows ?? []).map((w) => w.usedPercent).filter((x): x is number => typeof x === 'number');
    if (!snap || snap.source === 'unknown' || pcts.length === 0) {
      if (!rt.quotaWarned.has(provider)) {
        rt.quotaWarned.add(provider);
        systemMsg(id, `aviso: cota de ${provider} desconhecida; não bloqueando por cota.`);
      }
      return { blocked: false };
    }
    const max = Math.max(...pcts);
    return max >= limitPct ? { blocked: true, pct: Math.round(max) } : { blocked: false, pct: max };
  }

  // ---------- turno ----------
  async function gate(id: string, rt: Rt) {
    while (!rt.stopped && rt.paused) {
      if (rt.step > 0) { rt.step--; setState(id, 'running'); return; }
      if (roomRow(id)?.state !== 'paused') setState(id, 'paused', null);
      await new Promise<void>((r) => rt.waiters.push(r));
    }
    if (!rt.stopped && roomRow(id)?.state === 'paused') setState(id, 'running');
  }

  async function doTurn(id: string, rt: Rt, js: JobState, pid: string, round: number, kind: 'normal' | 'synthesis', forceReadOnly: boolean): Promise<TurnOutcome> {
    await gate(id, rt);
    if (rt.stopped) return 'stopped';
    const row = roomRow(id); if (!row) return 'stopped';
    const settings = settingsOf(row);
    const all = participantsOf(id);
    const p = all.find((x) => x.id === pid);
    if (!p || !p.enabled || js.out.has(pid)) return 'skipped';
    if (kind === 'normal' && settings.maxTotalTurns !== null && js.turns >= settings.maxTotalTurns) { js.limit ??= `maxTotalTurns (${settings.maxTotalTurns})`; return 'limit'; }
    if (typeof p.maxTurns === 'number' && (usageOf(id).turnsByParticipant[pid] ?? 0) >= p.maxTurns) {
      js.out.add(pid);
      systemMsg(id, `${p.name} atingiu o limite de ${p.maxTurns} turno(s) nesta sala.`, round);
      limitEvent(id, `maxTurns de ${p.name}`, pid);
      return 'skipped';
    }
    if (kind === 'normal') js.turns++; // reserva a vaga antes de qualquer await (turnos paralelos)
    const qb = await quotaBlock(id, rt, p.provider, settings.pauseAtQuotaPercent);
    if (qb.blocked) {
      if (kind === 'normal') js.turns--;
      js.out.add(pid);
      systemMsg(id, `pulado: cota de ${p.provider} em ${qb.pct}%`, round);
      limitEvent(id, `cota de ${p.provider} em ${qb.pct}%`, pid);
      return 'skipped';
    }
    if (rt.stopped) return 'stopped';

    // prompt: o que mudou desde o último turno deste participante
    const prow: any = db.prepare('SELECT session_id, last_seen_seq FROM room_participants WHERE room_id = ? AND id = ?').get(id, pid);
    const snapshot = maxSeq(id);
    const unseen = (db.prepare('SELECT * FROM room_messages WHERE room_id = ? AND seq > ? AND seq <= ? ORDER BY seq').all(id, prow?.last_seen_seq ?? 0, snapshot) as any[])
      .map(toMessage).filter((m) => m.speaker.kind === 'user' || (m.speaker.kind === 'participant' && m.speaker.participantId !== pid));
    const prompt = buildPrompt({
      roomTitle: row.title, self: p, others: all.filter((o) => o.id !== pid && o.enabled), style: settings.style, settings, round, kind, unseen, nonce: nonce(),
    });

    const messageId = `rm_${randomUUID()}`;
    deps.emit({ event: { type: 'room.turn.started', participantId: pid, round }, roomId: id });
    setState(id, 'running', pid);
    const ac = new AbortController(); rt.aborts.add(ac);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(new Error('timeout')); }, settings.turnTimeoutMs);
    const t0 = now();
    let acc = ''; let sessionId: string | null = prow?.session_id ?? null;
    let result: { ok: boolean; text: string; error?: string; sessionId?: string } | null = null; let thrown: any = null;
    try {
      result = await runner.runStream({
        provider: p.provider, profileId: p.profileId ?? null, cwd: row.cwd, roomId: id, participantId: pid, sessionId,
        title: `Sala: ${row.title} — ${p.name}`.slice(0, 120), prompt,
        options: { ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}), ...(p.mode ? { mode: p.mode } : {}) },
        readOnly: forceReadOnly || !p.canWrite, signal: ac.signal,
        onDelta: (text) => { if (!text) return; acc += text; deps.emit({ event: { type: 'room.message.delta', messageId, participantId: pid, text }, roomId: id }); },
        onSession: (sid) => { sessionId = sid; db.prepare('UPDATE room_participants SET session_id = ? WHERE room_id = ? AND id = ?').run(sid, id, pid); },
      });
    } catch (e) { thrown = e; }
    clearTimeout(timer); rt.aborts.delete(ac);
    if (result?.sessionId) { sessionId = result.sessionId; db.prepare('UPDATE room_participants SET session_id = ? WHERE room_id = ? AND id = ?').run(sessionId, id, pid); }
    bumpUsage(id, pid, now() - t0);
    const speaker = { kind: 'participant' as const, participantId: pid, provider: p.provider, name: p.name };

    if (rt.stopped) {
      if (acc.trim()) appendMessage(id, { speaker, text: acc + '\n[interrompido]', round, sessionId: sessionId ?? undefined, messageId });
      emitState(id);
      return 'stopped';
    }
    const errText = thrown ? String(thrown?.message ?? thrown) : result && !result.ok ? String(result.error ?? 'falha') : null;
    const errCode = thrown?.code ?? (result as any)?.code;
    const fail = () => { const f = (js.failures.get(pid) ?? 0) + 1; js.failures.set(pid, f); if (f >= 2) js.out.add(pid); emitState(id); return 'failed' as const; };
    if (errText !== null || timedOut) {
      const isRate = !timedOut && (errCode === 'rate_limit' || RATE_RE.test(errText ?? ''));
      if (timedOut) systemMsg(id, `${p.name}: tempo esgotado (${Math.round(settings.turnTimeoutMs / 1000)}s); seguindo.`, round);
      else if (isRate) {
        js.out.add(pid);
        systemMsg(id, `${p.provider} atingiu o limite do plano (${p.name}); retome quando renovar ou troque de conta. Nenhum modelo/provedor foi trocado.`, round);
        limitEvent(id, `rate limit de ${p.provider}`, pid);
      } else systemMsg(id, `falha de ${p.name}: ${(errText ?? 'erro').replace(/\s+/g, ' ').slice(0, 200)}`, round);
      return fail();
    }
    let text = (result!.text?.trim() ? result!.text : acc).trim();
    if (!text) { systemMsg(id, `${p.name} devolveu resposta vazia.`, round); return fail(); }
    const hardCap = settings.maxCharsPerTurn !== null ? settings.maxCharsPerTurn * 2 : RUNAWAY_CHARS;
    if (text.length > hardCap) text = text.slice(0, hardCap) + TRUNC_NOTE;
    const consensus = detectConsensus(text);
    const mentions = parseMentions(text, all).filter((m) => m !== pid);
    db.prepare('UPDATE room_participants SET last_seen_seq = ? WHERE room_id = ? AND id = ?').run(snapshot, id, pid);
    appendMessage(id, { speaker, text, round, mentions, consensus, sessionId: sessionId ?? undefined, messageId });
    js.produced++;
    emitState(id);
    return 'ok';
  }

  // ---------- execução de um job ----------
  async function runJob(id: string, rt: Rt, job: Job): Promise<{ limit: string | null }> {
    const js: JobState = { turns: 0, limit: null, out: new Set(), failures: new Map(), produced: 0 };
    const row = roomRow(id); if (!row) return { limit: null };
    const settings = settingsOf(row);
    const enabledIds = () => participantsOf(id).filter((p) => p.enabled).map((p) => p.id);
    let active = job.to && settings.style !== 'free' ? job.to.filter((x) => enabledIds().includes(x)) : enabledIds();
    if (!active.length) active = enabledIds();
    const single = active.length < 2;
    const style = settings.style;
    const roundsMax = style === 'roundrobin' || style === 'parallel' || single ? 1 : settings.maxRounds ?? Infinity;
    const flags = new Map<string, boolean>(); // última fala de cada participante nesta execução sinalizou CONSENSO?
    const lastMsgOf = (pid: string): RoomMessage | null => {
      const r = db.prepare("SELECT * FROM room_messages WHERE room_id = ? AND json_extract(speaker_json,'$.participantId') = ? ORDER BY seq DESC LIMIT 1").get(id, pid) as any;
      return r ? toMessage(r) : null;
    };
    const record = (pid: string) => flags.set(pid, !!lastMsgOf(pid)?.consensus);
    const allAgree = (who: string[]) => who.length >= 2 && who.every((x) => flags.get(x) === true);
    const roundEnd = () => bumpUsage(id, null, 0, 1);
    // Estagnação (NÃO é limite de conversa): falas quase idênticas às anteriores do mesmo participante por 2 rodadas seguidas => pausa.
    let stagnantRounds = 0;
    const isStagnant = (pid: string): boolean => {
      const rows = db.prepare("SELECT text FROM room_messages WHERE room_id = ? AND json_extract(speaker_json,'$.participantId') = ? ORDER BY seq DESC LIMIT 6").all(id, pid) as any[];
      if (rows.length < 2) return false;
      const cur = rows[0].text as string;
      return rows.slice(1).some((r) => trigramSimilarity(cur, r.text) > 0.8);
    };
    const stagnationPause = () => {
      systemMsg(id, 'Conversa estagnada (as falas não trazem informação nova); retome ou encerre.');
      stagnantRounds = 0; rt.paused = true; setState(id, 'paused', null);
    };

    if (style === 'parallel') {
      const group = settings.maxTotalTurns === null ? active : active.slice(0, settings.maxTotalTurns);
      if (group.length < active.length) js.limit = `maxTotalTurns (${settings.maxTotalTurns})`;
      await gate(id, rt);
      if (!rt.stopped) { await Promise.all(group.map((pid) => doTurn(id, rt, js, pid, 1, 'normal', true))); roundEnd(); }
    } else if (style === 'free') {
      const limitTurns = Math.min(settings.maxTotalTurns ?? Infinity, (settings.maxRounds ?? Infinity) * active.length);
      let next: string | null = job.to?.[0] ?? null;
      let lastSpeaker: string | null = null; const spoke: string[] = []; let n = 0;
      while (!rt.stopped) {
        if (single && n >= 1) break;
        if (settings.maxTotalTurns !== null && js.turns >= settings.maxTotalTurns) { js.limit ??= `maxTotalTurns (${settings.maxTotalTurns})`; break; }
        if (n >= limitTurns) { if (settings.stopOnConsensus && settings.maxRounds !== null && n < (settings.maxTotalTurns ?? Infinity)) js.limit ??= `maxRounds (${settings.maxRounds}) sem consenso`; break; }
        const cand = active.filter((x) => !js.out.has(x));
        if (!cand.length) { js.limit ??= 'nenhum participante disponível'; break; }
        if (!next || !cand.includes(next)) {
          const usage = usageOf(id).turnsByParticipant;
          const pool = cand.filter((x) => x !== lastSpeaker);
          next = (pool.length ? pool : cand).slice().sort((a, b) => (usage[a] ?? 0) - (usage[b] ?? 0))[0]!;
        }
        const o = await doTurn(id, rt, js, next, Math.floor(n / active.length) + 1, 'normal', false);
        if (o === 'stopped' || o === 'limit') break;
        n++;
        if (o === 'ok') {
          lastSpeaker = next; record(next); if (!spoke.includes(next)) spoke.push(next);
          if (settings.stopOnConsensus && allAgree(spoke)) break;
          stagnantRounds = isStagnant(next) ? stagnantRounds + 1 : 0;
          if (stagnantRounds >= active.length * 2 && active.length > 1) stagnationPause();
          next = (lastMsgOf(next)?.mentions ?? []).find((x) => x !== next && cand.includes(x) && !js.out.has(x)) ?? null;
        } else next = null;
        if (n % active.length === 0) { roundEnd(); if (settings.pauseBetweenRounds && n < limitTurns) rt.paused = true; }
      }
      if (n % active.length !== 0) roundEnd();
    } else {
      // debate | roundrobin: rodadas com todos os ativos, em ordem
      for (let round = 1; round <= roundsMax && !rt.stopped; round++) {
        const spoke: string[] = []; let hitLimit = false;
        for (const pid of active) {
          const o = await doTurn(id, rt, js, pid, round, 'normal', false);
          if (o === 'stopped') break;
          if (o === 'limit') { hitLimit = true; break; }
          if (o === 'ok') { spoke.push(pid); record(pid); }
        }
        if (rt.stopped) break;
        roundEnd();
        if (hitLimit) break;
        if (!spoke.length) { js.limit ??= 'nenhum participante conseguiu responder'; break; }
        if (settings.stopOnConsensus && !single && allAgree(spoke)) break;
        if (!single && roundsMax > 2) {
          stagnantRounds = spoke.every(isStagnant) ? stagnantRounds + 1 : 0;
          if (stagnantRounds >= 2 && round < roundsMax) stagnationPause();
        }
        if (round >= roundsMax) { if (!single && style === 'debate' && settings.stopOnConsensus) js.limit ??= `maxRounds (${settings.maxRounds}) sem consenso`; break; }
        if (settings.pauseBetweenRounds) rt.paused = true;
      }
    }

    // síntese final opcional (não conta no maxTotalTurns; sempre somente leitura)
    const synthId = settingsOf(roomRow(id) ?? row).synthesizerId;
    if (synthId && !rt.stopped && js.produced > 0 && !js.out.has(synthId)) await doTurn(id, rt, js, synthId, 99, 'synthesis', true);
    if (js.limit) limitEvent(id, js.limit);
    return { limit: js.limit };
  }

  // ---------- driver (uma execução por sala) ----------
  function drive(id: string, stepFirst = false) {
    const rt = rtOf(id);
    if (rt.driving) return;
    rt.driving = true; rt.stopped = false; if (!stepFirst) rt.step = 0;
    rt.done = (async () => {
      let last: { limit: string | null } = { limit: null };
      try {
        while (true) {
          const row = roomRow(id); if (!row || !queueOf(row).length) break;
          const job = takeJob(id); if (!job) break;
          setState(id, 'running');
          last = await runJob(id, rt, job);
          if (rt.stopped) break;
        }
      } catch (e: any) {
        try { systemMsg(id, `erro interno da sala: ${String(e?.message ?? e).slice(0, 200)}`); } catch { /* ignora */ }
        last = { limit: 'erro interno' };
      } finally {
        rt.driving = false;
        const stopped = rt.stopped; rt.paused = false; rt.step = 0; rt.stopped = false;
        if (roomRow(id)) setState(id, stopped ? 'stopped' : last.limit ? 'limit_reached' : 'idle', null);
      }
    })();
  }

  // ---------- recuperação após reinício ----------
  function recover() {
    const rows = db.prepare("SELECT id FROM rooms WHERE archived = 0 AND state IN ('running','waiting_approval')").all() as any[];
    for (const r of rows) {
      // nunca reexecuta um turno possivelmente em andamento (pode ter escrito algo): apenas pausa e avisa
      db.prepare("UPDATE rooms SET state = 'paused', current_speaker = NULL, updated_at = ? WHERE id = ?").run(now(), r.id);
      systemMsg(r.id, 'Sala interrompida pelo reinício. Nada foi reexecutado; use "continuar" para retomar a fila.');
      emitState(r.id);
    }
  }
  recover();

  async function whenIdle(id: string): Promise<void> {
    while (rts.get(id)?.driving) await rts.get(id)!.done;
  }
  async function stop(): Promise<void> {
    for (const rt of rts.values()) if (rt.driving) { rt.stopped = true; rt.paused = false; for (const ac of rt.aborts) ac.abort(new Error('shutdown')); releaseWaiters(rt); }
    await Promise.all([...rts.values()].map((r) => r.done?.catch(() => {})));
  }

  return {
    createRoom, listRooms, getRoom, getRoomWithMessages, getMessages, updateRoom, archiveRoom, postMessage,
    pause: pauseRoom, resume: resumeRoom, stopRoom, next: nextTurn, setWaitingApproval, whenIdle, stop,
  };
}
export type RoomEngine = ReturnType<typeof createRoomEngine>;
