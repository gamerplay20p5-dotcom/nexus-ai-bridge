import { QueryClient } from '@tanstack/react-query';
import type {
  AccountLoginState, MessageSpeaker, RoomMessage, RoomSummary, CommandInfo, ConfigOption, PendingApproval, QuotaSnapshot, SessionSummary, UsageInfo, WsEnvelope, WsEvent,
} from '@nexus/contracts';
import { api, ApiError, type HostInfo } from './api';
import { createStore, uuid } from './store';

export type ConnState = 'connecting' | 'open' | 'closed';
export const conn = createStore<{ state: ConnState; everOpen: boolean; attempt: number }>({ state: 'connecting', everOpen: false, attempt: 0 });

export type Toast = { id: string; tag?: string; text: string; kind: 'info' | 'warn' | 'error' | 'ok'; href?: string; actionLabel?: string };
export const toasts = createStore<Toast[]>([]);
export function toast(text: string, kind: Toast['kind'] = 'info', extra?: { href?: string; actionLabel?: string; ttl?: number; tag?: string }) {
  const t: Toast = { id: uuid(), tag: extra?.tag, text, kind, href: extra?.href, actionLabel: extra?.actionLabel };
  toasts.set((l) => [...l.slice(-3), t]);
  setTimeout(() => toasts.set((l) => l.filter((x) => x.id !== t.id)), extra?.ttl ?? 6000);
}
export const dismissToast = (id: string) => toasts.set((l) => l.filter((x) => x.id !== id));

// ---------- estado "ao vivo" por sessão ----------
export type SendPayload = { clientMessageId: string; text: string; images?: { mime: string; dataBase64: string }[]; options?: { model?: string; effort?: string; mode?: string }; team?: boolean };
export type LiveItem =
  | { k: 'user'; id: string; text: string; status: 'pending' | 'sent' | 'failed'; queued?: boolean; imageCount?: number; payload?: SendPayload; ts: number }
  | { k: 'assistant'; id: string; text: string; done: boolean; ts: number }
  | { k: 'tool'; id: string; name: string; summary?: string; status: 'running' | 'ok' | 'error'; ts: number }
  | { k: 'auto'; id: string; title: string; detail: string; level: string; ts: number }
  | { k: 'guest'; id: string; requestId: string; guest: MessageSpeaker; text: string; done: boolean; sharedBack?: boolean; error?: string; ts: number }
  | { k: 'diff'; id: string; files: { path: string; added?: number; removed?: number }[]; unifiedDiff?: string; ts: number };

export type TurnState = 'running' | 'idle' | 'queued' | 'waiting_approval' | 'interrupted' | 'failed';
export type Live = { items: LiveItem[]; turn: TurnState | null; error?: string; errorCode?: string; options?: ConfigOption[]; commands?: CommandInfo[]; usage?: UsageInfo };
const EMPTY: Live = { items: [], turn: null };
export const accountLogin = createStore<Record<string, AccountLoginState>>({});
/** messageId de respostas convidadas devolvidas à IA dona do chat (o histórico do host não carrega esse sinal). */
export const guestShared = createStore<Record<string, boolean>>({});
export const live = createStore<Record<string, Live>>({});
export const getLive = (id: string): Live => live.get()[id] ?? EMPTY;
export function patchLive(id: string, fn: (l: Live) => Live) {
  live.set((all) => ({ ...all, [id]: fn(all[id] ?? EMPTY) }));
}
export function clearLiveSynced(id: string) {
  patchLive(id, (l) => ({ ...l, items: l.items.filter((i) => (i.k === 'user' && (i.status === 'pending' || i.status === 'failed')) || (i.k === 'guest' && (!i.done || !!i.error))) }));
}

export async function sendMessage(sessionId: string, payload: SendPayload, steer = false) {
  const existing = getLive(sessionId).items.find((i) => i.k === 'user' && i.id === payload.clientMessageId);
  if (!existing) {
    patchLive(sessionId, (l) => ({
      ...l,
      items: [...l.items, { k: 'user', id: payload.clientMessageId, text: payload.text, status: 'pending', imageCount: payload.images?.length, payload, ts: Date.now() }],
    }));
  } else {
    patchLive(sessionId, (l) => ({ ...l, items: l.items.map((i) => (i.k === 'user' && i.id === payload.clientMessageId ? { ...i, status: 'pending' as const } : i)) }));
  }
  try {
    const r = await api.send(sessionId, payload, steer);
    patchLive(sessionId, (l) => ({ ...l, items: l.items.map((i) => (i.k === 'user' && i.id === payload.clientMessageId ? { ...i, status: 'sent' as const, queued: r.queued } : i)) }));
  } catch (e) {
    const permanent = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
    patchLive(sessionId, (l) => ({ ...l, items: l.items.map((i) => (i.k === 'user' && i.id === payload.clientMessageId ? { ...i, status: 'failed' as const } : i)) }));
    if (permanent) toast((e as Error).message, 'error');
    throw e;
  }
}

// ---------- salas ----------
export type RoomItem =
  | { k: 'msg'; id: string; message: RoomMessage }
  | { k: 'pending'; id: string; text: string; to?: string[]; status: 'pending' | 'failed'; ts: number }
  | { k: 'stream'; id: string; participantId: string; text: string; ts: number }
  | { k: 'sys'; id: string; text: string; ts: number }
  | { k: 'auto'; id: string; title: string; detail: string; ts: number };
export type RoomLive = { items: RoomItem[]; speakerId: string | null; round: number; limit?: string };
const EMPTY_ROOM: RoomLive = { items: [], speakerId: null, round: 0 };
export const roomsLive = createStore<Record<string, RoomLive>>({});
export const getRoomLive = (id: string): RoomLive => roomsLive.get()[id] ?? EMPTY_ROOM;
export function patchRoom(id: string, fn: (l: RoomLive) => RoomLive) { roomsLive.set((all) => ({ ...all, [id]: fn(all[id] ?? EMPTY_ROOM) })); }
export type RoomPayload = { clientMessageId: string; text: string; to?: string[] };
export async function sendRoomMessage(roomId: string, p: RoomPayload) {
  roomPayloads.set(p.clientMessageId, p);
  patchRoom(roomId, (l) => (l.items.some((i) => i.k === 'pending' && i.id === p.clientMessageId)
    ? { ...l, items: l.items.map((i) => (i.k === 'pending' && i.id === p.clientMessageId ? { ...i, status: 'pending' as const } : i)) }
    : { ...l, items: [...l.items, { k: 'pending', id: p.clientMessageId, text: p.text, to: p.to, status: 'pending', ts: Date.now() }] }));
  try { await api.roomSend(roomId, p); } catch (e) {
    patchRoom(roomId, (l) => ({ ...l, items: l.items.map((i) => (i.k === 'pending' && i.id === p.clientMessageId ? { ...i, status: 'failed' as const } : i)) }));
    if (e instanceof ApiError && e.status >= 400 && e.status < 500) toast((e as Error).message, 'error');
    throw e;
  }
}
const roomPayloads = new Map<string, RoomPayload>(); // para reenvio idempotente após reconexão

// ---------- hub WebSocket ----------
const SEQ_KEY = 'nexus.lastSeq';
class Hub {
  qc!: QueryClient;
  ws: WebSocket | null = null;
  lastSeq = Number(sessionStorage.getItem(SEQ_KEY) ?? 0) || 0;
  subs = new Set<string>();
  seen = new Set<number>(); // seqs já aplicados (replay de sessão chega fora de ordem em relação ao global)
  connAfter = 0;
  retry = 0;
  timer: number | undefined;
  stopped = true;
  firstConnect = true;

  start(qc: QueryClient) {
    this.qc = qc;
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
    window.addEventListener('online', this.nudge);
    document.addEventListener('visibilitychange', this.nudge);
  }
  stop() {
    this.stopped = true;
    window.removeEventListener('online', this.nudge);
    document.removeEventListener('visibilitychange', this.nudge);
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }
  reconnect() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    const old = this.ws; this.ws = null; old?.close();
    this.retry = 0;
    this.connect();
  }
  nudge = () => {
    if (this.stopped || document.hidden) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) { clearTimeout(this.timer); this.connect(); }
  };
  helloDone = false;
  rsubs = new Set<string>();
  subscribeRoom(id: string) {
    this.rsubs.add(id);
    if (this.helloDone && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'subscribe', roomId: id, after: this.lastSeq }));
  }
  unsubscribeRoom(id: string) { this.rsubs.delete(id); this.ws?.readyState === WebSocket.OPEN && this.ws.send(JSON.stringify({ type: 'unsubscribe', roomId: id })); }
  subscribe(id: string) {
    this.subs.add(id);
    if (this.helloDone && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'subscribe', sessionId: id, after: this.lastSeq }));
  }
  unsubscribe(id: string) {
    this.subs.delete(id);
    this.ws?.readyState === WebSocket.OPEN && this.ws.send(JSON.stringify({ type: 'unsubscribe', sessionId: id }));
  }
  connect() {
    clearTimeout(this.timer);
    conn.set((c) => ({ ...c, state: 'connecting', attempt: this.retry }));
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.connAfter = this.lastSeq; this.helloDone = false;
    const after = this.lastSeq > 0 ? `?after=${this.lastSeq}` : '';
    let ws: WebSocket;
    try { ws = new WebSocket(`${proto}://${location.host}/v1/events${after}`); } catch { this.scheduleRetry(); return; }
    this.ws = ws;
    // "open" só é confirmado no hello (o upgrade pode ser aceito e fechado por 401); inscrições saem no hello
    ws.onmessage = (m) => {
      let data: unknown;
      try { data = JSON.parse(String(m.data)); } catch { return; }
      this.onFrame(data as Record<string, unknown>);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return; // conexão antiga já substituída
      this.ws = null;
      conn.set((c) => ({ ...c, state: 'closed' }));
      if (!this.stopped) this.scheduleRetry();
    };
    ws.onerror = () => { /* onclose cuida */ };
  }
  scheduleRetry() {
    const delay = Math.min(30000, 500 * 2 ** this.retry) * (0.75 + Math.random() * 0.5);
    this.retry++;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }
  onFrame(f: Record<string, unknown>) {
    switch (f.type) {
      case 'hello': {
        const reconnect = !this.firstConnect;
        this.firstConnect = false;
        this.retry = 0;
        const hostLast = Number(f.lastSeq ?? 0);
        if (hostLast < this.lastSeq) { this.lastSeq = hostLast; this.seen.clear(); this.connAfter = hostLast; } // host reiniciado com banco novo
        if (this.connAfter === 0) { this.lastSeq = hostLast; this.connAfter = hostLast; } // primeira conexão: só eventos dali em diante
        this.helloDone = true;
        for (const id of this.subs) this.ws?.send(JSON.stringify({ type: 'subscribe', sessionId: id, after: this.connAfter }));
        for (const id of this.rsubs) this.ws?.send(JSON.stringify({ type: 'subscribe', roomId: id, after: this.connAfter }));
        conn.set({ state: 'open', everOpen: true, attempt: 0 });
        if (reconnect) { this.qc.invalidateQueries(); this.resendPending(); }
        return;
      }
      case 'gap':
        this.lastSeq = Math.max(this.lastSeq, Number(f.firstSeq ?? 1) - 1);
        this.qc.invalidateQueries();
        live.set((all) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { ...v, items: v.items.filter((i) => i.k === 'user' && i.status !== 'sent') }])));
        return;
      case 'ping':
        this.ws?.send(JSON.stringify({ type: 'pong', t: f.t }));
        return;
      default:
        if (typeof f.seq === 'number' && f.event) this.onEnvelope(f as unknown as WsEnvelope);
    }
  }
  resendPending() {
    for (const [rid, l] of Object.entries(roomsLive.get())) for (const it of l.items) if (it.k === 'pending') { const p = roomPayloads.get(it.id); if (p) void sendRoomMessage(rid, p).catch(() => {}); }
    for (const [sid, l] of Object.entries(live.get())) {
      for (const it of l.items) if (it.k === 'user' && (it.status === 'failed' || it.status === 'pending') && it.payload) void sendMessage(sid, it.payload).catch(() => {});
    }
  }
  onEnvelope(env: WsEnvelope) {
    if (this.seen.has(env.seq)) return; // replay sem duplicar
    this.seen.add(env.seq);
    if (this.seen.size > 8000) { const keep = [...this.seen].sort((a, b) => a - b).slice(-4000); this.seen = new Set(keep); }
    if (env.seq > this.lastSeq) { this.lastSeq = env.seq; sessionStorage.setItem(SEQ_KEY, String(env.seq)); }
    try { this.apply(env.sessionId, env.event, env.roomId); } catch (e) { console.error('evento inválido', e); }
  }

  apply(sid: string | undefined, ev: WsEvent, rid?: string) {
    const qc = this.qc;
    switch (ev.type) {
      case 'session.updated': {
        const s = ev.session;
        qc.setQueriesData<{ pages: { items: SessionSummary[]; nextCursor?: string }[]; pageParams: unknown[] }>({ queryKey: ['sessions'] }, (old) => {
          if (!old?.pages) return old;
          let found = false;
          const pages = old.pages.map((p) => ({ ...p, items: p.items.map((i) => (i.id === s.id ? ((found = true), s) : i)) }));
          if (!found && pages[0]) pages[0] = { ...pages[0], items: [s, ...pages[0].items] };
          return { ...old, pages };
        });
        qc.setQueryData(['session', s.id], (old: unknown) => (old ? { ...(old as object), ...s } : old));
        return;
      }
      case 'approval.requested': {
        const a: PendingApproval = ev.approval;
        qc.setQueryData<PendingApproval[]>(['approvals'], (l) => (l?.some((x) => x.approvalId === a.approvalId) ? l : [...(l ?? []), a]));
        toast(`${a.participantName ?? providerName(a.provider)} aguarda aprovação`, 'warn', { href: a.roomId ?? rid ? `#/rooms/${encodeURIComponent((a.roomId ?? rid)!)}` : `#/chats/${encodeURIComponent(a.sessionId)}`, actionLabel: 'Abrir', ttl: 12000, tag: a.approvalId });
        notifyLocal('Aprovação pendente', 'Abra o Nexus para revisar.');
        if (a.sessionId && !(a.roomId ?? rid)) patchLive(a.sessionId, (l) => ({ ...l, turn: 'waiting_approval' }));
        return;
      }
      case 'approval.resolved':
        toasts.set((l) => l.filter((t) => t.tag !== ev.approvalId));
        qc.setQueryData<PendingApproval[]>(['approvals'], (l) => l?.filter((x) => x.approvalId !== ev.approvalId));
        if (sid) qc.setQueryData(['session', sid], (old: unknown) => old ? { ...(old as { pending?: PendingApproval[] }), pending: ((old as { pending?: PendingApproval[] }).pending ?? []).filter((x) => x.approvalId !== ev.approvalId) } : old);
        return;
      case 'quota.updated': {
        const q: QuotaSnapshot = ev.quota;
        qc.setQueryData<QuotaSnapshot[]>(['quotas'], (l) => [...(l ?? []).filter((x) => x.provider !== q.provider), q]);
        return;
      }
      case 'host.telemetry':
        qc.setQueryData<HostInfo>(['host'], (h) => (h ? { ...h, telemetry: ev.telemetry, gameMode: ev.telemetry.gameMode, uptimeSec: ev.telemetry.uptimeSec } : h));
        qc.setQueryData(['gamemode'], ev.telemetry.gameMode);
        return;
      case 'run.updated':
        qc.setQueryData(['run', ev.run.id], ev.run);
        qc.setQueryData<import('@nexus/contracts').RunSummary[]>(['runs'], (l) => (l ? (l.some((r) => r.id === ev.run.id) ? l.map((r) => (r.id === ev.run.id ? ev.run : r)) : [ev.run, ...l]) : l));
        return;
      case 'task.state':
        qc.setQueryData<import('@nexus/contracts').RunSummary>(['run', ev.task.runId], (r) => r && { ...r, tasks: r.tasks.some((t) => t.id === ev.task.id) ? r.tasks.map((t) => (t.id === ev.task.id ? ev.task : t)) : [...r.tasks, ev.task] });
        qc.setQueryData<import('@nexus/contracts').RunSummary[]>(['runs'], (l) => l?.map((r) => (r.id === ev.task.runId ? { ...r, tasks: r.tasks.some((t) => t.id === ev.task.id) ? r.tasks.map((t) => (t.id === ev.task.id ? ev.task : t)) : [...r.tasks, ev.task] } : r)));
        return;
      case 'error':
        if (!sid) toast(ev.message, 'error');
        else patchLive(sid, (l) => ({ ...l, error: ev.message, errorCode: ev.code }));
        return;
      case 'account.login':
        accountLogin.set((m) => ({ ...m, [ev.accountId]: ev.login }));
        if (ev.login.state === 'completed') qc.invalidateQueries({ queryKey: ['accounts'] });
        return;
    }
    switch (ev.type) {
      case 'room.state': {
        const room: RoomSummary = ev.room;
        qc.setQueryData<RoomSummary[]>(['rooms'], (l) => (l ? (l.some((x) => x.id === room.id) ? l.map((x) => (x.id === room.id ? room : x)) : [room, ...l]) : l));
        qc.setQueryData(['room', room.id], (old: unknown) => (old ? { ...(old as object), ...room } : old));
        patchRoom(room.id, (l) => ({ ...l, speakerId: room.currentSpeakerId ?? null, round: room.usage.rounds, limit: room.state === 'limit_reached' ? l.limit : undefined }));
        return;
      }
      case 'room.turn.started': if (rid) patchRoom(rid, (l) => ({ ...l, speakerId: ev.participantId, round: ev.round })); return;
      case 'room.message.delta': if (rid) patchRoom(rid, (l) => {
        const i = l.items.findIndex((x) => x.k === 'stream' && x.id === ev.messageId);
        return { ...l, items: i < 0 ? [...l.items, { k: 'stream', id: ev.messageId, participantId: ev.participantId, text: ev.text, ts: Date.now() }] : l.items.map((x, n) => (n === i && x.k === 'stream' ? { ...x, text: x.text + ev.text } : x)) };
      }); return;
      case 'room.message.completed': if (rid) { const msg = ev.message; patchRoom(rid, (l) => {
        if (l.items.some((x) => x.k === 'msg' && x.id === msg.id)) return l;
        let items = l.items.filter((x) => !(x.k === 'stream' && msg.speaker.kind === 'participant' && x.participantId === msg.speaker.participantId));
        if (msg.speaker.kind === 'user') { const pi = items.findIndex((x) => x.k === 'pending' && x.text === msg.text); if (pi >= 0) { roomPayloads.delete(items[pi].id); items = items.filter((_, n) => n !== pi); } }
        return { ...l, items: [...items, { k: 'msg', id: msg.id, message: msg }] };
      }); } return;
      case 'room.limit': if (rid) { patchRoom(rid, (l) => ({ ...l, limit: ev.reason, items: [...l.items, { k: 'sys', id: 'lim-' + uuid(), text: 'Limite da sala: ' + ev.reason, ts: Date.now() }] })); } return;
      case 'approval.auto': if (rid) { patchRoom(rid, (l) => ({ ...l, items: [...l.items, { k: 'auto', id: 'auto-' + uuid(), title: ev.title, detail: ev.detail, ts: Date.now() }] })); return; } break;
    }
    if (!sid) return;
    switch (ev.type) {
      case 'user.message':
        patchLive(sid, (l) => {
          const i = l.items.findIndex((x) => x.k === 'user' && (x.id === ev.clientMessageId || x.id === ev.messageId));
          if (i >= 0) return { ...l, items: l.items.map((x, n) => (n === i && x.k === 'user' ? { ...x, status: 'sent' as const, id: x.id } : x)) };
          return { ...l, items: [...l.items, { k: 'user', id: ev.messageId, text: ev.text, status: 'sent', ts: Date.now() }] };
        });
        return;
      case 'message.delta':
        patchLive(sid, (l) => {
          const i = l.items.findIndex((x) => x.k === 'assistant' && x.id === ev.messageId);
          if (i < 0) return { ...l, items: [...l.items, { k: 'assistant', id: ev.messageId, text: ev.text, done: false, ts: Date.now() }] };
          return { ...l, items: l.items.map((x, n) => (n === i && x.k === 'assistant' ? { ...x, text: x.text + ev.text } : x)) };
        });
        return;
      case 'message.completed':
        patchLive(sid, (l) => {
          const i = l.items.findIndex((x) => x.k === 'assistant' && x.id === ev.messageId);
          if (i < 0) return { ...l, items: [...l.items, { k: 'assistant', id: ev.messageId, text: ev.text, done: true, ts: Date.now() }] };
          return { ...l, items: l.items.map((x, n) => (n === i && x.k === 'assistant' ? { ...x, text: ev.text, done: true } : x)) };
        });
        return;
      case 'guest.turn.started':
        patchLive(sid, (l) => (l.items.some((x) => x.k === 'guest' && x.requestId === ev.requestId) ? l : { ...l, items: [...l.items, { k: 'guest', id: ev.requestId, requestId: ev.requestId, guest: ev.guest, text: '', done: false, ts: Date.now() }] }));
        return;
      case 'guest.message.delta':
        patchLive(sid, (l) => {
          const i = l.items.findIndex((x) => x.k === 'guest' && x.requestId === ev.requestId);
          if (i < 0) return { ...l, items: [...l.items, { k: 'guest', id: ev.requestId, requestId: ev.requestId, guest: ev.guest, text: ev.text, done: false, ts: Date.now() }] };
          return { ...l, items: l.items.map((x, n) => (n === i && x.k === 'guest' ? { ...x, text: x.text + ev.text } : x)) };
        });
        return;
      case 'guest.message.completed':
        if (ev.sharedBack) guestShared.set((m) => ({ ...m, [ev.messageId]: true }));
        patchLive(sid, (l) => {
          const i = l.items.findIndex((x) => x.k === 'guest' && x.requestId === ev.requestId);
          const it = { k: 'guest' as const, id: ev.requestId, requestId: ev.requestId, guest: ev.guest, text: ev.text, done: true, sharedBack: ev.sharedBack, ts: Date.now() };
          return { ...l, items: i < 0 ? [...l.items, it] : l.items.map((x, n) => (n === i ? it : x)) };
        });
        return;
      case 'guest.error':
        patchLive(sid, (l) => ({ ...l, items: l.items.map((x) => (x.k === 'guest' && x.requestId === ev.requestId ? { ...x, done: true, error: ev.message } : x)) }));
        return;
      case 'approval.auto':
        patchLive(sid, (l) => ({ ...l, items: [...l.items, { k: 'auto', id: 'auto-' + uuid(), title: ev.title, detail: ev.detail, level: ev.level, ts: Date.now() }] }));
        return;
      case 'tool.started':
        patchLive(sid, (l) => ({ ...l, items: [...l.items, { k: 'tool', id: ev.toolId, name: ev.name, summary: ev.summary, status: 'running', ts: Date.now() }] }));
        return;
      case 'tool.completed':
        patchLive(sid, (l) => ({ ...l, items: l.items.map((x) => (x.k === 'tool' && x.id === ev.toolId ? { ...x, status: ev.status, summary: ev.summary ?? x.summary } : x)) }));
        return;
      case 'diff.updated':
        patchLive(sid, (l) => {
          const d = { k: 'diff' as const, id: 'diff', files: ev.files, unifiedDiff: ev.unifiedDiff, ts: Date.now() };
          const i = l.items.findIndex((x) => x.k === 'diff');
          return { ...l, items: i < 0 ? [...l.items, d] : l.items.map((x, n) => (n === i ? d : x)) };
        });
        return;
      case 'turn.state':
        patchLive(sid, (l) => ({ ...l, turn: ev.state, error: ev.error ?? (ev.state === 'running' ? undefined : l.error) }));
        qc.setQueryData(['session', sid], (old: unknown) => (old ? { ...(old as object), state: ev.state } : old));
        return;
      case 'config.updated':
        patchLive(sid, (l) => ({ ...l, options: ev.options }));
        return;
      case 'commands.updated':
        patchLive(sid, (l) => ({ ...l, commands: ev.commands }));
        return;
      case 'usage':
        patchLive(sid, (l) => ({ ...l, usage: ev.usage }));
        return;
    }
  }
}
export const hub = new Hub();

export function providerName(p: string) {
  return p === 'codex' ? 'Codex' : p === 'claude' ? 'Claude Code' : p === 'antigravity' ? 'Antigravity' : p;
}

export function notifyLocal(title: string, body: string) {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) new Notification(title, { body, tag: 'nexus-approval', silent: false });
  } catch { /* alguns navegadores móveis exigem service worker */ }
}
