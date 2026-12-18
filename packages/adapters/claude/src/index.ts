// Adaptador do Claude Code para o Nexus, sobre o Claude Agent SDK (query/listSessions/getSessionMessages).
// SOMENTE sintaxe erasable (Node 24 executa .ts direto). Nunca invoca o CLI por shell; nunca loga conteúdo de conversa.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { getSessionMessages, listSessions, query } from '@anthropic-ai/claude-agent-sdk';
import type { ModelInfo as SdkModelInfo, PermissionUpdate, SlashCommand } from '@anthropic-ai/claude-agent-sdk';
import type {
  AdapterOptions, AgentAdapter, AgentEvent, ApprovalRequest, Capabilities, CommandInfo, ConfigOption, Decision,
  HistoryMessage, HistoryPage, McpServerSpec, ModelInfo, ProviderSession, ProviderStatus, QuotaSnapshot, QuotaWindow, SessionFilter,
  SessionRef, StartedSession, StartSession, TurnOptions, UserInput,
} from '@nexus/contracts';
import { AsyncQueue } from './queue.ts';

const MODES = ['default', 'acceptEdits', 'plan'] as const;
type Mode = (typeof MODES)[number];
const MODE_INFO: { value: Mode; name: string; description: string }[] = [
  { value: 'default', name: 'Padrão (pede aprovação)', description: 'Pergunta antes de editar arquivos ou executar comandos.' },
  { value: 'acceptEdits', name: 'Aceitar edições', description: 'Aceita edições de arquivos automaticamente; comandos ainda pedem aprovação.' },
  { value: 'plan', name: 'Plano (somente leitura)', description: 'Apenas analisa e planeja; não altera nada.' },
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const CAPABILITIES: Capabilities = {
  list: true, history: true, resume: true, liveAttach: false, approvals: true, cancel: true, steer: false,
  models: true, quota: false, usage: true, attachments: true, fork: false, commands: true,
};

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function execFileText(file: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((res) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      res({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

function short(text: string, max = 160): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function canon(p: string): string {
  let r = resolve(p);
  try { r = realpathSync.native(r); } catch { /* caminho inexistente: usa o resolvido */ }
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function isInside(root: string, target: string): boolean {
  const r = canon(root);
  const t = canon(target);
  return t === r || t.startsWith(r.endsWith(sep) ? r : r + sep);
}

type Pending = {
  resolve: (r: { decision: Decision }) => void;
  timer: ReturnType<typeof setTimeout>;
  suggestions?: PermissionUpdate[];
};
type SessionState = {
  abort: AbortController | null;
  pending: Map<string, Pending>;
  cfg: TurnOptions;
  cwd: string;
};
type Probe = { models: SdkModelInfo[]; commands: SlashCommand[] };

/** Ferramentas somente-leitura/internas: nunca forçamos aprovação para elas. */
const NO_FORCE_ASK = new Set(['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'TodoRead', 'ToolSearch', 'Skill', 'Agent', 'Task', 'TaskOutput', 'TaskStop', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export type ClaudeAdapterOptions = AdapterOptions & {
  /**
   * Padrão false. Com false, regras `allow` vindas de settings (usuário/projeto/local) NÃO dispensam o fluxo de
   * aprovação do Nexus: um hook PreToolUse devolve 'ask' para toda ferramenta não somente-leitura, então o canUseTool
   * (e portanto o host) sempre decide. Skills, slash commands e CLAUDE.md continuam carregados.
   */
  trustUserPermissionRules?: boolean;
};

function validateMcp(specs: McpServerSpec[] | undefined): Record<string, { type: 'stdio'; command: string; args: string[]; env?: Record<string, string> }> | undefined {
  if (!specs?.length) return undefined;
  const out: Record<string, { type: 'stdio'; command: string; args: string[]; env?: Record<string, string> }> = {};
  for (const sp of specs) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(sp.name)) throw coded('provider', `nome de MCP inválido: ${sp.name}`);
    const cmd = sp.command;
    const ok = cmd === 'node' || (isAbsolute(cmd) && existsSync(cmd));
    if (!ok) throw coded('provider', `comando MCP inválido para ${sp.name} (use caminho absoluto existente ou 'node')`);
    if (!Array.isArray(sp.args) || sp.args.some((a) => typeof a !== 'string')) throw coded('provider', `args MCP inválidos para ${sp.name}`);
    out[sp.name] = { type: 'stdio', command: cmd, args: sp.args, ...(sp.env ? { env: sp.env } : {}) };
  }
  return out;
}

export function createAdapter(opts: ClaudeAdapterOptions = {}): AgentAdapter {
  const trustRules = opts.trustUserPermissionRules === true;
  const log = opts.log ?? (() => {});
  const approvalTimeoutMs = opts.approvalTimeoutMs ?? 10 * 60_000;
  const allowedRoots = opts.allowedRoots;
  const states = new Map<string, SessionState>();
  const freshIds = new Set<string>(); // criadas por start() e ainda sem turno
  const probes = new Map<string, Probe>(); // por cwd
  let lastRateLimit: { info: Record<string, unknown>; at: number } | null = null;
  let closed = false;

  function assertCwd(cwd: string): string {
    if (!cwd || typeof cwd !== 'string') throw coded('provider', 'cwd obrigatório');
    if (allowedRoots && !allowedRoots.some((r) => isInside(r, cwd))) {
      throw coded('provider', 'cwd fora das raízes permitidas');
    }
    return resolve(cwd);
  }

  function stateOf(id: string, cwd: string): SessionState {
    let s = states.get(id);
    if (!s) { s = { abort: null, pending: new Map(), cfg: {}, cwd }; states.set(id, s); }
    s.cwd = cwd;
    return s;
  }

  function assertMode(mode?: string): Mode | undefined {
    if (mode === undefined) return undefined;
    if (!(MODES as readonly string[]).includes(mode)) throw coded('unsupported', `modo não suportado: ${mode}`);
    return mode as Mode;
  }

  // ---- descoberta de modelos/comandos (inicializa o CLI sem enviar prompt ao modelo) ----
  async function probe(cwd: string): Promise<Probe> {
    const cached = probes.get(cwd);
    if (cached) return cached;
    const ac = new AbortController();
    async function* none(): AsyncGenerator<never> { await new Promise<void>((r) => ac.signal.addEventListener('abort', () => r())); }
    const q = query({ prompt: none(), options: { cwd, abortController: ac, settingSources: ['user', 'project', 'local'], permissionMode: 'default', persistSession: false, spawnClaudeCodeProcess: (o) => spawn(o.command, o.args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], signal: o.signal, windowsHide: false }) } });
    try {
      const init = await Promise.race([
        q.initializationResult(),
        new Promise<never>((_, rej) => setTimeout(() => rej(coded('provider', 'timeout ao inicializar o Claude Code')), 60_000)),
      ]);
      const p: Probe = { models: init.models ?? [], commands: init.commands ?? [] };
      probes.set(cwd, p);
      return p;
    } finally {
      try { q.close(); } catch { /* ignora */ }
      ac.abort();
    }
  }

  function skillNames(cwd: string): Set<string> {
    const out = new Set<string>();
    for (const base of [join(homedir(), '.claude', 'skills'), join(cwd, '.claude', 'skills')]) {
      try { for (const e of readdirSync(base)) out.add(e); } catch { /* sem skills */ }
    }
    return out;
  }

  function toCommands(cmds: SlashCommand[], cwd: string): CommandInfo[] {
    const skills = skillNames(cwd);
    return cmds.map((c) => {
      const source: CommandInfo['source'] = c.builtin ? 'builtin' : (c.name.includes(':') || skills.has(c.name)) ? 'skill' : 'slash';
      const info: CommandInfo = { name: c.name, description: c.description ?? '', source };
      if (c.argumentHint) info.hint = c.argumentHint;
      return info;
    });
  }

  function buildOptions(models: SdkModelInfo[], cfg: TurnOptions): ConfigOption[] {
    const modelValue = cfg.model ?? 'default';
    const cur = models.find((m) => m.value === modelValue) ?? models.find((m) => m.value === 'default') ?? models[0];
    const efforts = cur?.supportedEffortLevels ?? (models.length ? [] : EFFORTS);
    return [
      {
        id: 'model', category: 'model', name: 'Modelo', currentValue: modelValue,
        options: models.map((m) => ({ value: m.value, name: m.displayName, description: m.description })),
      },
      {
        id: 'effort', category: 'effort', name: 'Esforço de raciocínio', currentValue: cfg.effort ?? null,
        options: efforts.map((e) => ({ value: e, name: e })),
      },
      {
        id: 'mode', category: 'mode', name: 'Modo', currentValue: cfg.mode ?? 'default',
        options: MODE_INFO.map((m) => ({ ...m })),
      },
    ];
  }

  // ---- histórico ----
  function extractHistory(m: { type: string; uuid: string; message: unknown }): HistoryMessage[] {
    const out: HistoryMessage[] = [];
    if (m.type !== 'user' && m.type !== 'assistant') return out;
    const msg = m.message as { content?: unknown } | undefined;
    const content = msg?.content;
    const role = m.type;
    if (typeof content === 'string') {
      if (content.trim()) out.push({ id: m.uuid, role, text: content });
      return out;
    }
    if (!Array.isArray(content)) return out;
    let idx = 0;
    for (const b of content as Record<string, unknown>[]) {
      const id = idx === 0 ? m.uuid : `${m.uuid}:${idx}`;
      idx++;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        out.push({ id, role, text: b.text });
      } else if (b.type === 'tool_use') {
        out.push({ id: String(b.id ?? id), role: 'tool', text: '', tool: { name: String(b.name ?? 'tool'), status: 'ok', summary: summarizeInput(b.input) } });
      }
      // thinking, tool_result e demais blocos são omitidos de propósito
    }
    return out;
  }

  function summarizeInput(input: unknown): string | undefined {
    if (!input || typeof input !== 'object') return undefined;
    const i = input as Record<string, unknown>;
    const v = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.skill;
    return typeof v === 'string' ? short(v) : undefined;
  }

  function classify(text: string): 'auth' | 'rate_limit' | 'provider' {
    if (/rate.?limit|usage limit|limit reached|too many requests|overloaded/i.test(text)) return 'rate_limit';
    if (/log ?in|authenticat|unauthorized|api key|401/i.test(text)) return 'auth';
    return 'provider';
  }

  function permissionKind(tool: string): ApprovalRequest['kind'] {
    if (tool === 'Bash' || tool === 'PowerShell') return 'command';
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return 'edit';
    if (/^(WebFetch|WebSearch)$/.test(tool)) return 'network';
    return 'other';
  }

  // ---- turno ----
  async function runTurn(ref: SessionRef, input: UserInput, turnOpts: TurnOptions, signal: AbortSignal, out: AsyncQueue<AgentEvent>, st: SessionState): Promise<void> {
    const ac = new AbortController();
    st.abort = ac;
    const onAbort = () => ac.abort();
    if (signal.aborted) ac.abort(); else signal.addEventListener('abort', onAbort, { once: true });

    const mode = assertMode(turnOpts.mode ?? st.cfg.mode) ?? 'default';
    const model = turnOpts.model ?? st.cfg.model;
    const effort = turnOpts.effort ?? st.cfg.effort;
    if (effort && !EFFORTS.includes(effort)) throw coded('unsupported', `esforço não suportado: ${effort}`);
    st.cfg = { ...st.cfg, ...(turnOpts.model ? { model: turnOpts.model } : {}), ...(turnOpts.effort ? { effort: turnOpts.effort } : {}), ...(turnOpts.mode ? { mode: turnOpts.mode } : {}), ...(turnOpts.mcpServers ? { mcpServers: turnOpts.mcpServers } : {}), ...(turnOpts.instructions !== undefined ? { instructions: turnOpts.instructions } : {}) };
    const mcp = validateMcp(st.cfg.mcpServers);
    const instructions = st.cfg.instructions;

    const forceAsk = (m: Mode) => async (hin: unknown) => {
      const tool = String((hin as { tool_name?: string }).tool_name ?? '');
      if (!tool || NO_FORCE_ASK.has(tool) || (m === 'acceptEdits' && EDIT_TOOLS.has(tool)) || m === 'plan') return { continue: true };
      return { continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'ask' as const, permissionDecisionReason: 'Nexus: decisão de aprovação é do host' } };
    };
    const fresh = freshIds.has(ref.externalId);
    const canUseTool = (toolName: string, toolInput: Record<string, unknown>, o: { signal: AbortSignal; suggestions?: PermissionUpdate[] }) => {
      return new Promise<{ behavior: 'allow'; updatedInput: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] } | { behavior: 'deny'; message: string }>((res) => {
        const approvalId = randomUUID();
        const finish = (decision: Decision) => {
          const p = st.pending.get(approvalId);
          if (!p) return;
          clearTimeout(p.timer);
          st.pending.delete(approvalId);
          out.push({ type: 'approval.resolved', approvalId, decision });
          if (decision === 'deny') { res({ behavior: 'deny', message: 'Negado pelo usuário (Nexus).' }); return; }
          const upd = decision === 'allow_session' && p.suggestions?.length
            ? p.suggestions.map((s) => ({ ...s, destination: 'session' as const }))
            : undefined;
          res({ behavior: 'allow', updatedInput: toolInput, ...(upd ? { updatedPermissions: upd } : {}) });
        };
        const timer = setTimeout(() => finish('deny'), approvalTimeoutMs);
        st.pending.set(approvalId, { resolve: ({ decision }) => finish(decision), timer, suggestions: o.suggestions });
        o.signal.addEventListener('abort', () => finish('deny'), { once: true });
        const kind = permissionKind(toolName);
        const detail = String(toolInput.command ?? toolInput.file_path ?? toolInput.path ?? toolInput.url ?? JSON.stringify(toolInput)).slice(0, 2000);
        out.push({
          type: 'approval.requested',
          request: {
            approvalId, kind,
            title: kind === 'command' ? 'Executar comando' : kind === 'edit' ? 'Editar arquivo' : `Usar ferramenta ${toolName}`,
            detail, cwd: ref.cwd,
            risk: kind === 'command' ? 'high' : kind === 'edit' ? 'medium' : 'low',
            allowSessionScope: !!o.suggestions?.length,
          },
        });
      });
    };

    let waitDone: (() => void) | null = null;
    const doneP = new Promise<void>((r) => { waitDone = r; });
    let prompt: string | AsyncIterable<unknown> = input.text;
    if (input.images?.length) {
      const content: unknown[] = input.images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.dataBase64 } }));
      if (input.text) content.push({ type: 'text', text: input.text });
      prompt = (async function* () {
        yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
        await doneP; // mantém o stdin aberto até o resultado (aprovações dependem disso)
      })();
    }

    const q = query({
      prompt: prompt as never,
      options: {
        cwd: ref.cwd,
        abortController: ac,
        // herda o console oculto do host (windowsHide:true faria hooks/MCP do Claude abrirem janelas piscando)
        spawnClaudeCodeProcess: (o) => spawn(o.command, o.args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], signal: o.signal, windowsHide: false }),
        includePartialMessages: true,
        settingSources: ['user', 'project', 'local'],
        permissionMode: mode,
        ...(model && model !== 'default' ? { model } : {}),
        ...(effort ? { effort: effort as 'low' } : {}),
        ...(fresh ? { sessionId: ref.externalId } : { resume: ref.externalId }),
        canUseTool,
        ...(mcp ? { mcpServers: mcp } : {}),
        ...(instructions ? { systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, append: instructions, snapshot: false } } : {}),
        ...(trustRules ? {} : { hooks: { PreToolUse: [{ hooks: [forceAsk(mode)] }] } }),
        stderr: (d: string) => log('debug', 'claude stderr', { bytes: d.length }),
      },
    });

    out.push({ type: 'turn.started' });
    const blocks = new Map<string, { kind: 'text' | 'tool'; text: string; id?: string; name?: string; json: string }>();
    const streamedMsgs = new Set<string>();
    const startedTools = new Set<string>();
    let curMsg = '';
    let emittedText = false;
    let finished = false;
    try {
      for await (const m of q as AsyncIterable<Record<string, any>>) {
        if (m.type === 'stream_event') {
          if (m.parent_tool_use_id) continue;
          const ev = m.event;
          if (ev.type === 'message_start') { curMsg = ev.message?.id ?? randomUUID(); streamedMsgs.add(curMsg); }
          else if (ev.type === 'content_block_start') {
            const cb = ev.content_block;
            const key = `${curMsg}#${ev.index}`;
            if (cb.type === 'text') blocks.set(key, { kind: 'text', text: '', json: '' });
            else if (cb.type === 'tool_use' || cb.type === 'server_tool_use') blocks.set(key, { kind: 'tool', text: '', id: cb.id, name: cb.name, json: '' });
          } else if (ev.type === 'content_block_delta') {
            const b = blocks.get(`${curMsg}#${ev.index}`);
            if (!b) continue; // thinking e demais: ignorados
            if (ev.delta.type === 'text_delta' && b.kind === 'text') {
              b.text += ev.delta.text;
              emittedText = true;
              out.push({ type: 'message.delta', messageId: `${curMsg}#${ev.index}`, text: ev.delta.text });
            } else if (ev.delta.type === 'input_json_delta' && b.kind === 'tool') b.json += ev.delta.partial_json;
          } else if (ev.type === 'content_block_stop') {
            const key = `${curMsg}#${ev.index}`;
            const b = blocks.get(key);
            if (!b) continue;
            blocks.delete(key);
            if (b.kind === 'text') out.push({ type: 'message.completed', messageId: key, text: b.text });
            else {
              let inp: unknown; try { inp = JSON.parse(b.json || '{}'); } catch { inp = undefined; }
              startedTools.add(b.id ?? key);
              out.push({ type: 'tool.started', toolId: b.id ?? key, name: b.name ?? 'tool', summary: summarizeInput(inp) });
            }
          }
        } else if (m.type === 'assistant') {
          if (m.parent_tool_use_id) continue;
          const id = m.message?.id ?? m.uuid;
          if (streamedMsgs.has(id)) continue;
          let i = 0;
          for (const b of m.message?.content ?? []) {
            if (b.type === 'text' && b.text) { emittedText = true; out.push({ type: 'message.completed', messageId: `${id}#${i}`, text: b.text }); }
            else if (b.type === 'tool_use' && !startedTools.has(b.id)) { startedTools.add(b.id); out.push({ type: 'tool.started', toolId: b.id, name: b.name, summary: summarizeInput(b.input) }); }
            i++;
          }
        } else if (m.type === 'user') {
          if (m.parent_tool_use_id) continue;
          const c = m.message?.content;
          if (Array.isArray(c)) {
            for (const b of c) {
              if (b.type === 'tool_result') {
                const txt = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x: any) => x.text ?? '').join(' ') : '';
                out.push({ type: 'tool.completed', toolId: b.tool_use_id, status: b.is_error ? 'error' : 'ok', summary: txt ? short(txt) : undefined });
              }
            }
          }
        } else if (m.type === 'system') {
          if (m.subtype === 'init') log('debug', 'init', { mcp: (m.mcp_servers ?? []).map((x: any) => `${x.name}:${x.status}`) });
          if (m.subtype === 'local_command_output' && m.content) {
            emittedText = true;
            const id = `local:${m.uuid}`;
            out.push({ type: 'message.completed', messageId: id, text: String(m.content) });
          } else if (m.subtype === 'compact_boundary') {
            emittedText = true;
            out.push({ type: 'message.completed', messageId: `compact:${m.uuid}`, text: 'Contexto compactado.' });
          }
        } else if (m.type === 'rate_limit_event') {
          lastRateLimit = { info: m.rate_limit_info ?? {}, at: Date.now() };
          if (m.rate_limit_info?.status === 'rejected') {
            out.push({ type: 'error', code: 'rate_limit', message: 'Limite de uso do Claude atingido', retryAfterMs: typeof m.rate_limit_info.resetsAt === 'number' ? Math.max(0, m.rate_limit_info.resetsAt * 1000 - Date.now()) : undefined });
          }
        } else if (m.type === 'result') {
          const u = m.usage ?? {};
          out.push({ type: 'usage', usage: { inputTokens: u.input_tokens, outputTokens: u.output_tokens, totalTokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0), costUsd: m.total_cost_usd } });
          const failed = m.is_error || m.subtype !== 'success';
          if (!failed && !emittedText && typeof m.result === 'string' && m.result) {
            out.push({ type: 'message.completed', messageId: `result:${m.uuid}`, text: m.result });
          }
          if (failed) {
            const text = typeof m.result === 'string' && m.result ? m.result : String(m.subtype);
            out.push({ type: 'error', code: classify(text), message: short(text, 300) });
            out.push({ type: 'turn.completed', status: 'failed', error: short(text, 300) });
          } else {
            out.push({ type: 'turn.completed', status: 'completed' });
          }
          finished = true;
          waitDone?.();
          freshIds.delete(ref.externalId);
          break;
        }
      }
      if (!finished) out.push({ type: 'turn.completed', status: ac.signal.aborted ? 'interrupted' : 'failed', ...(ac.signal.aborted ? {} : { error: 'stream terminou sem resultado' }) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (ac.signal.aborted || /abort/i.test(msg)) {
        out.push({ type: 'turn.completed', status: 'interrupted' });
      } else {
        log('error', 'falha no turno', { code: classify(msg) });
        out.push({ type: 'error', code: classify(msg), message: short(msg, 300) });
        out.push({ type: 'turn.completed', status: 'failed', error: short(msg, 300) });
      }
    } finally {
      waitDone?.();
      try { q.close(); } catch { /* ignora */ }
      signal.removeEventListener('abort', onAbort);
      for (const [id, p] of [...st.pending]) { clearTimeout(p.timer); st.pending.delete(id); p.resolve({ decision: 'deny' }); }
      st.abort = null;
    }
  }

  const adapter: AgentAdapter = {
    id: 'claude',

    async detect(): Promise<ProviderStatus> {
      const v = await execFileText('claude', ['--version'], 15_000);
      if (!v.ok) return { provider: 'claude', installed: false, loggedIn: 'unknown', capabilities: CAPABILITIES, note: 'CLI claude não encontrado no PATH' };
      const version = v.stdout.trim().split(/\s+/)[0];
      const a = await execFileText('claude', ['auth', 'status'], 20_000);
      let loggedIn: boolean | 'unknown' = 'unknown';
      let note: string | undefined;
      try {
        const j = JSON.parse(a.stdout) as { loggedIn?: boolean };
        if (typeof j.loggedIn === 'boolean') loggedIn = j.loggedIn;
      } catch { note = 'não foi possível ler o estado de login'; }
      if (loggedIn === false) note = 'não autenticado: execute `claude auth login`';
      return { provider: 'claude', installed: true, version, loggedIn, capabilities: CAPABILITIES, ...(note ? { note } : {}) };
    },

    async listSessions(filter: SessionFilter = {}): Promise<ProviderSession[]> {
      if (filter.cwd) assertCwd(filter.cwd);
      const post = !!(allowedRoots || filter.search || !filter.includeArchived);
      const list = await listSessions({ ...(filter.cwd ? { dir: filter.cwd } : {}), ...(!post && filter.limit ? { limit: filter.limit } : {}) });
      const search = filter.search?.toLowerCase();
      const out: ProviderSession[] = [];
      for (const s of list) {
        const cwd = s.cwd ?? filter.cwd ?? '';
        if (allowedRoots && (!cwd || !allowedRoots.some((r) => isInside(r, cwd)))) continue;
        if (s.archived && !filter.includeArchived) continue;
        const title = (s.customTitle || s.summary || s.firstPrompt || '(sem título)').trim();
        if (search && !title.toLowerCase().includes(search)) continue;
        out.push({
          provider: 'claude', externalId: s.sessionId, cwd, title, updatedAt: s.lastModified,
          ...(s.createdAt ? { createdAt: s.createdAt } : {}), origin: 'local',
          ...(s.archived ? { archived: true } : {}), ...(s.gitBranch ? { gitBranch: s.gitBranch } : {}),
        });
        if (filter.limit && out.length >= filter.limit) break;
      }
      return out;
    },

    async getHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage> {
      assertCwd(ref.cwd);
      const pageSize = 100;
      const offset = cursor ? Math.max(0, parseInt(cursor, 10) || 0) : 0;
      const msgs = await getSessionMessages(ref.externalId, { dir: ref.cwd, limit: pageSize, offset });
      const messages = msgs.flatMap((m) => extractHistory(m));
      return { messages, ...(msgs.length === pageSize ? { nextCursor: String(offset + pageSize) } : {}) };
    },

    async start(input: StartSession): Promise<StartedSession> {
      const cwd = assertCwd(input.cwd);
      assertMode(input.mode);
      const externalId = randomUUID(); // o SDK aceita sessionId na primeira query
      freshIds.add(externalId);
      const st = stateOf(externalId, cwd);
      validateMcp(input.mcpServers);
      st.cfg = { ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}), ...(input.instructions ? { instructions: input.instructions } : {}), ...(input.model ? { model: input.model } : {}), ...(input.effort ? { effort: input.effort } : {}), ...(input.mode ? { mode: input.mode } : {}) };
      const p = await probe(cwd);
      return {
        ref: { provider: 'claude', externalId, cwd },
        options: buildOptions(p.models, st.cfg),
        commands: toCommands(p.commands, cwd),
      };
    },

    async getConfigOptions(ref?: SessionRef): Promise<ConfigOption[]> {
      const cwd = ref ? assertCwd(ref.cwd) : (allowedRoots?.[0] ?? process.cwd());
      const p = await probe(cwd);
      return buildOptions(p.models, ref ? (states.get(ref.externalId)?.cfg ?? {}) : {});
    },

    async listCommands(ref?: SessionRef): Promise<CommandInfo[]> {
      const cwd = ref ? assertCwd(ref.cwd) : (allowedRoots?.[0] ?? process.cwd());
      const p = await probe(cwd);
      return toCommands(p.commands, cwd);
    },

    async *send(ref: SessionRef, input: UserInput, turnOpts: TurnOptions, signal: AbortSignal): AsyncIterable<AgentEvent> {
      if (closed) throw coded('internal', 'adaptador encerrado');
      const cwd = assertCwd(ref.cwd);
      const st = stateOf(ref.externalId, cwd);
      if (st.abort) throw coded('provider', 'já existe um turno em andamento nesta sessão');
      const out = new AsyncQueue<AgentEvent>();
      const task = runTurn({ ...ref, cwd }, input, turnOpts, signal, out, st)
        .catch((e) => {
          const msg = e instanceof Error ? e.message : String(e);
          out.push({ type: 'error', code: (e as { code?: string }).code === 'unsupported' ? 'unsupported' : 'internal', message: short(msg, 300) });
          out.push({ type: 'turn.completed', status: 'failed', error: short(msg, 300) });
        })
        .finally(() => out.close());
      try {
        yield* out;
      } finally {
        st.abort?.abort(); // consumidor desistiu: não deixa o turno órfão
        await task;
      }
    },

    async cancel(ref: SessionRef): Promise<void> {
      const st = states.get(ref.externalId);
      if (!st) return;
      for (const p of [...st.pending.values()]) p.resolve({ decision: 'deny' });
      st.abort?.abort();
    },

    async respondApproval(ref: SessionRef, approvalId: string, decision: Decision): Promise<void> {
      const p = states.get(ref.externalId)?.pending.get(approvalId);
      if (!p) throw coded('not_found', 'aprovação inexistente ou já resolvida');
      p.resolve({ decision });
    },

    async listModels(): Promise<ModelInfo[]> {
      const cwd = allowedRoots?.[0] ?? process.cwd();
      const p = await probe(cwd);
      return p.models.map((m) => ({ id: m.value, name: m.displayName, ...(m.supportedEffortLevels ? { efforts: [...m.supportedEffortLevels] } : {}) }));
    },

    async quota(): Promise<QuotaSnapshot> {
      const windows: QuotaWindow[] = [];
      let note = 'O Claude Code não expõe % de cota; custo/uso por turno vem em eventos usage.';
      if (lastRateLimit) {
        const i = lastRateLimit.info as { status?: string; resetsAt?: number; rateLimitType?: string; utilization?: number };
        windows.push({
          label: i.rateLimitType ?? 'rate_limit',
          usedPercent: typeof i.utilization === 'number' ? (i.utilization <= 1 ? i.utilization * 100 : i.utilization) : null,
          ...(typeof i.resetsAt === 'number' ? { resetsAt: i.resetsAt * 1000 } : {}),
        });
        note += ` Último evento de rate limit do provedor: status=${i.status ?? '?'}.`;
      }
      return { provider: 'claude', source: windows.length ? 'provider' : 'unknown', measuredAt: lastRateLimit?.at ?? Date.now(), windows, note };
    },

    async shutdown(): Promise<void> {
      closed = true;
      for (const st of states.values()) {
        for (const p of [...st.pending.values()]) p.resolve({ decision: 'deny' });
        st.abort?.abort();
      }
    },
  };
  return adapter;
}
