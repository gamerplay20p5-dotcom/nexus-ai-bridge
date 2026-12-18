import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orchestrationPlugin } from '../src/plugin.ts';
import { createGameMode } from '../src/gamemode.ts';
import { fakeRunner, fakeGit, memDb } from './helpers.ts';

// App Fastify mínimo: captura rotas e hooks (o plugin real é exercitado pelo host).
function fakeApp() {
  const routes = new Map<string, (req: any, reply: any) => any>(); const hooks: Record<string, Function[]> = {};
  const add = (m: string) => (path: string, h: any) => { routes.set(`${m} ${path}`, h); };
  return {
    routes, hooks, decorated: {} as any,
    get: add('GET'), post: add('POST'), put: add('PUT'),
    addHook: (n: string, f: Function) => { (hooks[n] ??= []).push(f); },
    decorate(n: string, v: unknown) { this.decorated[n] = v; },
  };
}
function call(app: ReturnType<typeof fakeApp>, key: string, req: any = {}) {
  let status = 200; let body: any;
  const reply: any = { code(s: number) { status = s; return reply; }, send(b: any) { body = b; return reply; } };
  return Promise.resolve(app.routes.get(key)!({ params: {}, query: {}, body: undefined, ...req }, reply)).then((r) => ({ status, body: body ?? r }));
}

test('rotas do orquestrador conforme docs/api.md', async () => {
  const events: any[] = []; const fr = fakeRunner((c) => ({ ok: true, text: `ok ${c.provider}` }));
  const app = fakeApp();
  const adapters = new Map<any, any>(['codex', 'claude', 'antigravity'].map((p) => [p, { id: p, quota: async () => ({ provider: p, source: 'provider', measuredAt: 1, windows: [{ label: '5h', usedPercent: 96 }] }) }]));
  const gm = createGameMode({ listProcessNames: async () => [], listProcesses: async () => [] });
  await orchestrationPlugin(app as any, { db: memDb(), adapters, runner: fr.runner, emit: (e) => events.push(e), projectPath: (id) => (id === 'p1' ? 'C:/proj' : null), gameMode: gm, telemetryIntervalMs: 50 });
  const expected = ['GET /v1/team/roles', 'PUT /v1/team/roles', 'POST /v1/runs', 'GET /v1/runs', 'GET /v1/runs/:id', 'POST /v1/runs/:id/cancel', 'POST /v1/tasks/:id/cancel', 'POST /v1/runs/:id/approve-plan', 'GET /v1/gamemode', 'PUT /v1/gamemode', 'GET /v1/quotas'];
  for (const k of expected) assert.ok(app.routes.has(k), k);

  assert.equal((await call(app, 'GET /v1/team/roles')).body.length, 4);
  assert.equal((await call(app, 'PUT /v1/team/roles', { body: [{ id: 'x', name: 'X', provider: 'nope', permissions: 'read' }] })).status, 400);
  assert.equal((await call(app, 'POST /v1/runs', { body: { projectId: 'zz', title: 't', goal: 'g', mode: 'compare' } })).status, 404);
  assert.equal((await call(app, 'POST /v1/runs', { body: { title: 't' } })).status, 400);
  const created = await call(app, 'POST /v1/runs', { body: { projectId: 'p1', title: 't', goal: 'g', mode: 'compare' } });
  assert.equal(created.status, 200); assert.equal(created.body.tasks.length, 3);
  await new Promise((r) => setTimeout(r, 100));
  const got = await call(app, 'GET /v1/runs/:id', { params: { id: created.body.id } });
  assert.equal(got.body.state, 'completed');
  assert.equal((await call(app, 'GET /v1/runs/:id', { params: { id: 'nope' } })).status, 404);
  assert.equal((await call(app, 'GET /v1/runs')).body.length, 1);
  assert.equal((await call(app, 'POST /v1/runs/:id/approve-plan', { params: { id: 'nope' } })).status, 404);

  const gmr = await call(app, 'PUT /v1/gamemode', { body: { enabled: true, limits: { maxConcurrentTurns: 1 } } });
  assert.equal(gmr.body.enabled, true);
  assert.equal((await call(app, 'PUT /v1/gamemode', { body: { enabled: 'sim' } })).status, 400);
  const q = await call(app, 'GET /v1/quotas', { query: { refresh: '1' } });
  assert.equal(q.body.length, 3); assert.equal(q.body[0].alert.level, 'critical');

  assert.ok(events.some((e) => e.event.type === 'run.updated') && events.some((e) => e.event.type === 'task.state'));
  assert.ok(events.some((e) => e.event.type === 'quota.updated'));
  assert.ok(events.some((e) => e.event.type === 'host.telemetry'));
  for (const f of app.hooks.onClose ?? []) await f();
});
