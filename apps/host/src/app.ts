import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import type { AgentAdapter, GameModeState, ProviderId } from '../../../packages/contracts/src/index.ts';
import { loadAdapters } from './adapters.ts';
import { loadConfig, dataDir, type NexusConfig } from './config.ts';
import type { Ctx } from './ctx.ts';
import { audit, kvGet, kvSet, openDb } from './db.ts';
import { EventBus } from './events.ts';
import { loadOrchestration, loadRooms } from './extensions.ts';
import { createLogger } from './log.ts';
import { pairPage } from './pairpage.ts';
import { PairingService } from './pairing.ts';
import { registerRoutes } from './routes.ts';
import { createSessionRunner } from './runner.ts';
import { SESSION_COOKIE, isLocalDirect, parseCookies, realRoots } from './security.ts';
import { SessionManager } from './sessions.ts';
import { serveStatic } from './staticfiles.ts';
import { telemetry } from './telemetry.ts';
import { registerWs } from './ws.ts';
import { DelegationTokens } from './delegation.ts';
import { AccountService, type AdapterFactory } from './accounts.ts';
import { discoverMemorySpec, loadPolicy, type MemoryInfo } from './policy.ts';
import { HttpError, errMsg, type Logger } from './util.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

export type HostOptions = {
  dataDir?: string;
  config?: Partial<NexusConfig>;
  /** Injeta adaptadores (testes). Se ausente, carrega os pacotes reais. */
  adapters?: Map<ProviderId, AgentAdapter>;
  skipPlugins?: boolean;
  distDir?: string;
  consoleLog?: boolean;
  pairing?: ConstructorParameters<typeof PairingService>[1];
  logger?: Logger;
  /** Testes: substitui a descoberta do MCP memoria_ia. */
  memoryInfo?: () => MemoryInfo;
  /** Carregar @nexus/rooms (padrão: igual a !skipPlugins). */
  rooms?: boolean;
  /** Testes: fábrica de adaptadores por conta. */
  accountFactory?: AdapterFactory;
};

export type Host = {
  app: FastifyInstance;
  ctx: Ctx;
  listen(): Promise<void>;
  close(): Promise<void>;
};

const DEFAULT_GAME: GameModeState = {
  enabled: false, auto: false, detectedGame: null,
  limits: { maxConcurrentTurns: 2, pauseBuilds: true, lowerChildPriority: true },
};

const PUBLIC_PATHS = new Set(['/v1/health', '/v1/pairing/redeem']);
const LOCAL_ONLY = (p: string) => p === '/pair' || p === '/v1/pairing/start' || p === '/v1/pairing/pending' || p.startsWith('/v1/pairing/requests/') || p.startsWith('/v1/pairing/devices') || p.startsWith('/v1/internal/');

export async function createHost(opts: HostOptions = {}): Promise<Host> {
  const dir = opts.dataDir ?? dataDir();
  mkdirSync(dir, { recursive: true });
  const config = loadConfig(dir, opts.config);
  const log = opts.logger ?? createLogger(dir, { maxBytes: config.logMaxBytes, keep: config.logKeepFiles, console: opts.consoleLog });
  const db = openDb(join(dir, 'nexus.db'));
  const bus = new EventBus(db, config.eventRetention);
  const pairing = new PairingService(db, opts.pairing);
  const roots = () => realRoots(config.allowedRoots);

  let adapters: Map<ProviderId, AgentAdapter>;
  let reasons = new Map<ProviderId, string>();
  if (opts.adapters) adapters = opts.adapters;
  else {
    const reg = await loadAdapters({ allowFullAccess: config.fullAccess, allowedRoots: roots(), approvalTimeoutMs: config.approvalTimeoutMs, log: (l, m, x) => log[l](m, x) }, log);
    adapters = reg.adapters;
    reasons = reg.reasons;
  }

  const orchestration: Ctx['orchestration'] = { instance: null };
  const sessions = new SessionManager({ db, bus, adapters, config, log, roots, ext: () => orchestration.instance });
  sessions.recover();
  const accounts = new AccountService({
    db, dir, bus, log, defaults: adapters, factory: opts.accountFactory,
    baseOpts: { allowFullAccess: config.fullAccess, allowedRoots: roots(), approvalTimeoutMs: config.approvalTimeoutMs, log: (l, m, x) => log[l](m, x) },
  });
  await accounts.init();
  sessions.accounts = accounts;

  // ---- modo jogo (estado do host; o plugin pode sobrepor) ----
  const gameMode = (): GameModeState => {
    const fromPlugin = orchestration.instance?.gameMode?.getState();
    if (fromPlugin) return fromPlugin;
    const raw = kvGet(db, 'gamemode');
    return raw ? { ...DEFAULT_GAME, ...JSON.parse(raw) } : DEFAULT_GAME;
  };
  const setGameMode: Ctx['setGameMode'] = (patch) => {
    const cur = gameMode();
    const next: GameModeState = {
      ...cur, ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}), ...(patch.auto !== undefined ? { auto: patch.auto } : {}),
      limits: { ...cur.limits, ...(patch.limits ?? {}) },
    };
    kvSet(db, 'gamemode', JSON.stringify(next));
    sessions.pump();
    return next;
  };

  // ---- URL pública para o QR ----
  let baseCache: { at: number; v: string } | null = null;
  const publicBase = async (): Promise<string> => {
    if (config.publicUrl) return config.publicUrl.replace(/\/+$/, '');
    if (baseCache && Date.now() - baseCache.at < 60_000) return baseCache.v;
    const v = await new Promise<string>((res) => {
      execFile('tailscale', ['status', '--json'], { timeout: 3000, windowsHide: true }, (err, out) => {
        if (!err) {
          try {
            const dns = (JSON.parse(String(out)) as { Self?: { DNSName?: string } }).Self?.DNSName;
            if (dns) return res(`https://${dns.replace(/\.$/, '')}`);
          } catch { /* cai no fallback */ }
        }
        res(`http://127.0.0.1:${config.port}`);
      });
    });
    baseCache = { at: Date.now(), v };
    return v;
  };

  const delegation = new DelegationTokens();
  const policy = () => loadPolicy(db);
  let memCache: { at: number; v: MemoryInfo } | null = null;
  const memory = (): MemoryInfo => {
    if (opts.memoryInfo) return opts.memoryInfo();
    if (!memCache || Date.now() - memCache.at > 60_000) memCache = { at: Date.now(), v: discoverMemorySpec() };
    return memCache.v;
  };
  const mcpScript = resolve(HERE, '..', 'mcp', 'nexus-agents.mjs');
  sessions.policy = policy;
  sessions.memorySpec = () => memory().spec;
  sessions.tokens = delegation;
  sessions.agentsSpec = (token) => ({
    name: 'nexus_agents', command: process.execPath, args: [mcpScript],
    env: { NEXUS_URL: `http://127.0.0.1:${(app.server.address() as { port?: number } | null)?.port ?? config.port}`, NEXUS_TOKEN: token },
  });
  const registered = new Set<string>();
  const ctx: Ctx = {
    dir, distDir: opts.distDir ?? resolve(HERE, '..', '..', 'mobile-web', 'dist'), config, db, bus, log, pairing, sessions, adapters, reasons,
    orchestration, roots, registered, policy, memory, delegation, accounts, runner: undefined as never, rooms: { engine: null }, gameMode, setGameMode, publicBase,
    dropDevice: () => undefined, wsCount: () => 0,
  };

  // ---- Fastify ----
  const app = Fastify({ logger: false, bodyLimit: 30 * 1024 * 1024, trustProxy: false });
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const s = String(body);
    if (s.trim() === '') return done(null, {});
    try { done(null, JSON.parse(s)); } catch { done(new HttpError(400, 'bad_json', 'JSON inválido.') as unknown as Error, undefined); }
  });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  app.decorateRequest('device', null);

  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', ...config.allowedHosts.map((h) => h.toLowerCase())]);
  const hostOk = (h: string | undefined): boolean => {
    if (!h) return false;
    const name = (h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0]!).toLowerCase();
    return allowedHosts.has(name) || name.endsWith('.ts.net');
  };

  app.addHook('onRequest', async (req: FastifyRequest, reply) => {
    const path = req.url.split('?')[0]!;
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    if (!hostOk(req.headers.host)) throw new HttpError(421, 'bad_host', 'Host não permitido.');

    if (LOCAL_ONLY(path)) {
      if (!isLocalDirect(req)) throw new HttpError(403, 'local_only', 'Disponível somente no próprio PC (loopback).');
      const origin = req.headers.origin;
      if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) throw new HttpError(403, 'bad_origin', 'Origem não permitida.');
    }
    if (!path.startsWith('/v1/')) return; // /pair e PWA estático

    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (mutating) {
      const c = req.headers['x-nexus-client'];
      if (c !== 'pwa' && c !== 'local') throw new HttpError(403, 'csrf', 'Header X-Nexus-Client ausente.');
    }
    if (PUBLIC_PATHS.has(path) || path.startsWith('/v1/pairing/status/')) return;
    if (LOCAL_ONLY(path)) return; // acesso local direto já validado

    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const device = token ? pairing.authenticate(token) : null;
    if (!device) throw new HttpError(401, 'unauthorized', 'Dispositivo não pareado ou revogado.');
    (req as FastifyRequest & { device: unknown }).device = { id: device.id, name: device.name };
  });

  app.addHook('onResponse', async (req, reply) => {
    const path = req.url.split('?')[0]!;
    if (path.startsWith('/v1/') && path !== '/v1/health') log.debug(`${req.method} ${path} ${reply.statusCode}`);
  });

  app.addHook('onResponse', async (req, reply) => {
    const path = req.url.split('?')[0]!;
    if (path.startsWith('/v1/rooms') && req.method !== 'GET' && reply.statusCode < 300) {
      const d = (req as unknown as { device?: { id: string } }).device;
      audit(db, `room.${req.method.toLowerCase()}`, d?.id ?? null, { path });
    }
  });
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    if (err instanceof ZodError) return reply.code(400).send({ error: { code: 'bad_request', message: err.issues.map((i) => i.message).join('; ') } });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: { code: (err as { code?: string }).code ?? 'bad_request', message: err.message } });
    log.error(`erro em ${req.method} ${req.url.split('?')[0]}`, { e: errMsg(err) });
    return reply.code(500).send({ error: { code: 'internal', message: 'Erro interno.' } });
  });

  const staticHandler = serveStatic(ctx.distDir);
  app.setNotFoundHandler((req, reply) => staticHandler(req, reply));

  app.get('/pair', async (_req, reply) => {
    const nonce = randomBytes(16).toString('base64');
    reply.header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    reply.header('Cache-Control', 'no-store');
    return reply.type('text/html; charset=utf-8').send(pairPage(nonce));
  });

  // ---- WS + rotas ----
  const ws = registerWs(app, ctx);
  ctx.wsCount = ws.count;
  ctx.dropDevice = (id) => {
    for (const s of ws.sockets.get(id) ?? []) { try { s.close(4401, 'revogado'); } catch { /* ignora */ } }
    ws.sockets.delete(id);
  };

  // ---- orquestrador (import dinâmico tolerante) ----
  const runner = createSessionRunner(sessions);
  ctx.runner = runner;
  app.addHook('onRoute', (r) => {
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) registered.add(`${m} ${r.url}`);
  });
  // /v1/quotas do orquestrador (se houver) ganha um snapshot por conta extra.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method !== 'GET' || req.url.split('?')[0] !== '/v1/quotas' || reply.statusCode !== 200 || typeof payload !== 'string') return payload;
    try {
      const base = JSON.parse(payload) as import('../../../packages/contracts/src/index.ts').QuotaSnapshot[];
      if (base.some((q) => q.accountLabel !== undefined)) return payload; // já veio por conta (rota do próprio host)
      return JSON.stringify(await accounts.quotas(base, req.url.includes('refresh=1')));
    } catch { return payload; }
  });
  if (!opts.skipPlugins) {
    const res = await loadOrchestration(app, {
      db, adapters, runner,
      emit: (e) => bus.emit(e.event, { sessionId: e.sessionId, taskId: e.taskId, runId: e.runId }),
      projectPath: (id) => {
        const r = db.prepare('SELECT path FROM projects WHERE id=?').get(id) as { path: string } | undefined;
        return r?.path ?? null;
      },
      getRunningTurns: () => sessions.runningCount(),
    }, log);
    orchestration.instance = res.instance;
    if (res.reason) orchestration.reason = res.reason;
    if (res.instance) log.info('orquestrador carregado', { rotas: registered.size });
  }
  if (opts.rooms ?? !opts.skipPlugins) {
    const roomRunner = {
      runStream: (a: Parameters<typeof sessions.runStream>[0]) => sessions.runStream(a),
    };
    bus.resolveRoom = (sid) => sessions.roomOfSession(sid);
    const res = await loadRooms(app, {
      db, runner: roomRunner, emit: (i) => bus.emit(i.event, { roomId: i.roomId }),
      quotas: orchestration.instance?.quotas,
      resolveProject: (id) => (db.prepare('SELECT path FROM projects WHERE id=?').get(id) as { path: string } | undefined)?.path ?? null,
    }, log);
    ctx.rooms.engine = res.engine;
    if (res.reason) ctx.rooms.reason = res.reason;
    sessions.roomInfo = (roomId, participantId) => {
      const room = res.engine?.getRoom?.(roomId);
      if (!room) return null;
      const p = room.participants.find((x: { id: string }) => x.id === participantId);
      return { name: p?.name, approval: room.settings.approval ?? null };
    };
    if (res.engine) {
      sessions.roomWaiting = (rid, w) => res.engine.setWaitingApproval(rid, w);
      log.info('salas carregadas');
    }
  } else {
    bus.resolveRoom = (sid) => sessions.roomOfSession(sid);
  }
  registerRoutes(app, ctx, { dropDevice: (id) => ctx.dropDevice(id) });

  // ---- telemetria periódica ----
  const telTimer = setInterval(() => {
    if (ws.count() > 0 && !orchestration.instance?.publishesTelemetry) bus.emit({ type: 'host.telemetry', telemetry: telemetry(gameMode()) });
  }, 15_000);
  telTimer.unref();

  const syncTimer = setInterval(() => { void sessions.sync({ background: true }).catch(() => undefined); }, 120_000);
  syncTimer.unref();

  let closed = false;
  return {
    app, ctx,
    async listen() {
      await app.listen({ port: config.port, host: config.bind });
      log.info(`host ouvindo em http://${config.bind}:${config.port}`);
      void sessions.sync().catch(() => undefined);
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(telTimer);
      clearInterval(syncTimer);
      try { await orchestration.instance?.shutdown?.(); } catch { /* ignora */ }
      await sessions.shutdown().catch(() => undefined);
      await accounts.shutdown().catch(() => undefined);
      for (const set of ws.sockets.values()) for (const s of set) { try { s.close(1001, 'host encerrando'); } catch { /* ignora */ } }
      await app.close().catch(() => undefined);
      try { db.close(); } catch { /* ignora */ }
      log.info('host encerrado');
    },
  };
}
