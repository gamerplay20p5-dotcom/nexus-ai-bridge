import type { DatabaseSync } from 'node:sqlite';
import { PROVIDERS } from '@nexus/contracts';
import type { AgentAdapter, ProviderId, SessionRunner, TeamRole } from '@nexus/contracts';
import type { FastifyInstance } from 'fastify';
import { createGameMode } from './gamemode.ts';
import type { GameMode } from './gamemode.ts';
import { createQuotaService } from './quota.ts';
import { createTeamEngine, OrchestratorError } from './team.ts';
import type { EmitInfo } from './team.ts';
import { validatePlan } from './dag.ts';

export type OrchestrationDeps = {
  db: DatabaseSync;
  adapters: Map<ProviderId, AgentAdapter>;
  runner: SessionRunner;
  /** Publica no barramento de eventos do host (o host atribui seq/eventId/occurredAt). */
  emit: (e: EmitInfo) => void;
  /** id do projeto → caminho absoluto (ou null/undefined se não existir). */
  projectPath: (projectId: string) => string | null | undefined | Promise<string | null | undefined>;
  gameMode?: GameMode;
  /** Quantos turnos estão rodando no host (para o limite do modo jogo). */
  getRunningTurns?: () => number;
  telemetryIntervalMs?: number;
  quotaPollMs?: number;
};

function httpStatus(code: string): number {
  switch (code) {
    case 'not_found': return 404;
    case 'conflict': case 'confirmation_required': return 409;
    case 'invalid_plan': return 422;
    default: return 400;
  }
}
const bad = (reply: any, status: number, code: string, message: string, details?: string[]) =>
  reply.code(status).send({ error: { code, message, ...(details ? { details } : {}) } });

function validRole(r: any): r is TeamRole {
  return r && typeof r.id === 'string' && /^[\w.-]{1,40}$/.test(r.id) && typeof r.name === 'string' && r.name.length > 0 && r.name.length <= 80 &&
    PROVIDERS.includes(r.provider) && (r.permissions === 'read' || r.permissions === 'write') &&
    ['model', 'effort', 'mode', 'systemHint'].every((k) => r[k] === undefined || (typeof r[k] === 'string' && r[k].length <= 4000));
}

export const orchestrationPlugin = async (app: FastifyInstance, deps: OrchestrationDeps): Promise<void> => {
  const gameMode = deps.gameMode ?? createGameMode({
    getRunningTurns: deps.getRunningTurns ?? (() => engine.activeTaskCount()),
    onChange: () => { void pushTelemetry(); },
  });
  const ownGameMode = !deps.gameMode;
  const quotas = createQuotaService(deps.adapters);
  const engine = createTeamEngine({
    db: deps.db, runner: deps.runner, emit: deps.emit, gameMode,
    availableProviders: () => new Set(deps.adapters.keys()),
  });

  async function pushTelemetry() {
    try { deps.emit({ event: { type: 'host.telemetry', telemetry: await gameMode.telemetry() } }); } catch { /* ignora */ }
  }
  quotas.onUpdate((q) => deps.emit({ event: { type: 'quota.updated', quota: q } }));

  engine.start();
  if (ownGameMode) gameMode.start();
  const telTimer = setInterval(() => void pushTelemetry(), deps.telemetryIntervalMs ?? 5000); telTimer.unref?.();
  const quotaTimer = setInterval(() => void quotas.get(true).catch(() => {}), deps.quotaPollMs ?? 5 * 60_000); quotaTimer.unref?.();
  void quotas.get().catch(() => {});

  app.addHook('onClose', async () => {
    clearInterval(telTimer); clearInterval(quotaTimer); engine.stop(); if (ownGameMode) gameMode.stop();
  });
  try { app.decorate('nexusOrchestrator', { engine, gameMode, quotas }); } catch { /* já decorado */ }

  const guard = async (reply: any, fn: () => any | Promise<any>) => {
    try { return await fn(); } catch (e: any) {
      if (e instanceof OrchestratorError) return bad(reply, httpStatus(e.code), e.code, e.message, e.details);
      return bad(reply, 500, 'internal', String(e?.message ?? e).slice(0, 300));
    }
  };

  // ----- papéis -----
  app.get('/v1/team/roles', async () => engine.listRoles());
  app.put('/v1/team/roles', async (req, reply) => {
    const body = req.body as unknown;
    if (!Array.isArray(body) || body.length === 0 || body.length > 30 || !body.every(validRole)) return bad(reply, 400, 'invalid_roles', 'corpo deve ser TeamRole[] válido');
    return guard(reply, () => engine.setRoles(body as TeamRole[]));
  });

  // ----- execuções -----
  app.post('/v1/runs', async (req, reply) => {
    const b = (req.body ?? {}) as any;
    if (typeof b.projectId !== 'string' || typeof b.title !== 'string' || typeof b.goal !== 'string' || (b.mode !== 'compare' && b.mode !== 'team')) {
      return bad(reply, 400, 'invalid_request', 'projectId, title, goal e mode (compare|team) são obrigatórios');
    }
    if (b.roles !== undefined && !(Array.isArray(b.roles) && b.roles.every((x: unknown) => typeof x === 'string'))) return bad(reply, 400, 'invalid_request', 'roles deve ser string[]');
    const projectPath = await deps.projectPath(b.projectId);
    if (!projectPath) return bad(reply, 404, 'not_found', 'projeto não encontrado');
    return guard(reply, () => engine.createRun({ projectId: b.projectId, projectPath, title: b.title, goal: b.goal, mode: b.mode, roles: b.roles, limits: b.limits, clientKey: typeof b.clientRunId === 'string' ? b.clientRunId : undefined }));
  });
  app.get('/v1/runs', async () => engine.listRuns());
  app.get('/v1/runs/:id', async (req, reply) => {
    const r = engine.getRun((req.params as any).id);
    return r ?? bad(reply, 404, 'not_found', 'execução não encontrada');
  });
  app.post('/v1/runs/:id/cancel', async (req, reply) => guard(reply, () => engine.cancelRun((req.params as any).id)));
  app.post('/v1/tasks/:id/cancel', async (req, reply) => guard(reply, () => engine.cancelTask((req.params as any).id)));
  app.post('/v1/runs/:id/approve-plan', async (req, reply) =>
    guard(reply, () => engine.approvePlan((req.params as any).id, { confirmExclusive: (req.body as any)?.confirmExclusive === true })));
  // extras (ações explícitas do usuário; nunca automáticas)
  app.post('/v1/tasks/:id/retry', async (req, reply) => guard(reply, () => engine.retryTask((req.params as any).id, { confirm: (req.body as any)?.confirm === true })));
  app.post('/v1/tasks/:id/reassign', async (req, reply) => {
    const b = (req.body ?? {}) as any;
    if (typeof b.roleId !== 'string') return bad(reply, 400, 'invalid_request', 'roleId obrigatório');
    return guard(reply, () => engine.reassignTask((req.params as any).id, b.roleId, { confirm: b.confirm === true }));
  });

  // ----- modo jogo -----
  app.get('/v1/gamemode', async () => gameMode.get());
  app.put('/v1/gamemode', async (req, reply) => {
    const b = (req.body ?? {}) as any;
    if (typeof b !== 'object') return bad(reply, 400, 'invalid_request', 'corpo inválido');
    for (const k of ['enabled', 'auto']) if (b[k] !== undefined && typeof b[k] !== 'boolean') return bad(reply, 400, 'invalid_request', `${k} deve ser booleano`);
    return gameMode.set({ enabled: b.enabled, auto: b.auto, limits: b.limits && typeof b.limits === 'object' ? b.limits : undefined });
  });

  // ----- cotas -----
  app.get('/v1/quotas', async (req) => quotas.get(['1', 'true'].includes(String((req.query as any)?.refresh ?? ''))));
};

// Equivalente a fastify-plugin: decorators/hooks ficam visíveis ao pai (host).
(orchestrationPlugin as any)[Symbol.for('skip-override')] = true;

export { validatePlan };
