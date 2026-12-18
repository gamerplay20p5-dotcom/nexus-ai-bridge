// Ponto de extensão do orquestrador (packages/orchestrator), carregado por import dinâmico tolerante:
// se o pacote não existir ou falhar, o host continua de pé e responde 501 nas rotas de equipes/runs.
//
// Contrato real (packages/orchestrator/src/plugin.ts): `orchestrationPlugin` é um plugin Fastify
//   app.register(orchestrationPlugin, deps)   // skip-override: registra /v1/team, /v1/runs, /v1/tasks, /v1/gamemode, /v1/quotas
// e publica `app.nexusOrchestrator = { engine, gameMode, quotas }`.
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { AgentAdapter, GameModeState, ProviderId, QuotaSnapshot, SessionRunner, WsEvent } from '../../../packages/contracts/src/index.ts';
import { tolerantImport } from './adapters.ts';
import { errMsg, type Logger } from './util.ts';

export type EmitInfo = { event: WsEvent; sessionId?: string; taskId?: string; runId?: string };

/** Dependências injetadas pelo host no plugin do orquestrador. */
export type OrchestrationDeps = {
  db: DatabaseSync;
  adapters: Map<ProviderId, AgentAdapter>;
  runner: SessionRunner;
  emit: (e: EmitInfo) => void;
  projectPath: (projectId: string) => string | null | undefined;
  getRunningTurns?: () => number;
};

/** Visão do host sobre o que o orquestrador oferece. */
export type OrchestrationInstance = {
  gameMode?: {
    canStartTurn(): boolean;
    getState(): GameModeState;
    concurrencyLimit?(): number;
  };
  quotas?: { get(refresh?: boolean): Promise<QuotaSnapshot[]> };
  /** Chamado pelo POST /v1/kill: cancela execuções ativas do orquestrador. */
  onKill?: () => void | Promise<void>;
  /** Verdadeiro se o plugin já publica host.telemetry (evita duplicar). */
  publishesTelemetry?: boolean;
};

export type RoomsDeps = {
  db: DatabaseSync;
  runner: unknown;
  emit: (info: { event: WsEvent; roomId?: string }) => void;
  quotas?: { get(refresh?: boolean): Promise<QuotaSnapshot[]> };
  resolveProject?: (projectId: string) => string | null | undefined;
};

/** Import dinâmico tolerante de @nexus/rooms (roomsPlugin registra /v1/rooms* e publica app.nexusRooms.engine). */
export async function loadRooms(app: FastifyInstance, deps: RoomsDeps, log: Logger): Promise<{ engine: any | null; reason?: string }> {
  try {
    const mod = await tolerantImport('@nexus/rooms', 'packages/rooms');
    if (typeof mod.roomsPlugin !== 'function') return { engine: null, reason: 'pacote não exporta roomsPlugin' };
    await app.register(mod.roomsPlugin as never, deps as never);
    await app.after();
    return { engine: (app as unknown as { nexusRooms?: { engine?: any } }).nexusRooms?.engine ?? null };
  } catch (e) {
    log.warn('salas indisponíveis', { reason: errMsg(e) });
    return { engine: null, reason: errMsg(e) };
  }
}

export async function loadOrchestration(
  app: FastifyInstance,
  deps: OrchestrationDeps,
  log: Logger,
): Promise<{ instance: OrchestrationInstance | null; reason?: string }> {
  try {
    const mod = await tolerantImport('@nexus/orchestrator', 'packages/orchestrator');
    const plugin = mod.orchestrationPlugin;
    if (typeof plugin !== 'function') return { instance: null, reason: 'pacote não exporta orchestrationPlugin' };
    await app.register(plugin as never, deps as never);
    await app.after();
    const o = (app as unknown as { nexusOrchestrator?: { engine?: any; gameMode?: any; quotas?: any } }).nexusOrchestrator;
    const gm = o?.gameMode;
    const instance: OrchestrationInstance = {
      publishesTelemetry: true,
      gameMode: gm && {
        canStartTurn: () => gm.canStartTurn().ok !== false,
        getState: () => gm.get(),
        concurrencyLimit: typeof gm.concurrencyLimit === 'function' ? () => gm.concurrencyLimit() : undefined,
      },
      quotas: o?.quotas && { get: (refresh?: boolean) => o.quotas.get(!!refresh) },
      onKill: o?.engine
        ? async () => {
            for (const r of o.engine.listRuns()) {
              if (r.state === 'running' || r.state === 'waiting_approval') { try { o.engine.cancelRun(r.id); } catch { /* já terminal */ } }
            }
          }
        : undefined,
    };
    return { instance };
  } catch (e) {
    log.warn('orquestrador indisponível', { reason: errMsg(e) });
    return { instance: null, reason: errMsg(e) };
  }
}
