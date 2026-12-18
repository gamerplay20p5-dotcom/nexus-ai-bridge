// Teste REAL do modo compare: mesmo briefing em Codex, Claude e Antigravity (SOMENTE leitura) no workspace de teste.
// Uso: node test/live-compare.ts   (adaptadores são importados dinamicamente; os que não existirem são pulados)
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { AgentAdapter, AgentEvent, ConfigOption, ProviderId, SessionRunner, TaskResult } from '@nexus/contracts';
import { createTeamEngine, createQuotaService } from '../src/index.ts';

const WS = homedir() + '\\NexusTestWorkspace';
if (!existsSync(WS)) { console.error('workspace de teste inexistente'); process.exit(2); }
const BRIEFING = 'Explique em 2 linhas o que soma.js faz';

const adapters = new Map<ProviderId, AgentAdapter>();
for (const p of ['codex', 'claude', 'antigravity'] as ProviderId[]) {
  try {
    const mod = await import(`../../adapters/${p}/src/index.ts`);
    adapters.set(p, mod.createAdapter({ allowedRoots: [WS], approvalTimeoutMs: 30_000 }));
    console.log(`adaptador ${p}: carregado`);
  } catch (e: any) { console.log(`adaptador ${p}: PULADO (${String(e?.message ?? e).slice(0, 120)})`); }
}
if (!adapters.size) { console.log('nenhum adaptador disponível'); process.exit(0); }

const pick = (opts: ConfigOption[], cat: ConfigOption['category'], prefs: string[]) => {
  const o = opts.find((x) => x.category === cat); if (!o) return undefined;
  for (const p of prefs) { const hit = o.options.find((v) => v.value.toLowerCase() === p); if (hit) return hit.value; }
  return undefined;
};

/** Executor mínimo para o teste: sessão nova + um turno, aprovações SEMPRE negadas, modo somente leitura quando exposto. */
const runner: SessionRunner = {
  async runTurn(args): Promise<TaskResult> {
    const a = adapters.get(args.provider)!;
    try {
      const opts = await a.getConfigOptions().catch(() => []);
      const options = { ...args.options };
      if (args.readOnly && !options.mode) options.mode = pick(opts, 'mode', ['plan', 'read-only', ':read-only', 'readonly']);
      options.effort ??= pick(opts, 'effort', ['low', 'minimal']);
      const started = await a.start({ cwd: args.cwd, title: args.title, ...options });
      args.onSession?.(`${started.ref.provider}:${started.ref.externalId}`);
      let text = ''; let status = 'failed'; let error: string | undefined;
      for await (const ev of a.send(started.ref, { text: args.prompt }, options, args.signal) as AsyncIterable<AgentEvent>) {
        if (ev.type === 'message.completed') text = text ? `${text}\n${ev.text}` : ev.text;
        else if (ev.type === 'approval.requested') await a.respondApproval(started.ref, ev.request.approvalId, 'deny');
        else if (ev.type === 'turn.completed') { status = ev.status; error = ev.error; }
        else if (ev.type === 'error') error = ev.message;
      }
      return { ok: status === 'completed', text, error: status === 'completed' ? undefined : error ?? status };
    } catch (e: any) { return { ok: false, text: '', error: String(e?.message ?? e) }; }
  },
};

const db = new DatabaseSync(':memory:');
const engine = createTeamEngine({ db, runner, emit: () => {}, availableProviders: () => new Set(adapters.keys()) });
// um papel de pesquisa por provedor disponível (compare usa um agente por papel)
const roles = [...adapters.keys()].map((p) => ({ id: `cmp-${p}`, name: p, provider: p, permissions: 'read' as const }));
engine.setRoles(roles);

console.log(`\n== compare: "${BRIEFING}" em ${roles.map((r) => r.provider).join(', ')}`);
const t0 = Date.now();
const run = await engine.createRun({ projectId: 'live', projectPath: WS, title: 'live compare', goal: BRIEFING, mode: 'compare', roles: roles.map((r) => r.id), limits: { maxConcurrentTasks: 3, taskTimeoutMs: 4 * 60_000 } });
await engine.settle();
const done = engine.getRun(run.id)!;
let failures = 0;
for (const t of done.tasks) {
  const r = done.results[t.id];
  console.log(`\n-- ${t.provider}: ${t.state} (tentativa ${t.attempt}, sessão ${t.sessionId ?? '-'})`);
  console.log(r?.text ? r.text.trim() : `(sem texto) ${r?.error ?? ''}`);
  if (t.state !== 'completed' || !r?.text?.trim()) failures++;
}
console.log(`\nestado final: ${done.state} em ${((Date.now() - t0) / 1000).toFixed(1)}s`);

console.log('\n== cotas (real)');
const quotas = await createQuotaService(adapters).get(true);
for (const q of quotas) console.log(`  ${q.provider}: source=${q.source} plan=${q.plan ?? '-'} windows=${JSON.stringify(q.windows)}${q.alert ? ` ALERTA=${q.alert.level}` : ''}${q.note ? ` nota="${q.note}"` : ''}`);

await Promise.all([...adapters.values()].map((a) => a.shutdown().catch(() => {})));
console.log(failures ? `\nFALHAS: ${failures}` : '\nOK');
process.exit(failures ? 1 : 0);
