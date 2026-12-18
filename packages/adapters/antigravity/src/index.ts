// Adaptador Antigravity (agy CLI) via ACP (`agy acp`, JSON-RPC/NDJSON por stdio).
// Um único subprocesso atende todas as sessões (o cwd vai em cada session/new|resume|load) — verificado empiricamente.
// Segurança: nunca usa --dangerously-skip-permissions; modo padrão 'default' (pergunta); sem aprovação => nega.
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  AdapterOptions, AgentAdapter, AgentEvent, ApprovalRequest, Capabilities, CommandInfo, ConfigOption, Decision, HistoryMessage,
  HistoryPage, ModelInfo, ProviderSession, ProviderStatus, QuotaSnapshot, QuotaWindow, SessionFilter, SessionRef,
  McpServerSpec, StartedSession, StartSession, TurnOptions, UserInput,
} from '@nexus/contracts';
import { AcpClient } from './acp.ts';
import type { Json } from './acp.ts';

const CAPABILITIES: Capabilities = {
  list: true, history: true, resume: true, liveAttach: false, approvals: true, cancel: true, steer: false, models: true,
  quota: true, usage: true, attachments: true, fork: false, commands: true,
};
const LIST_NOTE = 'O CLI/ACP só enxerga conversas criadas por ele; conversas do app/IDE Antigravity não aparecem em session/list.';
const SLASH_BUILTINS = new Set(['goal', 'compact', 'schedule', 'browser', 'plan', 'grill-me', 'teamwork', 'learn', 'boost']);
const CONFIG_ID: Record<string, string> = { model: 'model', effort: 'thought_level', mode: 'mode' };
const HISTORY_PAGE = 500;
const MAX_TOOL_SUMMARY = 300;

type Err = Error & { code?: string };
function err(code: string, message: string): Err { return Object.assign(new Error(message), { code }); }
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// ---------- fila assíncrona ----------
class EventQueue<T> {
  #items: T[] = []; #waiter: (() => void) | null = null; #done = false;
  push(v: T): void { if (this.#done) return; this.#items.push(v); this.#wake(); }
  close(): void { this.#done = true; this.#wake(); }
  #wake(): void { const w = this.#waiter; this.#waiter = null; w?.(); }
  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      if (this.#items.length) { yield this.#items.shift()!; continue; }
      if (this.#done) return;
      await new Promise<void>((r) => { this.#waiter = r; });
    }
  }
}

// ---------- caminhos ----------
function canon(p: string): string {
  let r = path.resolve(p);
  try { r = realpathSync.native(r); } catch { /* inexistente: usa o resolvido */ }
  r = r.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
function isInside(child: string, root: string): boolean {
  return child === root || child.startsWith(root + path.sep) || child.startsWith(root + '/');
}
/** A CLI devolve caminhos como "/C:/Users/..." em tool_call_update; normaliza para o formato do SO. */
function normPath(p: string): string {
  if (process.platform === 'win32' && /^\/[A-Za-z]:[\\/]/.test(p)) return path.normalize(p.slice(1));
  return p;
}

function resolveExe(): string | null {
  const env = process.env.AGY_BIN;
  if (env && existsSync(env)) return env;
  const local = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'agy', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
  if (local && existsSync(local)) return local;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of process.platform === 'win32' ? ['agy.exe'] : ['agy']) {
      const f = path.join(dir, name); if (dir && existsSync(f)) return f;
    }
  }
  return null;
}

function run(exe: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    execFile(exe, args, { timeout: timeoutMs, windowsHide: false, maxBuffer: 4 * 1024 * 1024, shell: false }, (e, stdout, stderr) => {
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: e ? ((e as Json).code ?? 1) : 0 });
    });
  });
}

// ---------- conversões ----------
function normalizeConfig(raw: Json[] | undefined): ConfigOption[] {
  const out: ConfigOption[] = [];
  for (const o of raw ?? []) {
    const cat = o.category ?? o.id;
    const category: ConfigOption['category'] = cat === 'model' ? 'model' : cat === 'thought_level' ? 'effort' : cat === 'mode' ? 'mode' : 'other';
    const flat: Json[] = [];
    for (const x of o.options ?? []) { if (Array.isArray(x.options)) flat.push(...x.options); else flat.push(x); }
    out.push({
      id: category === 'other' ? String(o.id) : category, category, name: String(o.name ?? o.id), currentValue: o.currentValue ?? null,
      options: flat.map((x) => ({ value: String(x.value), name: String(x.name ?? x.value), ...(x.description ? { description: String(x.description) } : {}) })),
    });
  }
  return out;
}

function normalizeCommands(raw: Json[] | undefined): CommandInfo[] {
  return (raw ?? []).map((c) => ({
    name: String(c.name).replace(/^\//, ''), description: String(c.description ?? ''),
    ...(c.input?.hint ? { hint: String(c.input.hint) } : {}),
    source: SLASH_BUILTINS.has(String(c.name).replace(/^\//, '')) ? 'slash' as const : 'skill' as const,
  }));
}

function firstString(o: Json, keys: string[]): string | undefined {
  if (!o || typeof o !== 'object') return undefined;
  for (const k of keys) if (typeof o[k] === 'string' && o[k]) return o[k];
  return undefined;
}

function mcpInfo(tc: Json): { server: string; tool: string } | null {
  const a = tc.rawInput ?? tc.args;
  if (tc.name === 'call_mcp_tool' && a && typeof a.ServerName === 'string') return { server: a.ServerName, tool: String(a.ToolName ?? '?') };
  return null;
}

/** Valida specs MCP stdio (sem shell): nome simples, command absoluto existente ou 'node', args/env só strings. */
function validateMcp(specs: McpServerSpec[] | undefined): Json[] {
  const out: Json[] = [];
  for (const sp of specs ?? []) {
    if (!sp || !/^[A-Za-z0-9_.-]{1,64}$/.test(String(sp.name))) throw err('internal', 'mcpServers: nome inválido');
    let command = String(sp.command ?? '');
    if (command === 'node') command = process.execPath;
    else if (!path.isAbsolute(command) || !existsSync(command)) throw err('internal', `mcpServers[${sp.name}]: command deve ser caminho absoluto existente ou 'node'`);
    if (!Array.isArray(sp.args) || sp.args.some((x) => typeof x !== 'string')) throw err('internal', `mcpServers[${sp.name}]: args inválidos`);
    const env = Object.entries(sp.env ?? {}).map(([name, value]) => { if (typeof value !== 'string') throw err('internal', 'mcpServers: env inválido'); return { name, value }; });
    out.push({ name: sp.name, command, args: sp.args, env });
  }
  return out;
}
/** Parâmetros comuns de session/new|resume|load: cwd + mcpServers + instruções anexadas ao prompt de sistema. */
function sessionParams(cwd: string, mcp: Json[], instructions?: string): Json {
  return { cwd, mcpServers: mcp, ...(instructions ? { _meta: { antigravity: { systemPrompt: { append: instructions } } } } : {}) };
}
const ctxKey = (mcp: Json[], instructions?: string): string => JSON.stringify([mcp, instructions ?? '']);

function toolSummary(tc: Json): string {
  const m = mcpInfo(tc);
  if (m) return clip(`${m.server}/${m.tool} ${(() => { try { return JSON.stringify((tc.rawInput ?? tc.args).Arguments ?? {}); } catch { return ''; } })()}`, MAX_TOOL_SUMMARY);
  const cmd = firstString(tc.rawInput ?? tc.args, ['CommandLine', 'commandLine', 'command', 'Command', 'cmd']);
  if (cmd) return clip(cmd, MAX_TOOL_SUMMARY);
  const loc = tc.locations?.[0]?.path; if (loc) return clip(normPath(String(loc)), MAX_TOOL_SUMMARY);
  return clip(String(tc.title ?? tc.name ?? 'ferramenta'), MAX_TOOL_SUMMARY);
}

function approvalFrom(tc: Json, options: Json[], cwd: string | undefined): ApprovalRequest {
  const kind: ApprovalRequest['kind'] = mcpInfo(tc) ? 'other' : tc.kind === 'execute' ? 'command' : (tc.kind === 'edit' || tc.kind === 'delete' || tc.kind === 'move') ? 'edit' : tc.kind === 'fetch' ? 'network' : 'other';
  let detail = toolSummary(tc);
  if (kind === 'other' && !mcpInfo(tc)) { try { detail = clip(JSON.stringify(tc.rawInput ?? tc.args ?? {}), 500); } catch { /* mantém */ } }
  const title = kind === 'command' ? 'Executar comando' : kind === 'edit' ? 'Editar arquivo' : kind === 'network' ? 'Acesso à rede' : mcpInfo(tc) ? `Ferramenta MCP: ${mcpInfo(tc)!.server}/${mcpInfo(tc)!.tool}` : `Ferramenta: ${String(tc.name ?? tc.title ?? '?')}`;
  return {
    approvalId: randomUUID(), kind, title, detail, ...(cwd ? { cwd } : {}),
    risk: kind === 'command' ? 'high' : kind === 'other' ? 'medium' : kind === 'edit' ? 'medium' : 'medium',
    allowSessionScope: options.some((o) => o.kind === 'allow_always'),
  };
}

function pickOption(options: Json[], d: Decision): Json | null {
  const by = (k: string) => options.find((o) => o.kind === k) ?? null;
  if (d === 'allow') return by('allow_once');
  if (d === 'allow_session') return by('allow_always') ?? by('allow_once');
  return by('reject_once') ?? by('reject_always');
}

const PERM_FAIL = /permission|denied|not allowed|interactive|approval/i;

// ---------- estado por sessão ----------
type SessionState = {
  id: string;
  live: boolean; livePromise: Promise<void> | null;
  config: Json[] | null; commands: CommandInfo[] | null;
  listeners: Set<(u: Json) => void>;
  turnActive: boolean;
  ctx: string; // chave das MCP/instruções aplicadas à sessão
  cwd?: string;
};
type PendingApproval = { sessionId: string; resolve: (d: Decision | 'timeout') => void; timer: NodeJS.Timeout };

export function createAdapter(opts: AdapterOptions = {}): AgentAdapter {
  const log = opts.log ?? (() => {});
  const approvalTimeoutMs = opts.approvalTimeoutMs ?? 10 * 60_000;
  const roots = (opts.allowedRoots ?? []).map(canon);
  const sessions = new Map<string, SessionState>();
  const approvals = new Map<string, PendingApproval>();
  let client: AcpClient | null = null;
  let clientPromise: Promise<AcpClient> | null = null;
  let defaultConfig: Json[] | null = null;
  let defaultCommands: CommandInfo[] | null = null;
  let tierName: string | undefined;
  let defaultsPromise: Promise<void> | null = null;

  function checkCwd(cwd: string): string {
    if (!cwd || typeof cwd !== 'string') throw err('internal', 'cwd obrigatório');
    const c = canon(cwd);
    if (roots.length && !roots.some((r) => isInside(c, r))) throw err('internal', 'cwd fora das raízes permitidas');
    return path.resolve(cwd);
  }

  function st(id: string): SessionState {
    let s = sessions.get(id);
    if (!s) { s = { id, live: false, livePromise: null, config: null, commands: null, listeners: new Set(), turnActive: false, ctx: '' }; sessions.set(id, s); }
    return s;
  }

  function onNotification(method: string, params: Json): void {
    if (method !== 'session/update' || !params?.sessionId) return;
    const s = st(params.sessionId); const u = params.update ?? {};
    if (u.sessionUpdate === 'available_commands_update') { s.commands = normalizeCommands(u.availableCommands); defaultCommands ??= s.commands; }
    else if (u.sessionUpdate === 'config_option_update' && Array.isArray(u.configOptions)) s.config = u.configOptions;
    for (const l of s.listeners) { try { l(u); } catch { /* ignora */ } }
  }

  async function onRequest(method: string, params: Json): Promise<Json> {
    if (method !== 'session/request_permission') throw err('unsupported', 'método não suportado');
    const options: Json[] = params.options ?? [];
    const s = st(params.sessionId);
    const deny = (): Json => {
      const o = pickOption(options, 'deny');
      return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
    };
    if (!s.turnActive) return deny(); // ninguém para responder: nega
    const req = approvalFrom(params.toolCall ?? {}, options, s.cwd);
    const decisionP = new Promise<Decision | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), approvalTimeoutMs);
      approvals.set(req.approvalId, { sessionId: params.sessionId, resolve, timer });
    });
    // anuncia ao consumidor do send() desta sessão
    for (const l of s.listeners) l({ sessionUpdate: '__approval', request: req, toolCallId: params.toolCall?.toolCallId });
    const d = await decisionP;
    const p = approvals.get(req.approvalId); if (p) clearTimeout(p.timer); approvals.delete(req.approvalId);
    const decision: Decision = d === 'timeout' ? 'deny' : d;
    for (const l of s.listeners) l({ sessionUpdate: '__approval_resolved', approvalId: req.approvalId, decision, toolCallId: params.toolCall?.toolCallId, timedOut: d === 'timeout' });
    const o = pickOption(options, decision);
    return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : deny();
  }

  function denyAllApprovals(sessionId?: string): void {
    for (const [, p] of approvals) if (!sessionId || p.sessionId === sessionId) p.resolve('deny');
  }

  async function ensure(): Promise<AcpClient> {
    if (client && !client.closed) return client;
    if (clientPromise) return clientPromise;
    clientPromise = (async () => {
      const exe = resolveExe();
      if (!exe) throw err('unsupported', 'agy não encontrado (defina AGY_BIN ou instale o Antigravity CLI)');
      const c = new AcpClient(exe, ['acp'], roots[0] ? (existsSync(opts.allowedRoots![0]!) ? opts.allowedRoots![0]! : tmpdir()) : tmpdir());
      c.onNotification = onNotification;
      c.onRequest = onRequest;
      c.onExit = (code) => {
        if (client && client !== c) return; // processo antigo (já substituído)
        log('warn', 'agy acp encerrou', { code });
        denyAllApprovals();
        for (const s of sessions.values()) { s.live = false; s.livePromise = null; }
        if (client === c) client = null;
      };
      try {
        await c.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'nexus', version: '0.1.0' } }, 60_000);
      } catch (e) { await c.close().catch(() => {}); throw e; }
      client = c;
      return c;
    })().finally(() => { clientPromise = null; });
    return clientPromise;
  }

  function mapRpcError(e: Json): Err {
    const msg = String(e?.message ?? e);
    const code = /auth|login|credential|sign.?in|unauthenticated/i.test(msg) ? 'auth' : /quota|rate.?limit|exhaust|429|resource/i.test(msg) ? 'rate_limit' : /not found|unknown session|no such/i.test(msg) ? 'not_found' : 'provider';
    return err(code, clip(msg, 300));
  }

  function learnFromSessionResult(s: SessionState, res: Json): void {
    if (Array.isArray(res?.configOptions)) { s.config = res.configOptions; defaultConfig ??= res.configOptions; }
    const tier = res?._meta?.antigravity?.tier?.name; if (typeof tier === 'string') tierName = tier;
  }

  /** Garante que a sessão está carregada neste processo (session/resume, sem reproduzir histórico). */
  async function ensureSession(ref: SessionRef, o: TurnOptions = {}): Promise<SessionState> {
    const cwd = checkCwd(ref.cwd);
    const c = await ensure();
    const s = st(ref.externalId); s.cwd = cwd;
    const mcp = validateMcp(o.mcpServers); const key = ctxKey(mcp, o.instructions);
    const wantsCtx = !!(o.mcpServers?.length || o.instructions);
    if (s.live && (!wantsCtx || s.ctx === key)) return s;
    if (s.live) { await s.livePromise?.catch(() => {}); s.live = false; s.livePromise = null; } // contexto mudou: reaplica via resume
    s.livePromise ??= (async () => {
      let res: Json;
      const params = { sessionId: ref.externalId, ...sessionParams(cwd, mcp, o.instructions) };
      try { res = await c.request('session/resume', params, 90_000); }
      catch (e) {
        if (/not found|unknown/i.test(String((e as Error).message)) && !/method/i.test(String((e as Error).message))) throw err('not_found', 'sessão não encontrada');
        res = await c.request('session/load', params, 90_000); // fallback
      }
      learnFromSessionResult(s, res); s.live = true; s.ctx = key;
    })().catch((e) => { s.livePromise = null; throw e.code ? e : mapRpcError(e); });
    await s.livePromise;
    return s;
  }

  async function setOption(c: AcpClient, s: SessionState, which: 'model' | 'effort' | 'mode', value: string): Promise<void> {
    const current = normalizeConfig(s.config ?? []).find((o) => o.category === which)?.currentValue;
    if (current === value) return;
    try {
      const res = await c.request('session/set_config_option', { sessionId: s.id, configId: CONFIG_ID[which], value }, 30_000);
      if (Array.isArray(res?.configOptions)) s.config = res.configOptions;
    } catch (e) {
      if (which === 'mode') { // fallback ao método dedicado
        try { await c.request('session/set_mode', { sessionId: s.id, modeId: value }, 30_000); return; } catch { /* cai no erro abaixo */ }
      }
      throw err('unsupported', `opção ${which}=${value} recusada: ${clip(String((e as Error).message), 150)}`);
    }
  }
  async function applyOpts(c: AcpClient, s: SessionState, o: TurnOptions): Promise<void> {
    if (o.model) await setOption(c, s, 'model', o.model);
    if (o.effort) await setOption(c, s, 'effort', o.effort);
    if (o.mode) await setOption(c, s, 'mode', o.mode);
  }

  /** Sessão descartável para descobrir opções/comandos padrão (não aparece em session/list pois fica vazia). */
  function probeDefaults(): Promise<void> {
    defaultsPromise ??= (async () => {
      const c = await ensure();
      const cwd = roots[0] ? opts.allowedRoots![0]! : tmpdir();
      const res = await c.request('session/new', { cwd: path.resolve(cwd), mcpServers: [] }, 90_000);
      const s = st(res.sessionId); learnFromSessionResult(s, res);
      await waitCommands(s, 3000);
      defaultCommands = s.commands ?? defaultCommands;
      try { await c.request('session/close', { sessionId: res.sessionId }, 10_000); } catch { /* ignora */ }
      sessions.delete(res.sessionId);
    })().finally(() => { defaultsPromise = null; });
    return defaultsPromise;
  }
  async function waitCommands(s: SessionState, ms: number): Promise<void> {
    const t0 = Date.now();
    while (!s.commands && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 50));
  }

  async function runUsage(): Promise<Json | null> {
    const exe = resolveExe(); if (!exe) return null;
    const r = await run(exe, ['usage', '--json'], 30_000);
    try { const j = JSON.parse(r.stdout); return j?.status === 'SUCCESS' ? j : { error: String(j?.response ?? j?.status ?? 'falha') }; } catch { return r.code === 0 ? null : { error: clip(r.stderr || 'falha', 200) }; }
  }

  // ---------- interface ----------
  const adapter: AgentAdapter = {
    id: 'antigravity',

    async detect(): Promise<ProviderStatus> {
      const exe = resolveExe();
      if (!exe) return { provider: 'antigravity', installed: false, loggedIn: false, capabilities: CAPABILITIES, note: 'agy não encontrado' };
      const v = await run(exe, ['--version'], 15_000);
      const version = v.stdout.trim().split(/\s+/).pop() || undefined;
      const u = await runUsage();
      const loggedIn: boolean | 'unknown' = u === null ? 'unknown' : u.error ? (/login|sign|auth|credential/i.test(u.error) ? false : 'unknown') : true;
      return { provider: 'antigravity', installed: true, ...(version ? { version } : {}), loggedIn, capabilities: CAPABILITIES, note: loggedIn === false ? 'execute `agy login` (ou `agy acp --login`)' : LIST_NOTE };
    },

    async listSessions(filter: SessionFilter = {}): Promise<ProviderSession[]> {
      const c = await ensure();
      const params: Json = {}; if (filter.cwd) params.cwd = checkCwd(filter.cwd);
      const all: Json[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        let res: Json;
        try { res = await c.request('session/list', cursor ? { ...params, cursor } : params, 30_000); } catch (e) { throw mapRpcError(e); }
        all.push(...(res.sessions ?? []));
        cursor = res.nextCursor; if (!cursor) break;
      }
      let out: ProviderSession[] = all.filter((x) => x.cwd && x.sessionId).map((x) => ({
        provider: 'antigravity' as const, externalId: String(x.sessionId), cwd: String(x.cwd), title: String(x.title || '(sem título)'),
        updatedAt: Date.parse(x.updatedAt) || 0, origin: 'local' as const,
      }));
      if (roots.length) out = out.filter((x) => { const k = canon(x.cwd); return roots.some((r) => isInside(k, r)); });
      if (filter.search) { const q = filter.search.toLowerCase(); out = out.filter((x) => x.title.toLowerCase().includes(q)); }
      out.sort((a, b) => b.updatedAt - a.updatedAt);
      return filter.limit ? out.slice(0, filter.limit) : out;
    },

    async getHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage> {
      const cwd = checkCwd(ref.cwd);
      const c = await ensure();
      const s = st(ref.externalId); s.cwd = cwd;
      const msgs: HistoryMessage[] = [];
      const tools = new Map<string, HistoryMessage>();
      let cur: HistoryMessage | null = null; let n = 0;
      const push = (role: HistoryMessage['role'], text: string, key: string): void => {
        if (cur && cur.role === role && (cur as Json).__key === key) { cur.text += text; return; }
        cur = { id: `h${++n}`, role, text }; (cur as Json).__key = key; msgs.push(cur);
      };
      const listener = (u: Json): void => {
        switch (u.sessionUpdate) {
          case 'user_message_chunk': if (u.content?.type === 'text') push('user', String(u.content.text ?? ''), 'u'); break;
          case 'agent_message_chunk': if (u.content?.type === 'text') push('assistant', String(u.content.text ?? ''), String(u.messageId ?? 'a')); break;
          case 'tool_call': case 'tool_call_update': {
            cur = null;
            const id = String(u.toolCallId ?? ''); let m = tools.get(id);
            if (!m) { m = { id: `t${++n}`, role: 'tool', text: '' }; tools.set(id, m); msgs.push(m); }
            const status = u.status === 'completed' ? 'ok' : u.status === 'failed' ? 'error' : 'running';
            m.text = toolSummary(u); m.tool = { name: String(u.name ?? u.title ?? 'tool'), status, summary: m.text };
            break;
          }
          default: break; // agent_thought_chunk (raciocínio privado) e demais são ignorados
        }
      };
      s.listeners.add(listener);
      try {
        const res = await c.request('session/load', { sessionId: ref.externalId, ...sessionParams(cwd, []) }, 120_000);
        learnFromSessionResult(s, res); s.live = true; s.ctx = ctxKey([]);
      } catch (e) { throw mapRpcError(e); } finally { s.listeners.delete(listener); }
      for (const m of msgs) delete (m as Json).__key;
      const start = cursor ? Math.max(0, parseInt(cursor, 10) || 0) : 0;
      const page = msgs.slice(start, start + HISTORY_PAGE);
      return { messages: page, ...(start + HISTORY_PAGE < msgs.length ? { nextCursor: String(start + HISTORY_PAGE) } : {}) };
    },

    async start(input: StartSession): Promise<StartedSession> {
      const cwd = checkCwd(input.cwd);
      const c = await ensure();
      let res: Json;
      const mcp = validateMcp(input.mcpServers);
      try { res = await c.request('session/new', sessionParams(cwd, mcp, input.instructions), 90_000); } catch (e) { throw mapRpcError(e); }
      const s = st(res.sessionId); s.cwd = cwd; s.live = true; s.ctx = ctxKey(mcp, input.instructions); learnFromSessionResult(s, res);
      await applyOpts(c, s, { model: input.model, effort: input.effort, mode: input.mode });
      await waitCommands(s, 3000);
      return { ref: { provider: 'antigravity', externalId: res.sessionId, cwd }, options: normalizeConfig(s.config ?? []), commands: s.commands ?? [] };
    },

    async getConfigOptions(ref?: SessionRef): Promise<ConfigOption[]> {
      if (ref) { const s = await ensureSession(ref); return normalizeConfig(s.config ?? []); }
      if (!defaultConfig) await probeDefaults();
      return normalizeConfig(defaultConfig ?? []);
    },

    async listCommands(ref?: SessionRef): Promise<CommandInfo[]> {
      if (ref) { const s = await ensureSession(ref); await waitCommands(s, 3000); return s.commands ?? []; }
      if (!defaultCommands) await probeDefaults();
      return defaultCommands ?? [];
    },

    send(ref: SessionRef, input: UserInput, o: TurnOptions, signal: AbortSignal): AsyncIterable<AgentEvent> {
      const q = new EventQueue<AgentEvent>();
      let s: SessionState | null = null;
      let cancelled = false;
      const doCancel = (): void => {
        cancelled = true;
        if (s && client && !client.closed) { denyAllApprovals(s.id); client.notify('session/cancel', { sessionId: s.id }); }
      };
      const onAbort = (): void => doCancel();
      signal.addEventListener('abort', onAbort, { once: true });

      void (async () => {
        let listener: ((u: Json) => void) | null = null;
        let text = ''; let msgId: string | null = null;
        const started = new Set<string>(); const completed = new Set<string>(); const approvedTools = new Map<string, Decision>();
        const flush = (): void => { if (msgId !== null && text) q.push({ type: 'message.completed', messageId: msgId, text }); msgId = null; text = ''; };
        try {
          if (signal.aborted) { q.push({ type: 'turn.completed', status: 'interrupted' }); return; }
          s = await ensureSession(ref, o);
          if (s.turnActive) throw err('provider', 'já existe um turno em andamento nesta sessão');
          s.turnActive = true;
          const c = await ensure();
          await applyOpts(c, s, o);
          q.push({ type: 'turn.started' });
          let seq = 0;
          const finishTool = (u: Json, status: 'ok' | 'error'): void => {
            const id = String(u.toolCallId);
            if (completed.has(id)) return; completed.add(id);
            let summary: string | undefined;
            if (status === 'error') {
              const raw = typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput ?? '');
              const dec = approvedTools.get(id);
              if (dec === 'deny') summary = 'negado pelo usuário';
              else if (PERM_FAIL.test(raw)) summary = 'execução parcial: ação negada pela CLI (exige aprovação interativa)';
              else summary = clip(raw, MAX_TOOL_SUMMARY) || undefined;
            }
            q.push({ type: 'tool.completed', toolId: id, status, ...(summary ? { summary } : {}) });
            const diffs = (u.content ?? []).filter((x: Json) => x?.type === 'diff' && x.path);
            if (status === 'ok' && diffs.length) {
              q.push({ type: 'diff.updated', files: diffs.map((x: Json) => ({ path: normPath(String(x.path)), ...(x.oldText == null && typeof x.newText === 'string' ? { added: x.newText.split('\n').length } : {}) })) });
            }
          };
          listener = (u: Json): void => {
            switch (u.sessionUpdate) {
              case 'agent_message_chunk': {
                if (u.content?.type !== 'text' || !u.content.text) break;
                const id = String(u.messageId ?? `m${++seq}`);
                if (msgId !== id) { flush(); msgId = id; }
                text += u.content.text;
                q.push({ type: 'message.delta', messageId: id, text: u.content.text });
                break;
              }
              case 'tool_call': case 'tool_call_update': {
                const id = String(u.toolCallId ?? ''); if (!id) break;
                if (!started.has(id)) { flush(); started.add(id); const mi = mcpInfo(u); q.push({ type: 'tool.started', toolId: id, name: mi ? `mcp__${mi.server}__${mi.tool}` : String(u.name ?? u.title ?? 'tool'), summary: toolSummary(u) }); }
                if (u.status === 'completed') finishTool(u, 'ok'); else if (u.status === 'failed') finishTool(u, 'error');
                break;
              }
              case 'plan': {
                const entries: Json[] = u.entries ?? [];
                const id = `plan-${++seq}`;
                q.push({ type: 'tool.started', toolId: id, name: 'plan' });
                q.push({ type: 'tool.completed', toolId: id, status: 'ok', summary: clip(entries.map((e) => `[${e.status ?? ''}] ${e.content ?? ''}`).join('\n'), 800) });
                break;
              }
              case 'usage_update': {
                const t = u._meta?.antigravity?.turnUsage;
                if (t) q.push({ type: 'usage', usage: { inputTokens: t.inputTokens, outputTokens: t.outputTokens, totalTokens: t.totalTokens } });
                break;
              }
              case 'session_info_update': if (u.title) q.push({ type: 'session.title', title: String(u.title) }); break;
              case 'available_commands_update': q.push({ type: 'commands.updated', commands: normalizeCommands(u.availableCommands) }); break;
              case 'config_option_update': q.push({ type: 'config.updated', options: normalizeConfig(u.configOptions) }); break;
              case '__approval': { flush(); q.push({ type: 'approval.requested', request: u.request }); break; }
              case '__approval_resolved': { approvedTools.set(String(u.toolCallId), u.decision); q.push({ type: 'approval.resolved', approvalId: u.approvalId, decision: u.decision }); break; }
              default: break; // agent_thought_chunk, user_message_chunk, current_mode_update...: ignorados
            }
          };
          s.listeners.add(listener);

          const prompt: Json[] = [{ type: 'text', text: input.text }];
          for (const im of input.images ?? []) prompt.push({ type: 'image', mimeType: im.mime, data: im.dataBase64 });
          let res: Json;
          try { res = await c.request('session/prompt', { sessionId: s.id, prompt }, null); } catch (e) { throw mapRpcError(e); }
          flush();
          const sr = String(res?.stopReason ?? 'end_turn');
          if (res?.usage) q.push({ type: 'usage', usage: { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, totalTokens: res.usage.totalTokens } });
          if (sr === 'end_turn') q.push({ type: 'turn.completed', status: 'completed' });
          else if (sr === 'cancelled' || cancelled) q.push({ type: 'turn.completed', status: 'interrupted' });
          else q.push({ type: 'turn.completed', status: 'failed', error: `stopReason=${sr}` });
        } catch (e) {
          flush();
          const ee = e as Err;
          if (cancelled || signal.aborted) q.push({ type: 'turn.completed', status: 'interrupted' });
          else {
            const code = (['auth', 'rate_limit', 'not_found', 'unsupported', 'provider', 'internal'] as const).find((x) => x === ee.code) ?? 'internal';
            q.push({ type: 'error', code, message: clip(String(ee.message), 300) });
            q.push({ type: 'turn.completed', status: 'failed', error: clip(String(ee.message), 300) });
          }
        } finally {
          if (s) { if (listener) s.listeners.delete(listener); s.turnActive = false; }
          signal.removeEventListener('abort', onAbort);
          q.close();
        }
      })();

      async function* gen(): AsyncGenerator<AgentEvent> {
        try { for await (const ev of q) yield ev; }
        finally { if (s?.turnActive) doCancel(); } // consumidor desistiu: cancela o turno
      }
      return gen();
    },

    async cancel(ref: SessionRef): Promise<void> {
      const s = sessions.get(ref.externalId);
      if (!s || !client || client.closed) return;
      denyAllApprovals(s.id);
      client.notify('session/cancel', { sessionId: s.id });
    },

    async respondApproval(_ref: SessionRef, approvalId: string, decision: Decision): Promise<void> {
      const p = approvals.get(approvalId);
      if (!p) throw err('not_found', 'aprovação inexistente ou já resolvida');
      p.resolve(decision);
    },

    async listModels(): Promise<ModelInfo[]> {
      if (!defaultConfig) await probeDefaults();
      const cfg = normalizeConfig(defaultConfig ?? []);
      const efforts = cfg.find((o) => o.category === 'effort')?.options.map((x) => x.value);
      return (cfg.find((o) => o.category === 'model')?.options ?? []).map((m) => ({ id: m.value, name: m.name, ...(efforts ? { efforts } : {}) }));
    },

    async quota(): Promise<QuotaSnapshot> {
      const now = Date.now();
      const u = await runUsage();
      const groups: Json[] = u?.command?.data?.groups ?? [];
      if (!u || u.error || !groups.length) return { provider: 'antigravity', source: 'unknown', measuredAt: now, windows: [], note: u?.error ? clip(String(u.error), 200) : 'agy usage indisponível' };
      const windows: QuotaWindow[] = [];
      for (const g of groups) for (const b of g.buckets ?? []) {
        const rem = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : null;
        const w: QuotaWindow = { label: `${g.name} · ${b.window === '5h' ? '5 h' : b.window === 'weekly' ? 'semanal' : String(b.window ?? b.name)}`, usedPercent: rem === null ? null : Math.round((1 - rem) * 1000) / 10 };
        if (b.window === '5h') w.windowMinutes = 300; else if (b.window === 'weekly') w.windowMinutes = 10080;
        const t = b.reset_time ? Date.parse(b.reset_time) : NaN; if (!Number.isNaN(t)) w.resetsAt = t;
        windows.push(w);
      }
      return { provider: 'antigravity', source: 'provider', measuredAt: now, ...(tierName ? { plan: tierName } : {}), windows };
    },

    async shutdown(): Promise<void> {
      denyAllApprovals();
      const c = client; client = null;
      if (c) await c.close();
      for (const s of sessions.values()) { s.live = false; s.livePromise = null; s.turnActive = false; }
    },
  };
  return adapter;
}
