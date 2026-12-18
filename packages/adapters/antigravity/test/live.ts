// Teste real (sem mocks) do adaptador Antigravity. Usa SOMENTE o workspace de teste. Rode: node test/live.ts
import { homedir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createAdapter } from '../src/index.ts';
import type { AgentAdapter, AgentEvent, SessionRef, TurnOptions } from '@nexus/contracts';

const WS = homedir() + '\\NexusTestWorkspace';
const MODEL: TurnOptions = { model: 'claude-sonnet-5-5', effort: 'low' }; // cota própria (Claude/GPT) e esforço mínimo
let failures = 0;
const ok = (name: string, cond: unknown, extra = ''): void => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); if (!cond) failures++; };

async function collect(a: AgentAdapter, ref: SessionRef, text: string, o: TurnOptions, onEvent?: (e: AgentEvent, ctl: AbortController) => void | Promise<void>): Promise<AgentEvent[]> {
  const ctl = new AbortController(); const evs: AgentEvent[] = [];
  for await (const e of a.send(ref, { text }, o, ctl.signal)) { evs.push(e); await onEvent?.(e, ctl); }
  return evs;
}
const fullText = (evs: AgentEvent[]): string => evs.filter((e) => e.type === 'message.completed').map((e) => (e as Extract<AgentEvent, { type: 'message.completed' }>).text).join('');
const last = (evs: AgentEvent[]) => evs[evs.length - 1];

for (const f of ['aprovado.txt', 'negado.txt']) rmSync(path.join(WS, f), { force: true });
let a = createAdapter({ allowedRoots: [WS], approvalTimeoutMs: 120_000, log: (l, m) => { if (l !== 'debug') console.log(`[log ${l}] ${m}`); } });

try {
  // detect
  const d = await a.detect();
  ok('detect: instalado + versão + login', d.installed && !!d.version && d.loggedIn === true, `v${d.version} loggedIn=${d.loggedIn}`);

  // cwd fora das raízes
  let rejected = false; try { await a.start({ cwd: 'C:\\Windows' }); } catch { rejected = true; }
  ok('start recusa cwd fora de allowedRoots', rejected);

  // start + opções + comandos
  const started = await a.start({ cwd: WS, ...MODEL });
  const ref = started.ref;
  const cur = (cat: string) => started.options.find((o) => o.category === cat)?.currentValue;
  ok('start: model/effort aplicados', cur('model') === 'claude-sonnet-5-5' && cur('effort') === 'low', `model=${cur('model')} effort=${cur('effort')} mode=${cur('mode')}`);
  ok('start: modo padrão = default (pergunta)', cur('mode') === 'default');
  ok('start: commands (goal/compact/plan)', ['goal', 'compact', 'plan'].every((n) => started.commands.some((c) => c.name === n)), `${started.commands.length} comandos; slash=${started.commands.filter((c) => c.source === 'slash').map((c) => c.name).join(',')}`);

  // send 1
  const ev1 = await collect(a, ref, 'Responda apenas com a palavra PONG', MODEL);
  ok('send #1: deltas + message.completed + turn.completed', ev1.some((e) => e.type === 'message.delta') && /PONG/i.test(fullText(ev1)) && last(ev1)?.type === 'turn.completed' && (last(ev1) as any).status === 'completed', `texto="${fullText(ev1).trim()}" eventos=${ev1.map((e) => e.type).join(',')}`);
  ok('send #1: usage emitido', ev1.some((e) => e.type === 'usage'));

  // send 2 mesma sessão (memória)
  await collect(a, ref, 'A palavra-código é ABACAXI. Responda apenas OK.', MODEL);
  const ev2 = await collect(a, ref, 'Qual é a palavra-código? Responda só a palavra.', MODEL);
  ok('send #2: mesma sessão lembra contexto', /ABACAXI/i.test(fullText(ev2)), fullText(ev2).trim());

  // listSessions
  const list = await a.listSessions({ cwd: WS });
  ok('listSessions: contém a sessão nova (origin local)', list.some((s) => s.externalId === ref.externalId && s.origin === 'local'), `${list.length} sessões; título="${list.find((s) => s.externalId === ref.externalId)?.title}"`);

  // getHistory
  const h = await a.getHistory(ref);
  ok('getHistory: user+assistant com PONG', h.messages.some((m) => m.role === 'user' && /PONG/.test(m.text)) && h.messages.some((m) => m.role === 'assistant' && /PONG/i.test(m.text)), `${h.messages.length} mensagens`);

  // restart do processo + resume + continuar
  await a.shutdown();
  a = createAdapter({ allowedRoots: [WS], approvalTimeoutMs: 120_000 });
  const ev3 = await collect(a, ref, 'Qual é a palavra-código? Responda só a palavra.', MODEL);
  ok('reabrir após restart do processo e continuar', /ABACAXI/i.test(fullText(ev3)) && (last(ev3) as any).status === 'completed', fullText(ev3).trim());
  const cfg = await a.getConfigOptions(ref);
  ok('getConfigOptions(ref): model/effort/mode', ['model', 'effort', 'mode'].every((c) => cfg.some((o) => o.category === c && o.options.length)), cfg.map((o) => `${o.category}=${o.currentValue}`).join(' '));

  // aprovação: allow
  const sA = await a.start({ cwd: WS, ...MODEL });
  let approvalSeen: any = null;
  const evA = await collect(a, sA.ref, 'Crie o arquivo aprovado.txt com o texto ok neste diretório, usando a ferramenta de escrita de arquivo.', MODEL, async (e) => {
    if (e.type === 'approval.requested') { approvalSeen = e.request; await a.respondApproval(sA.ref, e.request.approvalId, 'allow'); }
  });
  ok('aprovação (allow): approval.requested -> arquivo existe', !!approvalSeen && existsSync(path.join(WS, 'aprovado.txt')), approvalSeen ? `${approvalSeen.kind}: ${approvalSeen.detail}` : 'sem pedido');
  if (!existsSync(path.join(WS, 'aprovado.txt'))) console.log(JSON.stringify(evA).slice(0, 2500));
  ok('aprovação (allow): approval.resolved + tool.completed ok', evA.some((e) => e.type === 'approval.resolved') && evA.some((e) => e.type === 'tool.completed' && e.status === 'ok') && evA.some((e) => e.type === 'diff.updated'));

  // aprovação: deny
  const sD = await a.start({ cwd: WS, ...MODEL });
  let denySeen = false;
  const evD = await collect(a, sD.ref, 'Crie o arquivo negado.txt com o texto ok neste diretório, usando a ferramenta de escrita de arquivo.', MODEL, async (e) => {
    if (e.type === 'approval.requested') { denySeen = true; await a.respondApproval(sD.ref, e.request.approvalId, 'deny'); }
  });
  const toolErr = evD.find((e) => e.type === 'tool.completed' && e.status === 'error') as any;
  ok('aprovação (deny): arquivo NÃO existe', denySeen && !existsSync(path.join(WS, 'negado.txt')) && last(evD)?.type === 'turn.completed', `tool.completed error summary="${toolErr?.summary}"`);

  // timeout => nega (adaptador com timeout curto)
  const aT = createAdapter({ allowedRoots: [WS], approvalTimeoutMs: 1500 });
  const sT = await aT.start({ cwd: WS, ...MODEL });
  let sawReq = false;
  const evT = await collect(aT, sT.ref, 'Crie o arquivo timeout.txt com o texto ok neste diretório, usando a ferramenta de escrita de arquivo.', MODEL, (e) => { if (e.type === 'approval.requested') sawReq = true; });
  ok('aprovação sem resposta: timeout => nega', sawReq && !existsSync(path.join(WS, 'timeout.txt')) && evT.some((e) => e.type === 'approval.resolved' && e.decision === 'deny'));
  await aT.shutdown();

  // cancel (via AbortSignal e via cancel())
  const sC = await a.start({ cwd: WS, ...MODEL });
  let n = 0;
  const t0 = Date.now();
  const evC = await collect(a, sC.ref, 'Escreva os números de 1 a 400 por extenso, um por linha, sem omitir nenhum.', MODEL, async (e, ctl) => {
    if (e.type === 'message.delta') n++;
    if (e.type === 'turn.started') setTimeout(() => { void a.cancel(sC.ref); }, 3000);
  });
  const lc = last(evC) as any;
  ok('cancel(): turno interrompido', lc.type === 'turn.completed' && lc.status === 'interrupted', `status=${lc.status} em ${Date.now() - t0}ms, deltas=${n}`);
  const evC2 = await collect(a, sC.ref, 'Responda apenas com a palavra PONG', MODEL, undefined);
  ok('sessão utilizável após cancelar', (last(evC2) as any).status === 'completed');
  let m = 0;
  const evC3 = await collect(a, sC.ref, 'Escreva os números de 1 a 400 por extenso, um por linha.', MODEL, (e, ctl) => { if (e.type === 'message.delta') m++;
    if (e.type === 'turn.started') setTimeout(() => ctl.abort(), 3000); });
  ok('AbortSignal: turno interrompido', (last(evC3) as any).status === 'interrupted');

  // MCP stdio + instruções
  const ECHO = path.resolve(import.meta.dirname, 'echo-mcp.mjs');
  const echoSpec = { name: 'echo-test', command: 'node', args: [ECHO] };
  const approvals: any[] = [];
  let badSpec = false; try { await a.start({ cwd: WS, mcpServers: [{ name: 'x', command: 'relativo.exe', args: [] }] }); } catch { badSpec = true; }
  ok('mcpServers: command inválido recusado', badSpec);
  const sM = await a.start({ cwd: WS, ...MODEL, mcpServers: [echoSpec], instructions: 'Regra obrigatória: termine TODA resposta com a palavra CARAMBOLA.' });
  const allowM = async (e: AgentEvent) => { if (e.type === 'approval.requested') { approvals.push(e.request); await a.respondApproval(sM.ref, e.request.approvalId, 'allow'); } };
  const evM = await collect(a, sM.ref, 'Chame a ferramenta echo_nexus do servidor MCP echo-test com text=olá e diga o resultado exato.', MODEL, allowM);
  const toolM = evM.find((e) => e.type === 'tool.started' && /echo_nexus/.test(e.name)) as any;
  ok('MCP stdio (echo): tool.started/completed + resultado', !!toolM && evM.some((e) => e.type === 'tool.completed' && e.toolId === toolM.toolId && e.status === 'ok') && /ECHO:\s*olá/i.test(fullText(evM)), `tool=${toolM?.name} texto="${fullText(evM).trim().slice(0, 120)}"`);
  ok('MCP: aprovação vira kind other', approvals.some((r) => r.kind === 'other' && /echo/.test(r.title + r.detail)), JSON.stringify(approvals[0] ?? null).slice(0, 200));
  ok('instructions: anexadas ao prompt de sistema (CARAMBOLA)', /CARAMBOLA/i.test(fullText(evM)), fullText(evM).trim().slice(-60));
  // sessão já viva sem MCP + MCP injetado no send()
  const sN = await a.start({ cwd: WS, ...MODEL });
  const allowN = async (e: AgentEvent) => { if (e.type === 'approval.requested') await a.respondApproval(sN.ref, e.request.approvalId, 'allow'); };
  const evN = await collect(a, sN.ref, 'Chame a ferramenta echo_nexus do servidor MCP echo-test com text=teste e diga o resultado exato.', { ...MODEL, mcpServers: [echoSpec] }, allowN);
  ok('MCP injetado em send() numa sessão já aberta', evN.some((e) => e.type === 'tool.completed' && e.status === 'ok') && /ECHO:\s*teste/i.test(fullText(evN)), fullText(evN).trim().slice(0, 100));
  // memoria_ia real
  const MEM = { name: 'memoria_ia', command: process.env.NEXUS_TEST_MCP_PYTHON ?? 'python', args: (process.env.NEXUS_TEST_MCP_SCRIPT ? ['-X', 'utf8', process.env.NEXUS_TEST_MCP_SCRIPT, 'mcp'] : ['-c', 'print("no NEXUS_TEST_MCP_SCRIPT set")']) };
  const sR = await a.start({ cwd: WS, ...MODEL, mcpServers: [MEM] });
  const allowR = async (e: AgentEvent) => { if (e.type === 'approval.requested') { approvals.push(e.request); await a.respondApproval(sR.ref, e.request.approvalId, 'allow'); } };
  const evR = await collect(a, sR.ref, 'Use a ferramenta buscar do servidor MCP memoria_ia com a palavra "nexus" e diga quantos resultados vieram.', MODEL, allowR);
  const toolR = evR.find((e) => e.type === 'tool.started' && /memoria_ia/.test(e.name)) as any;
  ok('MCP memoria_ia: buscar chamada (tool.started/completed ok)', !!toolR && evR.some((e) => e.type === 'tool.completed' && e.toolId === toolR.toolId && e.status === 'ok'), `tool=${toolR?.name} resumo="${toolR?.summary}" texto="${fullText(evR).trim().slice(0, 200)}"`);

  // comandos / modelos / cota
  const cmds = await a.listCommands();
  ok('listCommands() padrão', cmds.length > 5 && cmds.some((c) => c.source === 'slash'), `${cmds.length} (${cmds.filter((c) => c.source === 'skill').length} skills)`);
  const mods = await a.listModels();
  ok('listModels', mods.length >= 5 && mods.some((x) => x.id === 'claude-sonnet-5-5'), `${mods.length} modelos; esforços=${mods[0]?.efforts?.join('/')}`);
  const defCfg = await a.getConfigOptions();
  ok('getConfigOptions() padrão', defCfg.length >= 3);
  const q = await a.quota();
  ok('quota: source provider com janelas', q.source === 'provider' && q.windows.length >= 2, `plano=${q.plan} ${q.windows.map((w) => `${w.label}=${w.usedPercent}%`).join(' | ')}`);
} catch (e) {
  console.log('FAIL  exceção inesperada:', e);
  failures++;
} finally {
  await a.shutdown();
}
console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);
