// Teste real do adaptador Claude. Usa SOMENTE ~\NexusTestWorkspace. Consome tokens (haiku).
import { homedir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentEvent, SessionRef } from '@nexus/contracts';
import { createAdapter } from '../src/index.ts';

const WS = homedir() + '\\NexusTestWorkspace';
const adapter = createAdapter({ allowedRoots: [WS], approvalTimeoutMs: 120_000 });
let failures = 0;
function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`);
  if (!ok) failures++;
}

async function turn(ref: SessionRef, text: string, opts: { model?: string; mode?: string }, onEvent?: (e: AgentEvent) => Promise<void>): Promise<AgentEvent[]> {
  const evs: AgentEvent[] = [];
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 180_000);
  for await (const e of adapter.send(ref, { text }, opts, ac.signal)) { evs.push(e); if (onEvent) await onEvent(e); }
  clearTimeout(timer);
  return evs;
}
const finalText = (evs: AgentEvent[]) => evs.filter((e) => e.type === 'message.completed').map((e) => (e as { text: string }).text).join('\n');
const last = (evs: AgentEvent[]) => evs[evs.length - 1];

try {
  const st = await adapter.detect();
  check('detect', st.installed && st.loggedIn === true, `v${st.version} login=${st.loggedIn}`);

  const list = await adapter.listSessions({ cwd: WS, limit: 5 });
  check('listSessions (cwd teste)', Array.isArray(list), `${list.length} sessões`);
  let outside = false;
  try { await adapter.listSessions({ cwd: 'C:\\Windows' }); } catch { outside = true; }
  check('recusa cwd fora de allowedRoots', outside);

  const models = await adapter.listModels();
  check('listModels', models.length > 0 && models.some((m) => m.id === 'haiku'), models.slice(0, 5).map((m) => m.id).join(','));

  // --- start em plan + PONG + resume ---
  const s = await adapter.start({ cwd: WS, mode: 'plan', model: 'haiku' });
  const ref = s.ref;
  check('start devolve ref/opções/comandos', !!ref.externalId && s.options.length === 3 && s.commands.length > 0, `id=${ref.externalId.slice(0, 8)} cmds=${s.commands.length}`);
  const modeOpt = s.options.find((o) => o.id === 'mode');
  check('modos sem bypassPermissions', !!modeOpt && modeOpt.options.map((o) => o.value).join() === 'default,acceptEdits,plan');

  const e1 = await turn(ref, 'Responda apenas com a palavra PONG', { model: 'haiku', mode: 'plan' });
  const deltas = e1.filter((e) => e.type === 'message.delta').length;
  check('PONG: deltas + completed + turn.completed', deltas > 0 && /PONG/i.test(finalText(e1)) && last(e1).type === 'turn.completed' && (last(e1) as { status: string }).status === 'completed', `deltas=${deltas} texto="${finalText(e1).slice(0, 40)}"`);
  check('usage emitido', e1.some((e) => e.type === 'usage'));

  const e2 = await turn(ref, 'Qual foi a palavra que você respondeu antes? Responda só com ela.', { model: 'haiku' });
  check('segunda mensagem (resume)', /PONG/i.test(finalText(e2)) && (last(e2) as { status: string }).status === 'completed', finalText(e2).slice(0, 40));

  const sessions = await adapter.listSessions({ cwd: WS, limit: 20 });
  check('sessão criada aparece em listSessions', sessions.some((x) => x.externalId === ref.externalId));
  const hist = await adapter.getHistory(ref);
  check('getHistory (user+assistant, sem thinking)', hist.messages.some((m) => m.role === 'user') && hist.messages.some((m) => m.role === 'assistant' && /PONG/i.test(m.text)), `${hist.messages.length} msgs`);

  // --- slash: /compact e uma skill ---
  const ec = await turn(ref, '/compact', { model: 'haiku' });
  check('/compact', last(ec).type === 'turn.completed' && (last(ec) as { status: string }).status === 'completed', `eventos=${ec.map((e) => e.type).filter((t, i, a) => a.indexOf(t) === i).join(',')}`);
  const cmds = await adapter.listCommands(ref);
  check('listCommands', cmds.some((c) => c.name === 'compact' && c.source === 'builtin') && cmds.some((c) => c.source === 'skill' || c.source === 'slash'), `${cmds.length} cmds; skills=${cmds.filter((c) => c.source === 'skill').length}`);
  const skill = cmds.find((c) => c.source === 'skill' && !c.hint) ?? cmds.find((c) => c.source === 'skill');
  if (skill) {
    const es = await turn(ref, `/${skill.name} (teste: apenas confirme em uma frase curta que carregou, não faça nada mais)`, { model: 'haiku' });
    check(`skill /${skill.name}`, last(es).type === 'turn.completed' && (last(es) as { status: string }).status === 'completed', `eventos=${es.map((e) => e.type).filter((t, i, a) => a.indexOf(t) === i).join(',')}`);
  } else check('skill disponível para teste', false, 'nenhuma skill listada');

  // --- aprovações (modo default) ---
  for (const decision of ['allow', 'deny'] as const) {
    const f = join(WS, 'aprovado.txt');
    rmSync(f, { force: true });
    const s2 = await adapter.start({ cwd: WS, mode: 'default', model: 'haiku' });
    let asked = false;
    const ev = await turn(s2.ref, 'Crie o arquivo aprovado.txt contendo a palavra ok usando a ferramenta Write. Não use outras ferramentas.', { model: 'haiku', mode: 'default' }, async (e) => {
      if (e.type === 'approval.requested') { asked = true; await adapter.respondApproval(s2.ref, e.request.approvalId, decision); }
    });
    const exists = existsSync(f);
    check(`aprovação ${decision}`, asked && exists === (decision === 'allow') && last(ev).type === 'turn.completed', `pediu=${asked} arquivo=${exists}`);
    rmSync(f, { force: true });
  }

  // --- cancel ---
  const s3 = await adapter.start({ cwd: WS, mode: 'plan', model: 'haiku' });
  let cancelled = false;
  const ec2 = await turn(s3.ref, 'Escreva um ensaio longo (mais de 1500 palavras) sobre a história de Roma.', { model: 'haiku', mode: 'plan' }, async (e) => {
    if (e.type === 'message.delta' && !cancelled) { cancelled = true; await adapter.cancel(s3.ref); }
  });
  check('cancel', cancelled && (last(ec2) as { status?: string }).status === 'interrupted', `final=${JSON.stringify(last(ec2))}`);

  const q = await adapter.quota();
  check('quota (sem fabricar %)', q.source === 'unknown' || q.source === 'provider', `source=${q.source} janelas=${q.windows.length}`);
} catch (e) {
  console.log('ERRO INESPERADO', e instanceof Error ? e.stack : e);
  failures++;
} finally {
  await adapter.shutdown();
}
console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} FALHA(S)`);
process.exit(failures === 0 ? 0 : 1);
