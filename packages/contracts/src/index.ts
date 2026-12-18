// Contratos compartilhados do Nexus. SOMENTE sintaxe "erasable" (sem enum/namespace/parameter properties):
// o Node 24 executa .ts direto (type stripping). Imports relativos usam extensão .ts.

export type ProviderId = 'codex' | 'claude' | 'antigravity';
export const PROVIDERS: ProviderId[] = ['codex', 'claude', 'antigravity'];

export type Capabilities = {
  list: boolean; history: boolean; resume: boolean; liveAttach: boolean;
  approvals: boolean; cancel: boolean; steer: boolean; models: boolean;
  quota: boolean; usage: boolean; attachments: boolean; fork: boolean; commands: boolean;
};

export type ProviderStatus = {
  provider: ProviderId;
  installed: boolean;
  version?: string;
  loggedIn: boolean | 'unknown';
  capabilities: Capabilities;
  note?: string; // motivo se indisponível
};

/** Opção selecionável por sessão (formato inspirado no configOptions do ACP). */
export type ConfigOption = {
  id: string;                       // 'model' | 'effort' | 'mode' | outros
  category: 'model' | 'effort' | 'mode' | 'other';
  name: string;
  currentValue: string | null;
  options: { value: string; name: string; description?: string }[];
};

export type CommandInfo = {
  name: string;                     // sem a barra inicial
  description: string;
  hint?: string;
  source: 'builtin' | 'skill' | 'slash' | 'plugin';
};

/** Identifica uma conversa no provedor. profileId = conta (perfil) do provedor; ausente/'default' = a conta já logada no PC. */
export type SessionRef = { provider: ProviderId; externalId: string; cwd: string; profileId?: string };

/** Conta (perfil) de um provedor. Cada conta tem credenciais e histórico próprios, isolados em um diretório de perfil. */
export type AccountProfile = {
  id: string; provider: ProviderId; label: string; isDefault: boolean;
  loggedIn: boolean | 'unknown'; plan?: string; email?: string;   // email só para exibir ao próprio usuário
  /** Preenchido quando outra conta do mesmo provedor está logada com o mesmo e-mail (contas embaraçadas). */
  duplicateOf?: string;
  createdAt: number;
};
export type AccountLoginState =
  | { state: 'idle' }
  | { state: 'pending'; userCode: string; verificationUrl: string; expiresAt: number }
  | { state: 'completed' } | { state: 'failed'; error: string } | { state: 'canceled' };

export type ProviderSession = SessionRef & {
  title: string;
  updatedAt: number;                // epoch ms
  createdAt?: number;
  origin: 'local' | 'imported';
  archived?: boolean;
  gitBranch?: string;
};

export type SessionFilter = { cwd?: string; search?: string; limit?: number; includeArchived?: boolean };

/** Quem fala quando a mensagem não é do provedor dono da sessão (IA convidada). */
export type MessageSpeaker = { provider: ProviderId; profileId?: string; name: string; guest: true };
export type HistoryMessage = {
  id: string; speaker?: MessageSpeaker;
  role: 'user' | 'assistant' | 'tool' | 'system';
  text: string;                     // texto já extraído (sem raciocínio privado)
  ts?: number;
  tool?: { name: string; status?: 'running' | 'ok' | 'error'; summary?: string };
};
export type HistoryPage = { messages: HistoryMessage[]; nextCursor?: string };

export type UserInput = { text: string; images?: { mime: string; dataBase64: string }[] };

/** Overrides aplicáveis a partir deste turno. Valores vêm de ConfigOption.options[].value. */
export type TurnOptions = {
  model?: string; effort?: string; mode?: string;
  /** Servidores MCP (stdio) extras anexados a ESTE turno/sessão (memoria-ia, nexus-agents). Injetados pelo host. */
  mcpServers?: McpServerSpec[];
  /** Instruções adicionais ao sistema (anexadas, nunca substituem as do provedor). Injetadas pelo host. */
  instructions?: string;
};
export type McpServerSpec = { name: string; command: string; args: string[]; env?: Record<string, string> };

/** Nível de aprovação aplicado pelo HOST (vale para os 3 provedores). 'all' = o usuário optou por não ser perguntado. */
export type ApprovalLevel = 'ask' | 'edits' | 'all';
export type PolicySettings = {
  approval: { default: ApprovalLevel; perProvider: Partial<Record<ProviderId, ApprovalLevel>>; hardStops: boolean };
  memory: { enabled: boolean; available?: boolean; reason?: string };
  /** null = ilimitado. Único teto estrutural: maxDepth (evita recursão infinita IA→IA→IA). */
  agents: { enabled: boolean; maxDelegationsPerTurn: number | null; maxDepth: number };
};
export const DEFAULT_POLICY: PolicySettings = {
  approval: { default: 'ask', perProvider: {}, hardStops: true },
  memory: { enabled: true },
  agents: { enabled: true, maxDelegationsPerTurn: null, maxDepth: 2 },
};

export type StartSession = { cwd: string; title?: string } & TurnOptions;

export type Decision = 'allow' | 'allow_session' | 'deny';

export type ApprovalRequest = {
  approvalId: string;               // único por pedido
  kind: 'command' | 'edit' | 'network' | 'other';
  title: string;                    // ex.: "Executar comando"
  detail: string;                   // comando exato / caminho / argumentos
  cwd?: string;
  risk?: 'low' | 'medium' | 'high';
  allowSessionScope?: boolean;      // provedor aceita "permitir nesta sessão"
};

export type UsageInfo = { inputTokens?: number; outputTokens?: number; totalTokens?: number; costUsd?: number };

export type AgentEvent =
  | { type: 'turn.started'; turnId?: string }
  | { type: 'message.delta'; messageId: string; text: string }
  | { type: 'message.completed'; messageId: string; text: string }
  | { type: 'tool.started'; toolId: string; name: string; summary?: string }
  | { type: 'tool.completed'; toolId: string; status: 'ok' | 'error'; summary?: string }
  | { type: 'diff.updated'; files: { path: string; added?: number; removed?: number }[]; unifiedDiff?: string }
  | { type: 'approval.requested'; request: ApprovalRequest }
  | { type: 'approval.resolved'; approvalId: string; decision: Decision }
  | { type: 'usage'; usage: UsageInfo }
  | { type: 'config.updated'; options: ConfigOption[] }
  | { type: 'commands.updated'; commands: CommandInfo[] }
  | { type: 'session.title'; title: string }
  | { type: 'turn.completed'; status: 'completed' | 'interrupted' | 'failed'; error?: string }
  | { type: 'error'; code: 'auth' | 'rate_limit' | 'not_found' | 'unsupported' | 'provider' | 'internal'; message: string; retryAfterMs?: number };

export type QuotaWindow = { label: string; usedPercent: number | null; windowMinutes?: number; resetsAt?: number };
export type QuotaSnapshot = {
  provider: ProviderId;
  profileId?: string; accountLabel?: string;
  source: 'provider' | 'local-estimate' | 'unknown'; // nunca fabricar percentuais
  measuredAt: number;
  plan?: string;
  windows: QuotaWindow[];
  note?: string;
};

export type ModelInfo = { id: string; name: string; efforts?: string[]; hidden?: boolean };

export type StartedSession = { ref: SessionRef; options: ConfigOption[]; commands: CommandInfo[] };

/**
 * Contrato de todos os adaptadores. Regras:
 * - spawn com args (nunca shell); stdout separado de stderr; tramas limitadas; timeouts; sem logar segredos.
 * - send() é um AsyncIterable que termina com 'turn.completed' (ou 'error').
 * - Quando o provedor pede aprovação, send() emite 'approval.requested' e AGUARDA respondApproval();
 *   se não houver resposta até approvalTimeoutMs (padrão 10 min) → nega. Padrão sempre: negar.
 * - Operação sem suporte: lançar Error com code 'unsupported' (e declarar false em capabilities).
 */
export interface AgentAdapter {
  readonly id: ProviderId;
  detect(): Promise<ProviderStatus>;
  listSessions(filter?: SessionFilter): Promise<ProviderSession[]>;
  getHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage>;
  start(input: StartSession): Promise<StartedSession>;
  /** Opções/comandos disponíveis (para a sessão se ref dado, senão padrão do provedor). */
  getConfigOptions(ref?: SessionRef): Promise<ConfigOption[]>;
  listCommands(ref?: SessionRef): Promise<CommandInfo[]>;
  send(ref: SessionRef, input: UserInput, opts: TurnOptions, signal: AbortSignal): AsyncIterable<AgentEvent>;
  cancel(ref: SessionRef): Promise<void>;
  respondApproval(ref: SessionRef, approvalId: string, decision: Decision): Promise<void>;
  listModels(): Promise<ModelInfo[]>;
  quota(): Promise<QuotaSnapshot>;
  shutdown(): Promise<void>;
  /** Opcionais para multi-conta. */
  accountInfo?(): Promise<{ loggedIn: boolean | 'unknown'; plan?: string; email?: string }>;
  beginLogin?(): Promise<{ state: AccountLoginState; cancel(): void; done: Promise<AccountLoginState> }>;
  logout?(): Promise<void>;
}

/** Fábrica exportada por cada pacote adaptador: `export function createAdapter(opts): AgentAdapter` */
export type AdapterOptions = {
  /** Habilita modos de acesso total à máquina (Codex 'full-access'). O host liga por pedido do usuário; hard stops continuam valendo. */
  allowFullAccess?: boolean;
  /** Conta (perfil) que esta instância atende; o host cria uma instância por perfil. */
  profileId?: string;
  /** Variáveis de ambiente que isolam o perfil (ex.: CODEX_HOME). O adaptador as passa ao processo filho. */
  env?: Record<string, string>;
  /** Raízes permitidas; cwd fora delas deve ser recusado. */
  allowedRoots?: string[];
  approvalTimeoutMs?: number;
  log?: (level: 'debug' | 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => void;
};

// ---------- Eventos entregues ao celular (WebSocket) ----------
export type WsEvent =
  | { type: 'session.updated'; session: SessionSummary }
  | { type: 'message.delta'; messageId: string; text: string }
  | { type: 'message.completed'; messageId: string; text: string }
  | { type: 'user.message'; messageId: string; text: string; clientMessageId?: string }
  | { type: 'tool.started'; toolId: string; name: string; summary?: string }
  | { type: 'tool.completed'; toolId: string; status: 'ok' | 'error'; summary?: string }
  | { type: 'diff.updated'; files: { path: string; added?: number; removed?: number }[]; unifiedDiff?: string }
  | { type: 'approval.requested'; approval: PendingApproval }
  | { type: 'approval.resolved'; approvalId: string; decision: Decision; by: 'phone' | 'timeout' | 'system' | 'auto' }
  | { type: 'approval.auto'; title: string; detail: string; kind: ApprovalRequest['kind']; level: ApprovalLevel }
  | { type: 'turn.state'; state: 'running' | 'idle' | 'queued' | 'waiting_approval' | 'interrupted' | 'failed'; error?: string }
  | { type: 'config.updated'; options: ConfigOption[] }
  | { type: 'commands.updated'; commands: CommandInfo[] }
  | { type: 'usage'; usage: UsageInfo }
  | { type: 'quota.updated'; quota: QuotaSnapshot }
  | { type: 'host.telemetry'; telemetry: HostTelemetry }
  | { type: 'task.state'; task: TaskSummary }
  | { type: 'run.updated'; run: RunSummary }
  | { type: 'guest.turn.started'; guest: MessageSpeaker; requestId: string }
  | { type: 'guest.message.delta'; guest: MessageSpeaker; requestId: string; messageId: string; text: string }
  | { type: 'guest.message.completed'; guest: MessageSpeaker; requestId: string; messageId: string; text: string; sharedBack: boolean }
  | { type: 'guest.error'; requestId: string; code: string; message: string }
  | { type: 'account.login'; accountId: string; login: AccountLoginState }
  | { type: 'room.state'; room: RoomSummary }
  | { type: 'room.turn.started'; participantId: string; round: number }
  | { type: 'room.message.delta'; messageId: string; participantId: string; text: string }
  | { type: 'room.message.completed'; message: RoomMessage }
  | { type: 'room.limit'; participantId?: string; reason: string }
  | { type: 'error'; code: string; message: string };

/** Envelope com sequência persistida; cliente reconecta com ?after=<seq>. */
export type WsEnvelope = {
  seq: number; eventId: string; occurredAt: number;
  sessionId?: string;               // id Nexus da sessão
  taskId?: string; runId?: string; roomId?: string;
  event: WsEvent;
};

// ---------- Modelo da API REST /v1 ----------
/** ID Nexus de sessão: `${provider}:${externalId}` (opaco para o cliente). */
export type SessionSummary = {
  id: string; provider: ProviderId; profileId?: string; accountLabel?: string; title: string; projectId: string | null; cwd: string;
  updatedAt: number; state: 'idle' | 'running' | 'queued' | 'waiting_approval' | 'interrupted' | 'failed';
  origin: 'local' | 'imported'; pinned: boolean; archived: boolean; gitBranch?: string;
  lastMessagePreview?: string;
  /** Nível efetivo de aprovação desta sessão (override da sessão > provedor > padrão). */
  approval: ApprovalLevel; approvalOverride: ApprovalLevel | null;
  /** Sessão criada por delegação de outra IA (id Nexus da sessão pai). */
  delegatedFrom?: string;
  /** Contato (catálogo CONTACTS) com quem esta conversa individual acontece. */
  contactId?: string;
};

export type ProjectSummary = { id: string; name: string; path: string; gitBranch?: string; gitDirty?: boolean; addedAt: number };

export type PendingApproval = ApprovalRequest & { sessionId: string; provider: ProviderId; requestedAt: number; expiresAt: number; roomId?: string; participantName?: string };

export type HostTelemetry = { cpuPercent: number; memUsedPercent: number; gameMode: GameModeState; uptimeSec: number; platform: string };

export type GameModeState = {
  enabled: boolean; auto: boolean; detectedGame?: string | null;
  limits: { maxConcurrentTurns: number; pauseBuilds: boolean; lowerChildPriority: boolean };
};

export type TeamRole = { id: string; name: string; provider: ProviderId; model?: string; effort?: string; mode?: string; permissions: 'read' | 'write'; systemHint?: string };
export type TaskState = 'draft' | 'queued' | 'running' | 'waiting_approval' | 'rate_limited' | 'paused' | 'completed' | 'failed' | 'canceled' | 'interrupted' | 'unknown';
export type TaskSummary = { id: string; runId: string; title: string; roleId: string; provider: ProviderId; sessionId: string | null; state: TaskState; dependsOn: string[]; resultPreview?: string; attempt: number };
export type RunSummary = { id: string; title: string; projectId: string; mode: 'compare' | 'team'; state: 'running' | 'completed' | 'failed' | 'canceled' | 'waiting_approval'; createdAt: number; tasks: TaskSummary[]; limits: RunLimits };
export type RunLimits = { maxConcurrentTasks: number; maxReviewCycles: number; taskTimeoutMs: number; maxTasks: number };
export const DEFAULT_RUN_LIMITS: RunLimits = { maxConcurrentTasks: 2, maxReviewCycles: 2, taskTimeoutMs: 30 * 60_000, maxTasks: 8 };

/** Resultado de uma tarefa, entregue pelo executor ao orquestrador. */
export type TaskResult = { ok: boolean; text: string; error?: string };

/** Dependências que o host injeta no orquestrador (mantém packages/orchestrator puro e testável). */
export interface SessionRunner {
  /** Cria sessão nova no provedor e envia o prompt; devolve texto final do assistente. Aprovações seguem o fluxo normal do host. */
  runTurn(args: { provider: ProviderId; cwd: string; prompt: string; options: TurnOptions; readOnly: boolean; title: string; signal: AbortSignal; onSession?: (sessionId: string) => void }): Promise<TaskResult>;
}

// ---------- Salas (vários provedores no MESMO chat: debate / conversa entre IAs) ----------
export type RoomStyle = 'debate' | 'parallel' | 'roundrobin' | 'free';
export type RoomParticipant = {
  id: string;                         // estável dentro da sala
  provider: ProviderId; name: string; // nome de exibição (ex.: "Claude")
  model?: string; effort?: string; mode?: string;
  role?: string;                      // papel/persona curta (ex.: "crítico", "arquiteto")
  canWrite: boolean;                  // padrão false (somente leitura)
  enabled: boolean;
  maxTurns?: number | null;           // opcional (padrão: sem limite)
  profileId?: string | null;          // conta do provedor (null = conta padrão)
};
export type RoomSettings = {
  style: RoomStyle;
  /** null = sem limite. Os limites que valem de verdade são os dos planos (rate limit/cota dos provedores). */
  maxRounds: number | null;           // rodadas de debate por mensagem do usuário
  maxTotalTurns: number | null;       // turnos de IA por mensagem do usuário
  turnTimeoutMs: number;              // vigia contra travamento (sem resposta), não limite de conversa
  maxCharsPerTurn: number | null;     // pedido de concisão no prompt (null = livre)
  stopOnConsensus: boolean;           // encerra quando todos sinalizam "CONSENSO:"
  pauseBetweenRounds: boolean;        // pausa para o usuário ao fim de cada rodada
  pauseAtQuotaPercent: number;        // não chama provedor com cota >= isso (padrão 90)
  synthesizerId?: string | null;      // quem escreve a síntese final (opcional)
  approval: ApprovalLevel | null;     // override do nível de aprovação para a sala
};
export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  style: 'debate', maxRounds: null, maxTotalTurns: null, turnTimeoutMs: 45 * 60_000, maxCharsPerTurn: null,
  stopOnConsensus: true, pauseBetweenRounds: false, pauseAtQuotaPercent: 95, synthesizerId: null, approval: null,
};
export type RoomMessage = {
  id: string; roomId: string; seq: number; round: number; ts: number;
  speaker: { kind: 'user' | 'participant' | 'system'; participantId?: string; provider?: ProviderId; name?: string };
  text: string; mentions: string[];   // participantIds citados
  consensus?: boolean;
  sessionId?: string;                 // sessão Nexus oculta usada pelo participante neste turno
};
export type RoomState = 'idle' | 'running' | 'paused' | 'waiting_approval' | 'stopped' | 'limit_reached';
export type RoomUsage = { turns: number; turnsByParticipant: Record<string, number>; rounds: number; elapsedMs: number };
export type RoomSummary = {
  id: string; title: string; projectId: string | null; cwd: string; createdAt: number; updatedAt: number;
  state: RoomState; participants: RoomParticipant[]; settings: RoomSettings; usage: RoomUsage;
  currentSpeakerId?: string | null; lastMessagePreview?: string;
};

/** Execução em streaming de um turno de participante; o HOST implementa sobre o gerenciador de sessões (aprovações, fila, índice). */
export interface RoomRunner {
  runStream(args: {
    provider: ProviderId; profileId?: string | null; cwd: string; roomId: string; participantId: string;
    sessionId: string | null;           // sessão Nexus oculta a continuar (null = criar)
    title: string; prompt: string; options: TurnOptions; readOnly: boolean; signal: AbortSignal;
    onDelta: (text: string) => void; onSession: (sessionId: string) => void;
  }): Promise<TaskResult & { sessionId: string }>;
}

/** Pedido para chamar OUTRA IA dentro de uma conversa já existente (ex.: chat só com Codex, convidar Claude para opinar). */
export type AssistRequest = {
  requestId: string;                        // idempotência (UUID do cliente)
  provider: ProviderId; profileId?: string | null; model?: string; effort?: string; mode?: string;
  prompt: string;                           // o que pedir (pode citar @Nome / "revise o que o Codex fez")
  context: 'none' | 'summary' | 'recent' | 'full';   // quanto da conversa enviar à IA convidada (padrão 'recent')
  shareBack: boolean;                       // devolver a resposta dela ao chat principal como mensagem de contexto
  canWrite?: boolean;                       // padrão false (somente leitura)
};

// ---------- Contatos (modelos como "pessoas" da equipe) ----------
export type ContactTier = 'leve' | 'medio' | 'pesado';
export type Contact = {
  id: string; provider: ProviderId; model: string; name: string;
  /** Cargo curto exibido na lista, ex.: "Pesquisador". */
  title: string; tier: ContactTier;
  /** Esforço padrão (null = o modelo não aceita esforço). Todos começam no médio. */
  effort: string | null;
  /** Modo padrão do provedor com acesso total. */
  mode: string;
  /** Ensina o cargo: injetado em todo turno da conversa. */
  persona: string;
  /** Pode editar arquivos em grupos (leve = só leitura). */
  canWrite: boolean;
};
const LANG_NOTE = ' Reply in the language the user writes to you in.';
const P_PESQ = 'Role: team RESEARCHER (light tasks). You read and summarize documentation, code, and files, look things up, and answer with file paths and plain facts. Do not edit files or run commands that change anything unless explicitly asked to. Keep replies short, like a chat message.' + LANG_NOTE;
const P_PROG = 'Role: team PROGRAMMER (medium work). You implement features, fix bugs, and write tests in small, focused changes, running whatever is needed to verify them. If the task is big or ambiguous, say so and propose splitting it up. Keep replies short, like a chat message, naming the files you changed.' + LANG_NOTE;
const P_ARQ = 'Role: team ARCHITECT (heavy moments). You plan, decide trade-offs, solve hard bugs, and review your teammates\' changes. Delegate light reading/lookups to the researcher and routine implementation to the programmer when teammates are available. Be direct: decision, reason, next steps.' + LANG_NOTE;
export const CONTACTS: Contact[] = [
  { id: 'claude-haiku', provider: 'claude', model: 'haiku', name: 'Haiku', title: 'Pesquisador', tier: 'leve', effort: null, mode: 'default', persona: P_PESQ, canWrite: false },
  { id: 'claude-sonnet', provider: 'claude', model: 'sonnet', name: 'Sonnet', title: 'Programador', tier: 'medio', effort: 'medium', mode: 'default', persona: P_PROG, canWrite: true },
  { id: 'claude-opus', provider: 'claude', model: 'opus', name: 'Opus', title: 'Arquiteto', tier: 'pesado', effort: 'medium', mode: 'default', persona: P_ARQ, canWrite: true },
  { id: 'gemini-hydrogen', provider: 'antigravity', model: 'gemini-4-hydrogen', name: 'Hydrogen', title: 'Pesquisador', tier: 'leve', effort: 'medium', mode: 'default', persona: P_PESQ, canWrite: false },
  { id: 'gemini-carbon', provider: 'antigravity', model: 'gemini-4-carbon', name: 'Carbon', title: 'Programador', tier: 'medio', effort: 'medium', mode: 'default', persona: P_PROG, canWrite: true },
  { id: 'gemini-neon', provider: 'antigravity', model: 'gemini-4-neon', name: 'Neon', title: 'Arquiteto', tier: 'pesado', effort: 'medium', mode: 'default', persona: P_ARQ, canWrite: true },
  { id: 'gpt-luna', provider: 'codex', model: 'gpt-6-luna', name: 'Luna', title: 'Pesquisador', tier: 'leve', effort: 'medium', mode: 'full-access', persona: P_PESQ, canWrite: false },
  { id: 'gpt-sol', provider: 'codex', model: 'gpt-6.2-sol', name: 'Sol', title: 'Programador', tier: 'medio', effort: 'medium', mode: 'full-access', persona: P_PROG, canWrite: true },
  { id: 'gpt-astra', provider: 'codex', model: 'gpt-6.3-astra', name: 'Astra', title: 'Arquiteto', tier: 'pesado', effort: 'medium', mode: 'full-access', persona: P_ARQ, canWrite: true },
];
/** Modelos que nunca aparecem em seletores (consomem demais). */
export const HIDDEN_MODELS = ['gpt-6.2-astra'];
export const contactById = (id: string | undefined | null): Contact | undefined => CONTACTS.find((c) => c.id === id);
