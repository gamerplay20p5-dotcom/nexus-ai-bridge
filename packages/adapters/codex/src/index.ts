// Adaptador do Codex (`codex app-server`, JSON-RPC por stdio). Implementa AgentAdapter de @nexus/contracts.
// Apenas sintaxe erasable (Node 24 executa .ts direto). Nunca loga conteúdo de conversa nem credenciais.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { HIDDEN_MODELS } from '@nexus/contracts';
import type {
  AdapterOptions, AgentAdapter, AgentEvent, Capabilities, CommandInfo, ConfigOption, Decision, HistoryMessage,
  AccountLoginState, HistoryPage, ModelInfo, ProviderSession, ProviderStatus, QuotaSnapshot, QuotaWindow, SessionFilter, SessionRef,
  StartedSession, StartSession, TurnOptions, UserInput,
} from '@nexus/contracts';
import { RpcClient } from './rpc.ts';

export type CodexAdapterOptions = AdapterOptions & {
  /** Habilita o modo 'full-access'. NUNCA é o padrão; sem isto o modo é recusado. */
  allowFullAccess?: boolean;
  /** Caminho explícito do codex.js (ou NEXUS_CODEX_JS). */
  codexJsPath?: string;
  /** Caminho de um config.toml a COPIAR (sem chaves/tabelas de credencial) para um CODEX_HOME novo, se ainda não houver config. */
  seedConfigFrom?: string;
};
export type CodexAdapter = AgentAdapter & {
  /** Extensão fora do contrato: injeta mensagem no turno em andamento (turn/steer). */
  steer(ref: SessionRef, input: UserInput): Promise<void>;
};

const CAPS: Capabilities = {
  list: true, history: true, resume: true, liveAttach: false, approvals: true, cancel: true, steer: true,
  models: true, quota: true, usage: true, attachments: true, fork: false, commands: true,
};

const MODES = [
  { value: 'read-only', name: 'Somente leitura', description: 'Sandbox somente leitura; comandos fora dela pedem aprovação.' },
  { value: 'workspace', name: 'Workspace (pede aprovação)', description: 'Escreve na pasta do projeto; cada comando/edição pede aprovação no celular.' },
  { value: 'full-access', name: 'Acesso total', description: 'Sem sandbox. Só disponível se habilitado explicitamente no host.' },
];
const DEFAULT_MODE = 'workspace';

function err(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

// ---------- utilidades ----------
class Channel<T> implements AsyncIterable<T> {
  #q: T[] = [];
  #waiter: (() => void) | null = null;
  #closed = false;
  push(v: T) { if (this.#closed) return; this.#q.push(v); this.#waiter?.(); }
  close() { this.#closed = true; this.#waiter?.(); }
  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      if (this.#q.length) { yield this.#q.shift() as T; continue; }
      if (this.#closed) return;
      await new Promise<void>((r) => { this.#waiter = r; });
      this.#waiter = null;
    }
  }
}

function norm(p: string): string {
  const r = resolve(p);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function isInside(root: string, target: string): boolean {
  const rel = relative(norm(root), norm(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(sep + sep));
}

function countDiff(kind: string, diff: string): { added: number; removed: number } {
  const lines = diff ? diff.split('\n') : [];
  if (kind === 'add') return { added: lines.filter((l, i) => !(i === lines.length - 1 && l === '')).length, removed: 0 };
  if (kind === 'delete') return { added: 0, removed: lines.filter((l, i) => !(i === lines.length - 1 && l === '')).length };
  let added = 0, removed = 0;
  for (const l of lines) {
    if (l.startsWith('+') && !l.startsWith('+++')) added++;
    else if (l.startsWith('-') && !l.startsWith('---')) removed++;
  }
  return { added, removed };
}

function textOfInput(content: any[]): string {
  return (content ?? []).map((c) => (c.type === 'text' ? c.text : c.type === 'image' || c.type === 'localImage' ? '[imagem]' : c.type === 'skill' ? `$${c.name}` : '')).filter(Boolean).join('\n');
}

const RATE_LIMIT_CODES = new Set(['rateLimitExceeded', 'usageLimitExceeded', 'apiKeySpendLimitExceeded', 'projectSpendLimitExceeded', 'organizationSpendLimitExceeded', 'sessionBudgetExceeded']);
function mapErrorCode(info: unknown): 'auth' | 'rate_limit' | 'provider' {
  const k = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : '';
  if (RATE_LIMIT_CODES.has(k)) return 'rate_limit';
  if (k === 'unauthorized') return 'auth';
  return 'provider';
}

function windowLabel(mins: number | null | undefined): string {
  if (!mins) return 'janela';
  if (mins === 300) return '5h';
  if (mins === 10080) return '7d';
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}min`;
}

// ---------- descoberta do codex ----------
function findCodexJs(explicit?: string): string | null {
  const cands: string[] = [];
  if (explicit) cands.push(explicit);
  if (process.env.NEXUS_CODEX_JS) cands.push(process.env.NEXUS_CODEX_JS);
  const rel = join('@openai', 'codex', 'bin', 'codex.js');
  if (process.env.APPDATA) cands.push(join(process.env.APPDATA, 'npm', 'node_modules', rel));
  if (process.env.npm_config_prefix) cands.push(join(process.env.npm_config_prefix, 'node_modules', rel), join(process.env.npm_config_prefix, 'lib', 'node_modules', rel));
  for (const c of cands) if (existsSync(c)) return c;
  // `npm root -g` sem shell: executa o npm-cli.js do próprio Node.
  try {
    const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (existsSync(npmCli)) {
      const root = execFileSync(process.execPath, [npmCli, 'root', '-g'], { encoding: 'utf8', windowsHide: true, timeout: 20_000 }).trim();
      const p = join(root, rel);
      if (existsSync(p)) return p;
    }
  } catch { /* ignore */ }
  return null;
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** Extrai URL de verificação e código do device-auth (parse tolerante: ignora ANSI e texto ao redor). */
export function parseDeviceAuth(raw: string): { url?: string; code?: string; expiresMin?: number } {
  const t = raw.replace(ANSI, '');
  const url = /https?:\/\/[^\s"'<>)]+/.exec(t)?.[0];
  const code = /\b[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8})+\b/.exec(t.slice(url ? t.indexOf(url) + url.length : 0))?.[0];
  const m = /expires in (\d+) minutes?/i.exec(t);
  return { url, code, expiresMin: m ? Number(m[1]) : undefined };
}

const SENSITIVE_KEY = /(token|secret|password|passwd|credential|api[_-]?key|auth|bearer|cookie)/i;
/** Copia config.toml sem linhas sensíveis e sem tabelas `.env`/`.headers`/`http_headers`. */
export function sanitizeConfigToml(src: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of src.split(/\r?\n/)) {
    const h = /^\s*\[+([^\]]+)\]+\s*$/.exec(line);
    if (h) skipping = /(^|\.)(env|headers|http_headers|env_http_headers)$/i.test(h[1].trim()) || SENSITIVE_KEY.test(h[1]);
    if (skipping) continue;
    if (!h && /^\s*[\w.-]+\s*=/.test(line) && SENSITIVE_KEY.test(line.split('=')[0])) continue;
    if (!h && /^\s*(env|http_headers|env_http_headers)\s*=/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, shell: false }).on('error', () => {});
    else process.kill(pid);
  } catch { /* ignore */ }
}

// ---------- adaptador ----------
type SessionState = { cwd: string; mode?: string; model?: string; effort?: string; injHash?: string; mcp?: McpSpec[]; instr?: string };
type PendingApproval = { resolve: (d: Decision) => void };
type TurnCtx = {
  threadId: string; turnId?: string; push: (e: AgentEvent) => void; finish: () => void;
  started: boolean; errorSent: boolean; done: boolean; cancelRequested: boolean; compaction: boolean;
  approvals: Map<string, PendingApproval>; interrupt: () => void; filePaths: Map<string, string>;
};

type McpSpec = { name: string; command: string; args: string[]; env?: Record<string, string> };

/** Valida specs MCP injetadas pelo host: command absoluto existente (ou 'node'), sem shell, env só o informado. */
function validateMcp(specs: McpSpec[] | undefined): Record<string, { command: string; args: string[]; env?: Record<string, string> }> | undefined {
  if (!specs?.length) return undefined;
  const out: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {};
  for (const s of specs) {
    if (!s || typeof s.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(s.name)) throw err('provider', 'mcpServers: nome inválido');
    if (typeof s.command !== 'string') throw err('provider', `mcpServers.${s.name}: command inválido`);
    let command = s.command;
    if (command === 'node') command = process.execPath;
    else if (!isAbsolute(command) || !existsSync(command)) throw err('provider', `mcpServers.${s.name}: command precisa ser caminho absoluto existente ou 'node'`);
    if (!Array.isArray(s.args) || s.args.some((a) => typeof a !== 'string')) throw err('provider', `mcpServers.${s.name}: args inválidos`);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(s.env ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string') throw err('provider', `mcpServers.${s.name}: env inválido`);
      env[k] = v;
    }
    out[s.name] = { command, args: s.args, ...(Object.keys(env).length ? { env } : {}) };
  }
  return out;
}

function injection(t: { mcpServers?: McpSpec[]; instructions?: string }) {
  const mcp = validateMcp(t.mcpServers);
  const params: Record<string, unknown> = {};
  if (mcp) params.config = { mcp_servers: mcp };
  if (t.instructions?.trim()) params.developerInstructions = t.instructions;
  const hash = Object.keys(params).length ? JSON.stringify(params) : '';
  return { params, hash };
}

export function createAdapter(opts: CodexAdapterOptions = {}): CodexAdapter {
  const log = opts.log ?? (() => {});
  const approvalTimeoutMs = opts.approvalTimeoutMs ?? 10 * 60_000;
  const profileId = opts.profileId;
  const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, ...(opts.env ?? {}) });
  const sessions = new Map<string, SessionState>();
  const loaded = new Set<string>();      // threads já carregadas no app-server atual
  const active = new Map<string, TurnCtx>();
  let client: RpcClient | null = null;
  let starting: Promise<RpcClient> | null = null;
  let userAgent = '';
  let shuttingDown = false;
  let modelCache: { at: number; raw: any[] } | null = null;

  // ----- raízes permitidas -----
  async function checkCwd(cwd: string): Promise<string> {
    if (!cwd) throw err('not_found', 'cwd ausente');
    let real: string;
    try { real = await realpath(resolve(cwd)); } catch { throw err('not_found', 'cwd inexistente'); }
    const roots = opts.allowedRoots ?? [];
    if (!roots.length) throw err('provider', 'nenhuma raiz permitida (allowedRoots) configurada: cwd recusado');
    for (const r of roots) {
      let rr: string;
      try { rr = await realpath(resolve(r)); } catch { continue; }
      if (isInside(rr, real)) return real;
    }
    throw err('provider', 'cwd fora das raízes permitidas');
  }

  // ----- perfil / CODEX_HOME isolado -----
  let homePrepared = false;
  function prepareHome() {
    if (homePrepared) return;
    homePrepared = true;
    const home = opts.env?.CODEX_HOME;
    if (!home) return;
    try {
      mkdirSync(home, { recursive: true });
      const cfg = join(home, 'config.toml');
      if (opts.seedConfigFrom && !existsSync(cfg) && existsSync(opts.seedConfigFrom)) {
        writeFileSync(cfg, sanitizeConfigToml(readFileSync(opts.seedConfigFrom, 'utf8')), 'utf8');
      }
    } catch (e) { log('warn', 'não foi possível preparar CODEX_HOME', { msg: (e as Error).message }); }
  }

  /** Executa `codex <args>` do perfil (sem shell) e devolve código + saída (sem logar). */
  function codexCli(args: string[], timeoutMs = 30_000): Promise<{ code: number | null; out: string }> {
    prepareHome();
    const js = findCodexJs(opts.codexJsPath);
    const [cmd, full] = js ? [process.execPath, [js, ...args]] : ['codex', args];
    return new Promise((res) => {
      const p = spawn(cmd, full, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: false, env: childEnv() });
      let out = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
      const t = setTimeout(() => killTree(p.pid), timeoutMs);
      p.on('error', () => { clearTimeout(t); res({ code: null, out }); });
      p.on('exit', (code) => { clearTimeout(t); res({ code, out }); });
    });
  }

  async function restartServer() {
    const c = client; client = null; loaded.clear(); modelCache = null;
    if (c && !c.closed) await Promise.race([c.close(), new Promise<void>((r) => setTimeout(r, 4000))]);
  }

  // ----- processo compartilhado -----
  function ensure(): Promise<RpcClient> {
    if (client && !client.closed) return Promise.resolve(client);
    if (starting) return starting;
    starting = (async () => {
      prepareHome();
      const js = findCodexJs(opts.codexJsPath);
      let cmd: string, args: string[];
      if (js) { cmd = process.execPath; args = [js, 'app-server']; }
      else if (process.platform !== 'win32') { cmd = 'codex'; args = ['app-server']; }
      else throw err('not_found', 'codex.js não encontrado (instale @openai/codex ou defina NEXUS_CODEX_JS)');
      const c = new RpcClient(cmd, args, {
        onNotification: (m, p) => onNotification(m, p),
        onServerRequest: (m, p, id) => onServerRequest(m, p, id),
        onExit: (code) => {
          log(shuttingDown ? 'info' : 'warn', 'codex app-server encerrou', { code });
          if (client === c) { client = null; loaded.clear(); }
          for (const ctx of [...active.values()]) {
            if (ctx.done) continue;
            ctx.push({ type: 'error', code: 'provider', message: 'o processo do Codex encerrou inesperadamente' });
            ctx.push({ type: 'turn.completed', status: 'failed', error: 'codex app-server encerrou' });
            ctx.done = true; ctx.finish();
          }
        },
      }, childEnv());
      try {
        const init = await c.request('initialize', { clientInfo: { name: 'nexus', title: 'Nexus', version: '0.0.1' }, capabilities: null }, 20_000);
        userAgent = String(init?.userAgent ?? '');
        c.notify('initialized');
      } catch (e) {
        killTree(c.proc.pid);
        throw e;
      }
      client = c;
      return c;
    })().finally(() => { starting = null; });
    return starting;
  }

  // ----- notificações do servidor -----
  function ctxFor(threadId?: string): TurnCtx | undefined {
    return threadId ? active.get(threadId) : undefined;
  }

  function onNotification(method: string, p: any) {
    if (method === 'thread/name/updated') {
      const c = ctxFor(p?.threadId);
      if (c && p.threadName) c.push({ type: 'session.title', title: String(p.threadName) });
      return;
    }
    const ctx = ctxFor(p?.threadId);
    if (!ctx || ctx.done) return;
    switch (method) {
      case 'turn/started':
        if (!ctx.turnId) ctx.turnId = p.turn?.id;
        if (!ctx.started) { ctx.started = true; ctx.push({ type: 'turn.started', turnId: ctx.turnId }); }
        break;
      case 'item/agentMessage/delta':
        if (p.delta) ctx.push({ type: 'message.delta', messageId: p.itemId, text: p.delta });
        break;
      case 'item/started': {
        const it = p.item;
        if (it?.type === 'commandExecution') ctx.push({ type: 'tool.started', toolId: it.id, name: 'shell', summary: String(it.command ?? '').slice(0, 500) });
        else if (it?.type === 'fileChange') {
          const paths = (it.changes ?? []).map((c: any) => c.path).join(', ').slice(0, 500);
          ctx.filePaths.set(it.id, paths);
          ctx.push({ type: 'tool.started', toolId: it.id, name: 'apply_patch', summary: paths });
        }
        else if (it?.type === 'mcpToolCall') ctx.push({ type: 'tool.started', toolId: it.id, name: `${it.server}.${it.tool}` });
        else if (it?.type === 'webSearch') ctx.push({ type: 'tool.started', toolId: it.id, name: 'web_search' });
        break;
      }
      case 'item/completed': {
        const it = p.item;
        if (!it) break;
        if (it.type === 'agentMessage') ctx.push({ type: 'message.completed', messageId: it.id, text: String(it.text ?? '') });
        else if (it.type === 'commandExecution') {
          const ok = it.status === 'completed' && (it.exitCode === 0 || it.exitCode == null);
          const out = typeof it.aggregatedOutput === 'string' ? it.aggregatedOutput.slice(-300) : '';
          ctx.push({ type: 'tool.completed', toolId: it.id, status: ok ? 'ok' : 'error', summary: `${it.status}${it.exitCode != null ? ` exit ${it.exitCode}` : ''}${out ? `: ${out}` : ''}` });
        } else if (it.type === 'fileChange') {
          const ok = it.status === 'completed';
          ctx.push({ type: 'tool.completed', toolId: it.id, status: ok ? 'ok' : 'error', summary: it.status });
          if (ok) emitDiff(ctx, it.changes);
        } else if (it.type === 'mcpToolCall') {
          ctx.push({ type: 'tool.completed', toolId: it.id, status: it.status === 'completed' ? 'ok' : 'error', summary: it.status });
        } else if (it.type === 'webSearch') {
          ctx.push({ type: 'tool.completed', toolId: it.id, status: 'ok' });
        } else if (it.type === 'contextCompaction' && ctx.compaction) {
          ctx.push({ type: 'turn.completed', status: 'completed' });
          ctx.done = true; ctx.finish();
        }
        break;
      }
      case 'item/fileChange/patchUpdated':
        emitDiff(ctx, p.changes);
        break;
      case 'thread/tokenUsage/updated': {
        const t = p.tokenUsage?.total;
        if (t) ctx.push({ type: 'usage', usage: { inputTokens: t.inputTokens, outputTokens: t.outputTokens, totalTokens: t.totalTokens } });
        break;
      }
      case 'thread/compacted':
        if (ctx.compaction) { ctx.push({ type: 'turn.completed', status: 'completed' }); ctx.done = true; ctx.finish(); }
        break;
      case 'error': {
        if (p.willRetry) break;
        ctx.errorSent = true;
        ctx.push({ type: 'error', code: mapErrorCode(p.error?.codexErrorInfo), message: String(p.error?.message ?? 'erro do Codex').slice(0, 500) });
        break;
      }
      case 'turn/completed': {
        const t = p.turn;
        if (ctx.turnId && t?.id && t.id !== ctx.turnId) break;
        const status = t?.status === 'interrupted' ? 'interrupted' : t?.status === 'failed' ? 'failed' : 'completed';
        if (status === 'failed' && !ctx.errorSent) {
          ctx.push({ type: 'error', code: mapErrorCode(t?.error?.codexErrorInfo), message: String(t?.error?.message ?? 'turno falhou').slice(0, 500) });
        }
        ctx.push({ type: 'turn.completed', status, ...(status === 'failed' ? { error: String(t?.error?.message ?? 'falhou').slice(0, 500) } : {}) });
        ctx.done = true; ctx.finish();
        break;
      }
      default: break;
    }
  }

  function emitDiff(ctx: TurnCtx, changes: any[] | undefined) {
    if (!changes?.length) return;
    const files = changes.map((c) => ({ path: String(c.path), ...countDiff(c.kind?.type ?? 'update', String(c.diff ?? '')) }));
    ctx.push({ type: 'diff.updated', files, unifiedDiff: changes.map((c) => String(c.diff ?? '')).join('\n') });
  }

  // ----- requisições do servidor (aprovações) -----
  async function onServerRequest(method: string, p: any, rpcId: number | string): Promise<unknown> {
    const legacy = method === 'applyPatchApproval' || method === 'execCommandApproval';
    const isApproval = method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval' || legacy;
    if (!isApproval) {
      // Fluxos que o celular ainda não trata: nega/recusa de forma segura.
      const other = method === 'mcpServer/elicitation/request' || method === 'item/permissions/requestApproval';
      const octx = other ? ctxFor(p?.threadId) : undefined;
      const isElic = method === 'mcpServer/elicitation/request';
      const refuse = () => (isElic ? { action: 'decline', content: null, _meta: null } : { permissions: {}, scope: 'turn' });
      if (!other) throw new Error(`requisição não suportada: ${method}`);
      if (!octx || octx.done) return refuse();
      const oid = `${isElic ? 'mcp' : 'perm'}:${p.itemId ?? p.elicitationId ?? p.serverName ?? 'x'}:${rpcId}`;
      const detail = isElic
        ? `[${p.serverName}] ${String(p.message ?? '').slice(0, 1500)}${p.mode === 'url' ? ` ${p.url}` : ''}`
        : `${String(p.reason ?? 'permissões adicionais')} ${JSON.stringify(p.permissions ?? {}).slice(0, 800)}`;
      const d = await new Promise<Decision>((res) => {
        let settled = false;
        const settle = (x: Decision) => { if (settled) return; settled = true; clearTimeout(timer); octx.approvals.delete(oid); res(x); };
        const timer = setTimeout(() => settle('deny'), approvalTimeoutMs);
        octx.approvals.set(oid, { resolve: settle });
        octx.push({ type: 'approval.requested', request: { approvalId: oid, kind: 'other', title: isElic ? `Ferramenta MCP (${p.serverName})` : 'Permissões adicionais', detail, cwd: p.cwd ? String(p.cwd) : undefined, risk: 'medium', allowSessionScope: !isElic } });
      });
      octx.push({ type: 'approval.resolved', approvalId: oid, decision: d });
      if (d === 'deny') return refuse();
      return isElic ? { action: 'accept', content: null, _meta: null } : { permissions: p.permissions ?? {}, scope: d === 'allow_session' ? 'session' : 'turn' };
    }
    const threadId = legacy ? p?.conversationId : p?.threadId;
    const ctx = ctxFor(threadId);
    const deny = () => legacyOr(legacy, method, 'deny');
    if (!ctx || ctx.done) return deny();

    let req: AgentEvent & { type: 'approval.requested' };
    const approvalId = `${p.approvalId ?? p.itemId ?? p.callId ?? 'x'}:${rpcId}`;
    if (method === 'item/fileChange/requestApproval') {
      req = { type: 'approval.requested', request: { approvalId, kind: 'edit', title: 'Aplicar alterações em arquivos', detail: String(ctx.filePaths.get(p.itemId) ?? p.grantRoot ?? p.reason ?? 'alterações de arquivo') + (p.reason && ctx.filePaths.get(p.itemId) ? ` (${p.reason})` : ''), risk: 'medium', allowSessionScope: true } };
    } else if (method === 'applyPatchApproval') {
      req = { type: 'approval.requested', request: { approvalId, kind: 'edit', title: 'Aplicar patch', detail: Object.keys(p.fileChanges ?? {}).join(', ').slice(0, 1000), risk: 'medium', allowSessionScope: true } };
    } else {
      const cmd = Array.isArray(p.command) ? p.command.join(' ') : String(p.command ?? '');
      req = { type: 'approval.requested', request: { approvalId, kind: p.networkApprovalContext ? 'network' : 'command', title: p.networkApprovalContext ? 'Acesso de rede' : 'Executar comando', detail: (cmd || String(p.reason ?? '')).slice(0, 2000), cwd: p.cwd ? String(p.cwd) : undefined, risk: 'medium', allowSessionScope: true } };
    }

    const decision = await new Promise<Decision>((resolveDecision) => {
      let settled = false;
      const settle = (d: Decision) => { if (settled) return; settled = true; clearTimeout(timer); ctx.approvals.delete(approvalId); resolveDecision(d); };
      const timer = setTimeout(() => settle('deny'), approvalTimeoutMs);
      ctx.approvals.set(approvalId, { resolve: settle });
      ctx.push(req);
    });
    ctx.push({ type: 'approval.resolved', approvalId, decision });
    return legacyOr(legacy, method, decision);
  }

  function legacyOr(legacy: boolean, method: string, d: Decision | 'deny') {
    if (legacy) return { decision: d === 'allow' ? 'approved' : d === 'allow_session' ? 'approved_for_session' : { denied: { rejection: 'negado pelo Nexus' } } };
    return { decision: d === 'allow' ? 'accept' : d === 'allow_session' ? 'acceptForSession' : 'decline' };
  }

  // ----- modelos / opções -----
  async function rawModels(): Promise<any[]> {
    if (modelCache && Date.now() - modelCache.at < 5 * 60_000) return modelCache.raw;
    const c = await ensure();
    const raw: any[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const r: any = await c.request('model/list', { limit: 100, cursor, includeHidden: false });
      raw.push(...(r?.data ?? []));
      cursor = r?.nextCursor ?? null;
      if (!cursor) break;
    }
    modelCache = { at: Date.now(), raw };
    return raw;
  }

  function policyFor(mode: string, cwd: string) {
    if (mode === 'read-only') return { approvalPolicy: 'on-request', sandboxMode: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } };
    if (mode === 'workspace') return { approvalPolicy: 'untrusted', sandboxMode: 'workspace-write', sandboxPolicy: { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } };
    if (mode === 'full-access') {
      if (!opts.allowFullAccess) throw err('unsupported', "modo 'full-access' não está habilitado neste host");
      return { approvalPolicy: 'on-request', sandboxMode: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } };
    }
    throw err('unsupported', `modo desconhecido: ${mode}`);
  }

  async function buildOptions(st?: SessionState): Promise<ConfigOption[]> {
    const raw = await rawModels();
    const def = raw.find((m) => m.isDefault) ?? raw[0];
    const curModelId = st?.model ?? def?.model ?? null;
    const cur = raw.find((m) => m.model === curModelId) ?? def;
    const efforts: any[] = cur?.supportedReasoningEfforts ?? [];
    const modes = MODES.filter((m) => m.value !== 'full-access' || opts.allowFullAccess);
    return [
      { id: 'model', category: 'model', name: 'Modelo', currentValue: curModelId, options: raw.filter((m) => !HIDDEN_MODELS.includes(m.model)).map((m) => ({ value: m.model, name: m.displayName ?? m.model, description: m.description })) },
      { id: 'effort', category: 'effort', name: 'Esforço de raciocínio', currentValue: st?.effort ?? cur?.defaultReasoningEffort ?? null, options: efforts.map((e) => ({ value: e.reasoningEffort, name: e.reasoningEffort, description: e.description })) },
      { id: 'mode', category: 'mode', name: 'Modo', currentValue: st?.mode ?? DEFAULT_MODE, options: modes },
    ];
  }

  async function commandsFor(cwd?: string): Promise<CommandInfo[]> {
    const out: CommandInfo[] = [
      { name: 'compact', description: 'Compacta o contexto da conversa', source: 'builtin' },
      { name: 'review', description: 'Revisa as alterações não commitadas (ou use /review <instruções>)', hint: '[instruções]', source: 'builtin' },
    ];
    try {
      const c = await ensure();
      const r: any = await c.request('skills/list', cwd ? { cwds: [cwd] } : {});
      const seen = new Set<string>();
      for (const e of r?.data ?? []) for (const s of e.skills ?? []) {
        if (s.enabled === false || seen.has(s.name)) continue;
        seen.add(s.name);
        out.push({ name: s.name, description: String(s.interface?.shortDescription ?? s.description ?? '').slice(0, 300), source: 'skill' });
      }
    } catch (e) { log('warn', 'skills/list falhou', { msg: (e as Error).message }); }
    return out;
  }

  // ----- histórico -----
  function mapItems(items: any[], turnTsMs?: number): HistoryMessage[] {
    const out: HistoryMessage[] = [];
    for (const it of items ?? []) {
      const ts = it.startedAtMs ?? it.completedAtMs ?? turnTsMs;
      if (it.type === 'userMessage') out.push({ id: it.id, role: 'user', text: textOfInput(it.content), ts });
      else if (it.type === 'agentMessage') out.push({ id: it.id, role: 'assistant', text: String(it.text ?? ''), ts });
      else if (it.type === 'commandExecution') out.push({ id: it.id, role: 'tool', text: String(it.command ?? ''), ts, tool: { name: 'shell', status: it.status === 'inProgress' ? 'running' : it.status === 'completed' && (it.exitCode ?? 0) === 0 ? 'ok' : 'error', summary: it.exitCode != null ? `exit ${it.exitCode}` : it.status } });
      else if (it.type === 'fileChange') out.push({ id: it.id, role: 'tool', text: (it.changes ?? []).map((c: any) => c.path).join('\n'), ts, tool: { name: 'apply_patch', status: it.status === 'inProgress' ? 'running' : it.status === 'completed' ? 'ok' : 'error', summary: it.status } });
      else if (it.type === 'mcpToolCall') out.push({ id: it.id, role: 'tool', text: `${it.server}.${it.tool}`, ts, tool: { name: `${it.server}.${it.tool}`, status: it.status === 'inProgress' ? 'running' : it.status === 'completed' ? 'ok' : 'error' } });
      // reasoning / hookPrompt / plan interno: omitidos de propósito (sem raciocínio privado)
    }
    return out;
  }

  function toSession(t: any): ProviderSession {
    const title = String(t.name || t.preview || 'Sem título').split('\n')[0].trim().slice(0, 100) || 'Sem título';
    return {
      provider: 'codex', externalId: t.id, cwd: String(t.cwd ?? ''), title,
      updatedAt: (t.updatedAt ?? 0) * 1000, createdAt: t.createdAt ? t.createdAt * 1000 : undefined,
      origin: 'local', archived: undefined, ...(profileId ? { profileId } : {}), gitBranch: t.gitInfo?.branch ?? undefined,
    };
  }

  async function interruptCtx(ctx: TurnCtx) {
    ctx.cancelRequested = true;
    if (!ctx.turnId || !client || client.closed) return; // será interrompido quando o turnId chegar
    try { await client.request('turn/interrupt', { threadId: ctx.threadId, turnId: ctx.turnId }, 10_000); }
    catch (e) { log('warn', 'turn/interrupt falhou', { msg: (e as Error).message }); }
  }

  // ----- API -----
  const adapter: CodexAdapter = {
    id: 'codex',

    async detect(): Promise<ProviderStatus> {
      const js = findCodexJs(opts.codexJsPath);
      if (!js && process.platform === 'win32') return { provider: 'codex', installed: false, loggedIn: 'unknown', capabilities: CAPS, note: 'codex.js não encontrado' };
      let version: string | undefined;
      try { if (js) version = JSON.parse(readFileSync(join(dirname(js), '..', 'package.json'), 'utf8')).version; } catch { /* ignore */ }
      try {
        const c = await ensure();
        if (!version) version = /\/(\d+\.\d+\.\d+\S*)/.exec(userAgent)?.[1];
        const r: any = await c.request('account/read', { refreshToken: false }, 20_000);
        const loggedIn: boolean | 'unknown' = r?.account ? true : r?.requiresOpenaiAuth ? false : 'unknown';
        return { provider: 'codex', installed: true, version, loggedIn, capabilities: CAPS, note: r?.account?.planType ? `plano ${r.account.planType}` : undefined };
      } catch (e) {
        return { provider: 'codex', installed: true, version, loggedIn: 'unknown', capabilities: CAPS, note: `app-server indisponível: ${(e as Error).message}` };
      }
    },

    async listSessions(f: SessionFilter = {}): Promise<ProviderSession[]> {
      const c = await ensure();
      const limit = Math.max(1, Math.min(f.limit ?? 50, 500));
      const all: ProviderSession[] = [];
      for (const archived of f.includeArchived ? [false, true] : [false]) {
        let cursor: string | null = null;
        let got = 0;
        for (let i = 0; i < 20 && got < limit; i++) {
          const params: Record<string, unknown> = { limit: Math.min(100, limit), cursor, sortKey: 'updated_at', archived, sourceKinds: ['cli', 'vscode', 'exec', 'appServer'] };
          if (f.cwd) params.cwd = process.platform === 'win32' ? resolve(f.cwd) : f.cwd;
          if (f.search) params.searchTerm = f.search;
          const r: any = await c.request('thread/list', params);
          for (const t of r?.data ?? []) { const s = toSession(t); s.archived = archived || undefined; all.push(s); got++; }
          cursor = r?.nextCursor ?? null;
          if (!cursor) break;
        }
      }
      all.sort((a, b) => b.updatedAt - a.updatedAt);
      return all.slice(0, limit);
    },

    async getHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage> {
      const c = await ensure();
      // Páginas das mais recentes para as mais antigas; dentro da página, ordem cronológica.
      const r: any = await c.request('thread/turns/list', { threadId: ref.externalId, cursor: cursor ?? null, limit: 10, sortDirection: 'desc', itemsView: 'full' }, 60_000);
      const turns: any[] = [...(r?.data ?? [])].reverse();
      const messages = turns.flatMap((t) => mapItems(t.items, t.startedAt ? t.startedAt * 1000 : undefined));
      return { messages, nextCursor: r?.nextCursor ?? undefined };
    },

    async start(input: StartSession): Promise<StartedSession> {
      const cwd = await checkCwd(input.cwd);
      const mode = input.mode ?? DEFAULT_MODE;
      const pol = policyFor(mode, cwd);
      const c = await ensure();
      const inj = injection(input);
      const params: Record<string, unknown> = { cwd, approvalPolicy: pol.approvalPolicy, sandbox: pol.sandboxMode, serviceName: 'nexus', ...inj.params };
      if (input.model) params.model = input.model;
      const r: any = await c.request('thread/start', params, 60_000);
      const id: string = r.thread.id;
      loaded.add(id);
      sessions.set(id, { cwd, mode, model: input.model ?? r.model, effort: input.effort, injHash: inj.hash, mcp: input.mcpServers, instr: input.instructions });
      if (input.title) { try { await c.request('thread/name/set', { threadId: id, name: input.title }); } catch { /* opcional */ } }
      const ref: SessionRef = { provider: 'codex', externalId: id, cwd, ...(profileId ? { profileId } : {}) };
      return { ref, options: await buildOptions(sessions.get(id)), commands: await commandsFor(cwd) };
    },

    async getConfigOptions(ref?: SessionRef): Promise<ConfigOption[]> {
      return buildOptions(ref ? sessions.get(ref.externalId) : undefined);
    },

    async listCommands(ref?: SessionRef): Promise<CommandInfo[]> {
      return commandsFor(ref?.cwd);
    },

    send(ref: SessionRef, input: UserInput, topts: TurnOptions, signal: AbortSignal): AsyncIterable<AgentEvent> {
      const ch = new Channel<AgentEvent>();
      const threadId = ref.externalId;
      let ctx: TurnCtx | null = null;

      const run = async () => {
        const cwd = await checkCwd(ref.cwd);
        if (active.has(threadId)) throw err('internal', 'já existe um turno em andamento nesta sessão');
        const st: SessionState = sessions.get(threadId) ?? { cwd };
        if (topts.model) st.model = topts.model;
        if (topts.effort) st.effort = topts.effort;
        if (topts.mode) st.mode = topts.mode;
        st.cwd = cwd;
        const mode = st.mode ?? DEFAULT_MODE;
        const pol = policyFor(mode, cwd);
        sessions.set(threadId, st);

        let finish!: () => void;
        const finished = new Promise<void>((r) => { finish = r; });
        const c0: TurnCtx = {
          threadId, push: (e) => ch.push(e), finish, started: false, errorSent: false, done: false,
          cancelRequested: false, compaction: false, approvals: new Map(), interrupt: () => {}, filePaths: new Map(),
        };
        ctx = c0;
        active.set(threadId, c0);
        const onAbort = () => {
          for (const a of [...c0.approvals.values()]) a.resolve('deny');
          void interruptCtx(c0);
        };
        if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });

        try {
          const c = await ensure();
          if (topts.mcpServers) st.mcp = topts.mcpServers;
          if (topts.instructions) st.instr = topts.instructions;
          const inj = injection({ mcpServers: st.mcp, instructions: st.instr });
          const injChanged = !!inj.hash && inj.hash !== st.injHash;
          if (!loaded.has(threadId) || injChanged) {
            if (loaded.has(threadId)) { try { await c.request('thread/unsubscribe', { threadId }, 15_000); } catch { /* ignore */ } loaded.delete(threadId); }
            try {
              await c.request('thread/resume', { threadId, cwd, approvalPolicy: pol.approvalPolicy, sandbox: pol.sandboxMode, excludeTurns: true, ...(st.model ? { model: st.model } : {}), ...inj.params }, 60_000);
              loaded.add(threadId);
              if (inj.hash) st.injHash = inj.hash;
            } catch (e) {
              const m = (e as Error).message;
              if (/no rollout/i.test(m)) throw err('unsupported', 'mcpServers/instructions novos só podem ser anexados em start() ou após o primeiro turno da sessão');
              throw err('not_found', `não foi possível retomar a conversa: ${m}`);
            }
          }

          const text = input.text ?? '';
          const slash = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
          const items: any[] = [];
          let method = 'turn/start';
          let params: Record<string, unknown> = {};
          const turnOverrides: Record<string, unknown> = {
            cwd, approvalPolicy: pol.approvalPolicy, sandboxPolicy: pol.sandboxPolicy,
            ...(st.model ? { model: st.model } : {}), ...(st.effort ? { effort: st.effort } : {}),
          };

          if (slash?.[1] === 'compact') {
            c0.compaction = true;
            await c.request('thread/compact/start', { threadId }, 30_000);
            await Promise.race([finished, new Promise<void>((r) => setTimeout(r, 120_000))]);
            if (!c0.done) { c0.done = true; ch.push({ type: 'turn.completed', status: 'completed' }); }
            return;
          }
          if (slash?.[1] === 'review') {
            method = 'review/start';
            const instr = (slash[2] ?? '').trim();
            params = { threadId, target: instr ? { type: 'custom', instructions: instr } : { type: 'uncommittedChanges' } };
          } else {
            if (slash) {
              const skills = (await commandsFor(cwd)).filter((s) => s.source === 'skill' && s.name === slash[1]);
              if (skills.length) {
                const r: any = await c.request('skills/list', { cwds: [cwd] });
                const sk = (r?.data ?? []).flatMap((e: any) => e.skills ?? []).find((s: any) => s.name === slash[1]);
                if (sk) items.push({ type: 'skill', name: sk.name, path: sk.path });
              }
            }
            items.push({ type: 'text', text, text_elements: [] });
            for (const im of input.images ?? []) items.push({ type: 'image', url: `data:${im.mime};base64,${im.dataBase64}` });
            params = { threadId, input: items, ...turnOverrides };
          }

          const resp: any = await c.request(method, params, 60_000);
          if (resp?.turn?.id && !c0.turnId) c0.turnId = resp.turn.id;
          if (!c0.started) { c0.started = true; ch.push({ type: 'turn.started', turnId: c0.turnId }); }
          if (c0.cancelRequested) await interruptCtx(c0);
          await finished;
        } finally {
          signal.removeEventListener('abort', onAbort);
          active.delete(threadId);
        }
      };

      run().catch((e: any) => {
        const code = ['auth', 'rate_limit', 'not_found', 'unsupported', 'provider', 'internal'].includes(e?.code) ? e.code : 'provider';
        ch.push({ type: 'error', code, message: String(e?.message ?? e).slice(0, 500) });
        ch.push({ type: 'turn.completed', status: 'failed', error: String(e?.message ?? e).slice(0, 500) });
      }).finally(() => ch.close());

      return (async function* () {
        try { for await (const ev of ch) yield ev; }
        finally { // consumidor abandonou o stream no meio do turno: interrompe
          const c = ctx as TurnCtx | null;
          if (c && !c.done) { for (const a of [...c.approvals.values()]) a.resolve('deny'); void interruptCtx(c); }
        }
      })();
    },

    async cancel(ref: SessionRef): Promise<void> {
      const ctx = active.get(ref.externalId);
      if (!ctx) return;
      for (const a of [...ctx.approvals.values()]) a.resolve('deny');
      await interruptCtx(ctx);
    },

    async steer(ref: SessionRef, input: UserInput): Promise<void> {
      const ctx = active.get(ref.externalId);
      if (!ctx?.turnId || !client) throw err('not_found', 'nenhum turno em andamento');
      await client.request('turn/steer', { threadId: ref.externalId, expectedTurnId: ctx.turnId, input: [{ type: 'text', text: input.text, text_elements: [] }] });
    },

    async respondApproval(ref: SessionRef, approvalId: string, decision: Decision): Promise<void> {
      const ctx = active.get(ref.externalId);
      const a = ctx?.approvals.get(approvalId);
      if (!a) throw err('not_found', 'aprovação inexistente ou já resolvida');
      a.resolve(decision);
    },

    async listModels(): Promise<ModelInfo[]> {
      const raw = await rawModels();
      return raw.map((m) => ({ id: m.model, name: m.displayName ?? m.model, efforts: (m.supportedReasoningEfforts ?? []).map((e: any) => e.reasoningEffort), hidden: !!m.hidden || HIDDEN_MODELS.includes(m.model) }));
    },

    async quota(): Promise<QuotaSnapshot> {
      const measuredAt = Date.now();
      try {
        const c = await ensure();
        const r: any = await c.request('account/rateLimits/read', {}, 20_000);
        const snap = r?.rateLimits;
        const windows: QuotaWindow[] = [];
        const add = (prefix: string, w: any) => {
          if (!w) return;
          windows.push({ label: prefix + windowLabel(w.windowDurationMins), usedPercent: typeof w.usedPercent === 'number' ? w.usedPercent : null, windowMinutes: w.windowDurationMins ?? undefined, resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined });
        };
        add('', snap?.primary); add('', snap?.secondary);
        for (const [id, s] of Object.entries<any>(r?.rateLimitsByLimitId ?? {})) {
          if (id === (snap?.limitId ?? 'codex')) continue;
          add(`${s?.limitName ?? id} `, s?.primary); add(`${s?.limitName ?? id} `, s?.secondary);
        }
        return { provider: 'codex', source: windows.length ? 'provider' : 'unknown', measuredAt, plan: snap?.planType ?? undefined, windows, note: r?.ordinaryUsageAllowed === false ? 'uso bloqueado pelo limite' : undefined };
      } catch (e) {
        return { provider: 'codex', source: 'unknown', measuredAt, windows: [], note: `cota indisponível: ${(e as Error).message}` };
      }
    },

    async accountInfo() {
      try {
        const c = await ensure();
        const r: any = await c.request('account/read', { refreshToken: false }, 20_000);
        const a = r?.account;
        return { loggedIn: (a ? true : r?.requiresOpenaiAuth ? false : 'unknown') as boolean | 'unknown', plan: a?.planType ?? undefined, email: a?.email ?? undefined };
      } catch { return { loggedIn: 'unknown' as const }; }
    },

    async beginLogin() {
      prepareHome();
      const js = findCodexJs(opts.codexJsPath);
      const [cmd, args] = js ? [process.execPath, [js, 'login', '--device-auth']] : ['codex', ['login', '--device-auth']];
      const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: false, env: childEnv() });
      let buf = '';
      let canceled = false;
      let timedOut = false;
      let resolveDone!: (s: AccountLoginState) => void;
      const done = new Promise<AccountLoginState>((r) => { resolveDone = r; });
      const exited = new Promise<number | null>((r) => { proc.on('exit', (c) => r(c)); proc.on('error', () => r(null)); });
      const killer = setTimeout(() => { timedOut = true; killTree(proc.pid); }, 15 * 60_000);
      const state = await new Promise<AccountLoginState>((resolveState) => {
        const tryParse = () => {
          const d = parseDeviceAuth(buf);
          if (d.url && d.code) {
            resolveState({ state: 'pending', userCode: d.code, verificationUrl: d.url, expiresAt: Date.now() + (d.expiresMin ?? 15) * 60_000 });
            return true;
          }
          return false;
        };
        let got = false;
        const onData = (d: Buffer) => { buf += d.toString('utf8'); if (buf.length > 20_000) buf = buf.slice(-20_000); if (!got && tryParse()) got = true; };
        proc.stdout.on('data', onData); proc.stderr.on('data', onData);
        const early = setTimeout(() => { if (!got) { killTree(proc.pid); resolveState({ state: 'failed', error: 'não foi possível obter o código de login' }); } }, 30_000);
        void exited.then(() => { clearTimeout(early); if (!got) resolveState({ state: 'failed', error: 'o codex login encerrou sem fornecer o código' }); });
      });
      buf = ''; // não mantém o código além do necessário
      void exited.then(async (code) => {
        clearTimeout(killer);
        if (canceled) return resolveDone({ state: 'canceled' });
        if (timedOut) return resolveDone({ state: 'failed', error: 'tempo esgotado (15 min)' });
        const st = await codexCli(['login', 'status'], 20_000);
        if (code === 0 && st.code === 0 && /logged in/i.test(st.out)) { await restartServer(); return resolveDone({ state: 'completed' }); }
        resolveDone({ state: 'failed', error: code === 0 ? 'login não confirmado' : `codex login terminou com código ${code}` });
      });
      if (state.state === 'failed') void done;
      return { state, cancel: () => { canceled = true; killTree(proc.pid); }, done: state.state === 'failed' ? Promise.resolve(state) : done };
    },

    async logout(): Promise<void> {
      await restartServer();
      const r = await codexCli(['logout'], 30_000);
      if (r.code !== 0 && r.code !== null) throw err('provider', `codex logout falhou (código ${r.code})`);
    },

    async shutdown(): Promise<void> {
      shuttingDown = true;
      for (const ctx of active.values()) for (const a of [...ctx.approvals.values()]) a.resolve('deny');
      const c = client;
      client = null;
      if (c && !c.closed) {
        const pid = c.proc.pid;
        await Promise.race([c.close(), new Promise<void>((r) => setTimeout(r, 4000))]);
        if (!c.closed) killTree(pid);
        else killTree(pid); // garante filhos (codex.exe) encerrados
      }
      loaded.clear();
      shuttingDown = false;
    },
  };
  return adapter;
}
