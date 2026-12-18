// Testes reais de MCP injetado, política de permissão e instruções. Somente NexusTestWorkspace (haiku).
import { homedir } from 'node:os';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentEvent, SessionRef } from '@nexus/contracts';
import { createAdapter } from '../src/index.ts';

const WS = homedir() + '\\NexusTestWorkspace';
const logs: string[] = [];
const adapter = createAdapter({ allowedRoots: [WS], approvalTimeoutMs: 120_000, log: (_l, m, meta) => { if (m === 'init') logs.push(JSON.stringify(meta)); } });
let failures = 0;
const check = (n: string, ok: boolean, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`); if (!ok) failures++; };
async function turn(ref: SessionRef, text: string, opts: Record<string, unknown>, decide?: 'allow' | 'deny'): Promise<AgentEvent[]> {
  const evs: AgentEvent[] = [];
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 240_000);
  for await (const e of adapter.send(ref, { text }, opts, ac.signal)) {
    evs.push(e);
    if (e.type === 'approval.requested' && decide) await adapter.respondApproval(ref, e.request.approvalId, decide);
  }
  clearTimeout(t); return evs;
}
const text = (e: AgentEvent[]) => e.filter((x) => x.type === 'message.completed').map((x) => (x as { text: string }).text).join('\n');
const tools = (e: AgentEvent[]) => e.filter((x) => x.type === 'tool.started').map((x) => (x as { name: string }).name);

const memoria = { name: 'memoria_ia', command: process.env.NEXUS_TEST_MCP_PYTHON ?? 'python', args: (process.env.NEXUS_TEST_MCP_SCRIPT ? ['-X', 'utf8', process.env.NEXUS_TEST_MCP_SCRIPT, 'mcp'] : ['-c', 'print("no NEXUS_TEST_MCP_SCRIPT set")']) };
const echo = { name: 'echo_test', command: 'node', args: [resolve(import.meta.dirname, 'echo-mcp.mjs')] };

try {
  // validação de specs
  let bad = false;
  try { await adapter.start({ cwd: WS, mcpServers: [{ name: 'x', command: 'C:\\nao\\existe.exe', args: [] }] }); } catch { bad = true; }
  check('MCP com comando inexistente é recusado', bad);

  // (a) memoria_ia (nível não liberado: aprova manualmente)
  const s = await adapter.start({ cwd: WS, mode: 'default', model: 'haiku', mcpServers: [memoria, echo], instructions: 'Responda sempre em português do Brasil. Termine toda resposta com a palavra FIM-NEXUS.' });
  const a = await turn(s.ref, 'Use a ferramenta buscar do servidor memoria_ia com a consulta "nexus" e diga quantos resultados vieram.', { model: 'haiku' }, 'allow');
  const ap = a.filter((e) => e.type === 'approval.requested') as Extract<AgentEvent, { type: 'approval.requested' }>[];
  const started = a.filter((e) => e.type === 'tool.started') as Extract<AgentEvent, { type: 'tool.started' }>[];
  const completed = a.filter((e) => e.type === 'tool.completed') as Extract<AgentEvent, { type: 'tool.completed' }>[];
  check('memoria_ia: tool.started/completed', started.some((t) => /memoria_ia/.test(t.name) && /buscar/.test(t.name)) && completed.some((t) => t.status === 'ok'), `${started.map((t) => t.name).join(',')} | ${text(a).slice(0, 120).replace(/\n/g, ' ')}`);
  check('memoria_ia passou por approval.requested kind=other', ap.some((e) => e.request.kind === 'other' && /memoria_ia/.test(e.request.title)), ap.map((e) => `${e.request.kind}:${e.request.title}`).join(';'));
  check('instructions aplicadas (append no prompt)', /FIM-NEXUS/.test(text(a)), text(a).slice(-60).replace(/\n/g, ' '));
  console.log('  init:', logs[0]);
  const dupes = (logs[0]?.match(/memoria_ia:/g) ?? []).length;
  check('memoria_ia sem duplicar', dupes <= 1, `ocorrências=${dupes}`);

  // (b)+(c) echo MCP, mesma sessão (cfg persiste), deny e allow
  const b = await turn(s.ref, 'Chame a ferramenta echo do servidor echo_test com text="oi nexus" e repita o resultado.', { model: 'haiku' }, 'allow');
  check('echo MCP via canUseTool (kind other) + resultado', b.some((e) => e.type === 'approval.requested' && e.request.kind === 'other') && /ECO:oi nexus/.test(text(b)), `tools=${tools(b).join(',')}`);
  const c = await turn(s.ref, 'Chame a ferramenta echo do servidor echo_test com text="negado" e repita o resultado.', { model: 'haiku' }, 'deny');
  check('echo MCP negado não executa', !/ECO:negado/.test(text(c)) && c.some((e) => e.type === 'approval.resolved' && e.decision === 'deny'), text(c).slice(0, 80).replace(/\n/g, ' '));

  // (2) regra allow em settings do projeto não pode burlar o canUseTool
  mkdirSync(join(WS, '.claude'), { recursive: true });
  const sf = join(WS, '.claude', 'settings.local.json');
  writeFileSync(sf, JSON.stringify({ permissions: { allow: ['Write', 'Edit', 'Bash'] } }));
  const f = join(WS, 'regra.txt'); rmSync(f, { force: true });
  try {
    const s2 = await adapter.start({ cwd: WS, mode: 'default', model: 'haiku' });
    let asked = false;
    const evs: AgentEvent[] = [];
    const ac = new AbortController();
    for await (const e of adapter.send(s2.ref, { text: 'Crie o arquivo regra.txt com a palavra ok usando a ferramenta Write.' }, { model: 'haiku' }, ac.signal)) {
      evs.push(e);
      if (e.type === 'approval.requested') { asked = true; await adapter.respondApproval(s2.ref, e.request.approvalId, 'deny'); }
    }
    check('allow em settings.local NÃO dispensa aprovação (trust=false)', asked && !existsSync(f), `pediu=${asked} arquivo=${existsSync(f)}`);
    // controle: com trust=true a regra dispensa (documenta o achado)
    const trusting = createAdapter({ allowedRoots: [WS], trustUserPermissionRules: true });
    const s3 = await trusting.start({ cwd: WS, mode: 'default', model: 'haiku' });
    let asked2 = false;
    for await (const e of trusting.send(s3.ref, { text: 'Crie o arquivo regra.txt com a palavra ok usando a ferramenta Write.' }, { model: 'haiku' }, new AbortController().signal)) {
      if (e.type === 'approval.requested') { asked2 = true; await trusting.respondApproval(s3.ref, e.request.approvalId, 'deny'); }
    }
    check('controle: com trustUserPermissionRules=true a regra dispensa a aprovação', !asked2 && existsSync(f), `pediu=${asked2} arquivo=${existsSync(f)}`);
    await trusting.shutdown();
  } finally { rmSync(sf, { force: true }); rmSync(f, { force: true }); }
} catch (e) { console.log('ERRO', e instanceof Error ? e.stack : e); failures++; }
finally { await adapter.shutdown(); }
console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} FALHA(S)`);
process.exit(failures === 0 ? 0 : 1);
