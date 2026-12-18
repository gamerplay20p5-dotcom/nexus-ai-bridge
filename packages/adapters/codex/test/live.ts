// Teste REAL do adaptador Codex (sem mocks). Uso: node test/live.ts
// Opera SOMENTE em ~\NexusTestWorkspace. Consome pouca cota (modelo mais barato, esforço baixo).
import { homedir } from 'node:os';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAdapter, AgentEvent, SessionRef } from '@nexus/contracts';
import { createAdapter } from '../src/index.ts';

const WS = homedir() + '\\NexusTestWorkspace';
if (!existsSync(WS)) { console.error('workspace de teste inexistente'); process.exit(2); }

let failures = 0;
const ok = (name: string, cond: unknown, extra = '') => {
  if (cond) console.log(`  OK   ${name}${extra ? ' - ' + extra : ''}`);
  else { failures++; console.log(`  FAIL ${name}${extra ? ' - ' + extra : ''}`); }
};

const adapter: AgentAdapter = createAdapter({ allowedRoots: [WS], approvalTimeoutMs: 60_000 });

async function runTurn(ref: SessionRef, text: string, opts: Parameters<AgentAdapter['send']>[2], onEvent?: (e: AgentEvent, ac: AbortController) => void) {
  const ac = new AbortController();
  const events: AgentEvent[] = [];
  const timeout = setTimeout(() => ac.abort(), 180_000);
  for await (const ev of adapter.send(ref, { text }, opts, ac.signal)) {
    events.push(ev);
    onEvent?.(ev, ac);
  }
  clearTimeout(timeout);
  return events;
}
const types = (evs: AgentEvent[]) => evs.map((e) => e.type);
const finalText = (evs: AgentEvent[]) => evs.filter((e) => e.type === 'message.completed').map((e: any) => e.text).join('\n');

try {
  console.log('== detect');
  const st = await adapter.detect();
  console.log('  ', JSON.stringify({ installed: st.installed, version: st.version, loggedIn: st.loggedIn, note: st.note }));
  ok('instalado', st.installed);
  ok('logado', st.loggedIn === true);

  console.log('== modelos / opções / comandos');
  const models = await adapter.listModels();
  ok('listModels', models.length > 0, models.map((m) => m.id).join(', '));
  const cheap = models.find((m) => /mini|spark|nano|luma/i.test(m.id)) ?? models[models.length - 1];
  const effort = cheap.efforts?.includes('low') ? 'low' : cheap.efforts?.[0];
  console.log(`   modelo de teste: ${cheap.id} / esforço ${effort}`);
  const opts0 = await adapter.getConfigOptions();
  ok('getConfigOptions (model/effort/mode)', ['model', 'effort', 'mode'].every((id) => opts0.some((o) => o.id === id)));
  ok("modo 'full-access' NÃO oferecido por padrão", !opts0.find((o) => o.id === 'mode')!.options.some((o) => o.value === 'full-access'));
  const cmds = await adapter.listCommands({ provider: 'codex', externalId: 'x', cwd: WS });
  ok('listCommands (builtin+skills)', cmds.some((c) => c.name === 'compact') && cmds.some((c) => c.name === 'review'), `${cmds.length} comandos, ${cmds.filter((c) => c.source === 'skill').length} skills`);

  console.log('== listSessions');
  const sess = await adapter.listSessions({ limit: 5 });
  ok('listSessions', sess.length > 0, `${sess.length} sessões`);
  ok('origin local', sess.every((s) => s.origin === 'local'));

  console.log('== segurança de cwd');
  let rejected = false;
  try { await adapter.start({ cwd: 'C:\\Windows' }); } catch { rejected = true; }
  ok('start fora de allowedRoots é recusado', rejected);
  rejected = false;
  try { await adapter.start({ cwd: WS, mode: 'full-access' }); } catch { rejected = true; }
  ok("modo 'full-access' recusado sem opt-in", rejected);

  console.log('== start (read-only) + PONG');
  const started = await adapter.start({ cwd: WS, mode: 'read-only', model: cheap.id, effort, title: 'nexus-live-test' });
  const ref = started.ref;
  ok('start devolve ref/options/commands', ref.externalId && started.options.length === 3 && started.commands.length > 0);
  let evs = await runTurn(ref, 'Responda apenas com a palavra PONG', { effort });
  console.log('   eventos:', types(evs).join(' '));
  ok('turn.started', types(evs).includes('turn.started'));
  ok('message.delta', types(evs).includes('message.delta'));
  ok('message.completed contém PONG', /PONG/i.test(finalText(evs)), JSON.stringify(finalText(evs)));
  ok('turn.completed (completed)', (evs.at(-1) as any)?.type === 'turn.completed' && (evs.at(-1) as any).status === 'completed');
  ok('usage emitido', types(evs).includes('usage'));

  console.log('== segunda mensagem na mesma sessão');
  evs = await runTurn(ref, 'Qual foi a palavra que você respondeu antes? Responda só com ela.', { effort });
  ok('continuação lembra PONG', /PONG/i.test(finalText(evs)), JSON.stringify(finalText(evs)));

  console.log('== getHistory');
  const hist = await adapter.getHistory(ref);
  ok('histórico com user+assistant', hist.messages.some((m) => m.role === 'user') && hist.messages.some((m) => m.role === 'assistant'), `${hist.messages.length} msgs`);
  ok('histórico sem raciocínio', hist.messages.every((m) => m.role !== 'system' && !/reasoning/i.test(m.id)));
  const listed = await adapter.listSessions({ cwd: WS, limit: 10 });
  ok('sessão criada aparece em listSessions(cwd)', listed.some((s) => s.externalId === ref.externalId));

  console.log('== retomada após reiniciar o app-server (thread/resume)');
  await adapter.shutdown();
  evs = await runTurn(ref, 'Responda apenas com a palavra OK2', { effort, mode: 'read-only' });
  ok('resume após restart', /OK2/i.test(finalText(evs)), JSON.stringify(finalText(evs)));

  console.log('== aprovação: ALLOW (modo workspace)');
  const target = join(WS, 'aprovado.txt');
  rmSync(target, { force: true });
  const ref2 = (await adapter.start({ cwd: WS, mode: 'workspace', model: cheap.id, effort })).ref;
  let sawReq = false;
  evs = await runTurn(ref2, 'Crie o arquivo aprovado.txt na pasta atual contendo exatamente a palavra sim. Use um comando de shell ou apply_patch. Não faça mais nada.', { effort }, (e) => {
    if (e.type === 'approval.requested') {
      sawReq = true;
      console.log(`   approval.requested: ${e.request.kind} | ${e.request.detail.slice(0, 80)}`);
      void adapter.respondApproval(ref2, e.request.approvalId, 'allow');
    }
  });
  console.log('   eventos:', types(evs).join(' '), '| tools:', (evs.filter((e) => e.type === 'tool.started') as any[]).map((t) => `${t.name}(${String(t.summary ?? '').slice(0, 60)})`).join(', '));
  ok('approval.requested emitido', sawReq);
  ok('approval.resolved allow', evs.some((e) => e.type === 'approval.resolved' && e.decision === 'allow'));
  ok('aprovado.txt foi criado', existsSync(target));
  ok('turno terminou', (evs.at(-1) as any)?.type === 'turn.completed');
  rmSync(target, { force: true });

  console.log('== aprovação: DENY');
  const ref3 = (await adapter.start({ cwd: WS, mode: 'workspace', model: cheap.id, effort })).ref;
  sawReq = false;
  evs = await runTurn(ref3, 'Crie o arquivo aprovado.txt na pasta atual contendo exatamente a palavra sim. Use um comando de shell ou apply_patch. Se for negado, apenas informe e pare.', { effort }, (e) => {
    if (e.type === 'approval.requested') { sawReq = true; void adapter.respondApproval(ref3, e.request.approvalId, 'deny'); }
  });
  console.log('   eventos:', types(evs).join(' '));
  ok('approval.requested emitido', sawReq);
  ok('approval.resolved deny', evs.some((e) => e.type === 'approval.resolved' && e.decision === 'deny'));
  ok('aprovado.txt NÃO existe', !existsSync(target));
  rmSync(target, { force: true });

  console.log('== cancel durante turno longo');
  const ref4 = (await adapter.start({ cwd: WS, mode: 'read-only', model: cheap.id, effort })).ref;
  let cancelled = false;
  const t0 = Date.now();
  evs = await runTurn(ref4, 'Escreva uma história muito longa, com no mínimo 3000 palavras, sobre um dragão. Não use ferramentas.', { effort }, (e) => {
    if (!cancelled && (e.type === 'message.delta' || e.type === 'turn.started')) {
      cancelled = true;
      setTimeout(() => void adapter.cancel(ref4), e.type === 'turn.started' ? 4000 : 0);
    }
  });
  const last = evs.at(-1) as any;
  console.log(`   eventos (resumo): ${[...new Set(types(evs))].join(' ')} | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  ok('turn.completed interrupted', last?.type === 'turn.completed' && last.status === 'interrupted', last?.status);

  console.log('== cancel via AbortSignal');
  const ref5 = (await adapter.start({ cwd: WS, mode: 'read-only', model: cheap.id, effort })).ref;
  evs = await runTurn(ref5, 'Escreva uma história muito longa, com no mínimo 3000 palavras, sobre um robô. Não use ferramentas.', { effort }, (e, ac) => {
    if (e.type === 'message.delta' && !ac.signal.aborted) ac.abort();
  });
  const last5 = evs.at(-1) as any;
  ok('abort => interrupted', last5?.type === 'turn.completed' && last5.status === 'interrupted', last5?.status);

  console.log('== /compact');
  evs = await runTurn(ref, '/compact', { effort });
  console.log('   eventos:', types(evs).join(' '));
  ok('/compact termina com turn.completed', (evs.at(-1) as any)?.type === 'turn.completed', (evs.at(-1) as any)?.status);

  console.log('== MCP injetado: memoria_ia (real)');
  const MEM = { name: 'memoria_ia', command: process.env.NEXUS_TEST_MCP_PYTHON ?? 'python', args: (process.env.NEXUS_TEST_MCP_SCRIPT ? ['-X', 'utf8', process.env.NEXUS_TEST_MCP_SCRIPT, 'mcp'] : ['-c', 'print("no NEXUS_TEST_MCP_SCRIPT set")']) };
  const otherApprovals: string[] = [];
  const autoAllow = (r: SessionRef) => (e: AgentEvent) => {
    if (e.type === 'approval.requested') {
      if (e.request.kind === 'other') otherApprovals.push(e.request.detail.slice(0, 100));
      void adapter.respondApproval(r, e.request.approvalId, 'allow');
    }
  };
  const refM = (await adapter.start({ cwd: WS, mode: 'read-only', model: cheap.id, effort, mcpServers: [MEM], instructions: 'Quando pedirem para usar uma ferramenta, use-a de fato.' })).ref;
  evs = await runTurn(refM, 'Use a ferramenta buscar do memoria_ia com a palavra nexus e responda só quantos resultados vieram.', { effort, mcpServers: [MEM] }, autoAllow(refM));
  console.log('   eventos:', [...new Set(types(evs))].join(' '), JSON.stringify(evs.filter((e) => e.type === 'error')));
  const ts = evs.filter((e) => e.type === 'tool.started') as any[];
  const tc = evs.filter((e) => e.type === 'tool.completed') as any[];
  console.log('   tools:', ts.map((t) => t.name).join(', '), '| texto:', JSON.stringify(finalText(evs).slice(0, 120)));
  ok('tool.started da chamada MCP memoria_ia', ts.some((t) => /memoria_ia/.test(t.name)));
  ok('tool.completed ok', tc.some((t) => t.status === 'ok'));

  console.log('== MCP injetado: servidor arbitrário (echo) via start()');
  const ECHO = { name: 'nexus_echo', command: 'node', args: [join(import.meta.dirname, 'echo-mcp.mjs')] };
  const refE = (await adapter.start({ cwd: WS, mode: 'read-only', model: cheap.id, effort, mcpServers: [ECHO] })).ref;
  evs = await runTurn(refE, 'Chame a ferramenta echo do servidor nexus_echo com text=zebra42 e responda apenas com o texto que ela retornou.', { effort }, autoAllow(refE));
  console.log('   tools:', (evs.filter((e) => e.type === 'tool.started') as any[]).map((t) => t.name).join(', '), '| texto:', JSON.stringify(finalText(evs).slice(0, 120)));
  ok('echo MCP chamado (tool.started nexus_echo)', evs.some((e) => e.type === 'tool.started' && /nexus_echo/.test((e as any).name)));
  ok('resposta contém ECHO:zebra42', /ECHO:zebra42/.test(finalText(evs)));

  console.log('== MCP anexado em send() a sessão já existente (resume com config)');
  const ECHO2 = { name: 'nexus_echo2', command: 'node', args: [join(import.meta.dirname, 'echo-mcp.mjs')] };
  const refS = (await adapter.start({ cwd: WS, mode: 'read-only', model: cheap.id, effort })).ref;
  await runTurn(refS, 'Responda apenas com a palavra A1', { effort });
  evs = await runTurn(refS, 'Chame a ferramenta echo do servidor nexus_echo2 com text=girafa7 e responda apenas com o texto que ela retornou.', { effort, mcpServers: [ECHO2] }, autoAllow(refS));
  console.log('   tools:', (evs.filter((e) => e.type === 'tool.started') as any[]).map((t) => t.name).join(', '), '| texto:', JSON.stringify(finalText(evs).slice(0, 120)));
  ok('echo2 anexado via send() foi chamado', /ECHO:girafa7/.test(finalText(evs)));
  console.log('   approvals kind=other observadas:', otherApprovals.length, otherApprovals.join(' || '));

  console.log('== validação de mcpServers');
  for (const bad of [{ name: 'x', command: 'cmd.exe', args: [] }, { name: 'x', command: 'C:\\nao\\existe.exe', args: [] }, { name: 'a b', command: 'node', args: [] }]) {
    let rej = false;
    try { await adapter.start({ cwd: WS, mcpServers: [bad] }); } catch { rej = true; }
    ok(`spec inválida recusada (${bad.command})`, rej);
  }

  console.log('== quota');
  const q = await adapter.quota();
  console.log('  ', JSON.stringify({ source: q.source, plan: q.plan, windows: q.windows.map((w) => `${w.label}=${w.usedPercent}%`) }));
  ok('quota provider com janelas 5h e 7d', q.source === 'provider' && q.windows.some((w) => w.label === '5h') && q.windows.some((w) => w.label === '7d'));
} catch (e) {
  failures++;
  console.error('EXCEÇÃO:', e);
} finally {
  await adapter.shutdown();
}
console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);
