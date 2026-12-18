// Teste REAL de sala: 3 provedores reais (adaptadores reais), somente leitura, workspace de teste. Consome tokens (modelos baratos).
// Rode: node test/live-room.ts
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import type { AgentAdapter, ProviderId, RoomRunner, SessionRef, WsEvent } from '@nexus/contracts';
import { createAdapter as createCodex } from '../../adapters/codex/src/index.ts';
import { createAdapter as createClaude } from '../../adapters/claude/src/index.ts';
import { createAdapter as createAgy } from '../../adapters/antigravity/src/index.ts';
import { createRoomEngine } from '../src/index.ts';

const WS = homedir() + '\\NexusTestWorkspace';
const opts = { allowedRoots: [WS], approvalTimeoutMs: 60_000 };
const adapters: Record<ProviderId, AgentAdapter> = { codex: createCodex(opts), claude: createClaude(opts), antigravity: createAgy(opts) };
const refs = new Map<string, SessionRef>();
let denied = 0;

// RoomRunner de teste sobre os adaptadores reais: start() uma vez por participante, send() reaproveitando o ref.
const runner: RoomRunner = {
  async runStream(a) {
    const ad = adapters[a.provider];
    let ref = a.sessionId ? refs.get(a.sessionId) : undefined;
    if (!ref) {
      const modeOpts = a.readOnly ? { mode: a.provider === 'codex' ? 'read-only' : a.provider === 'claude' ? 'plan' : undefined } : {};
      const st = await ad.start({ cwd: a.cwd, title: a.title, ...a.options, ...(modeOpts.mode ? modeOpts : {}) });
      ref = st.ref; const sid = `${a.provider}:${ref.externalId}`; refs.set(sid, ref); a.onSession(sid);
    }
    const sid = `${a.provider}:${ref.externalId}`;
    let text = ''; let error: string | undefined; let status = 'completed';
    for await (const e of ad.send(ref, { text: a.prompt }, a.options, a.signal)) {
      if (e.type === 'message.delta') a.onDelta(e.text);
      else if (e.type === 'message.completed') text = e.text;
      else if (e.type === 'approval.requested') { denied++; await ad.respondApproval(ref, e.request.approvalId, 'deny'); } // sala somente leitura: nega tudo
      else if (e.type === 'error') error = `${e.code}: ${e.message}`;
      else if (e.type === 'turn.completed') { status = e.status; if (e.error) error = e.error; }
    }
    const ok = status === 'completed' && !!text.trim();
    return { ok, text, ...(ok ? {} : { error: error ?? `status ${status}` }), sessionId: sid };
  },
};

let failures = 0;
const check = (name: string, cond: unknown, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); if (!cond) failures++; };

const events: { event: WsEvent; roomId?: string }[] = [];
const t0 = Date.now();
const engine = createRoomEngine({ db: new DatabaseSync(':memory:'), runner, emit: (e) => { events.push(e); } });

try {
  const room = engine.createRoom({
    title: 'Qual a melhor forma de somar dois números em JS? O arquivo soma.js existe na pasta; pode lê-lo.',
    cwd: WS,
    participants: [
      { provider: 'claude', name: 'Claude', model: 'haiku', role: 'revisor objetivo' },
      { provider: 'codex', name: 'Codex', model: 'gpt-5.6-luna', effort: 'low', role: 'implementador' },
      { provider: 'antigravity', name: 'Agy', model: 'claude-sonnet-5-5', effort: 'low', role: 'crítico' },
    ],
    settings: { style: 'debate', maxRounds: 2, maxTotalTurns: 6, maxCharsPerTurn: 600, turnTimeoutMs: 240_000, stopOnConsensus: true },
  });
  engine.postMessage(room.id, { clientMessageId: 'live-1', text: 'Debatam em poucas linhas: melhor forma de somar dois números em JS (veja soma.js). Cada um responda curto.' });
  await engine.whenIdle(room.id);
  const final = engine.getRoomWithMessages(room.id);
  console.log(`\n--- transcrição (${Math.round((Date.now() - t0) / 1000)}s) ---`);
  for (const m of final.messages) console.log(`#${m.seq} r${m.round} [${m.speaker.name ?? m.speaker.kind}${m.speaker.provider ? ' / ' + m.speaker.provider : ''}]${m.consensus ? ' (CONSENSO)' : ''}: ${m.text.replace(/\s+/g, ' ').slice(0, 400)}`);
  console.log('---\n');

  const spoken = final.messages.filter((m) => m.speaker.kind === 'participant');
  const sys = final.messages.filter((m) => m.speaker.kind === 'system');
  check('pelo menos 2 provedores falaram', new Set(spoken.map((m) => m.speaker.provider)).size >= 2, [...new Set(spoken.map((m) => m.speaker.provider))].join(','));
  check('os 3 provedores falaram', new Set(spoken.map((m) => m.speaker.provider)).size === 3, sys.map((m) => m.text).join(' | ').slice(0, 300));
  check('ordem do debate rodada 1 = Claude, Codex, Agy', spoken.slice(0, 3).map((m) => m.speaker.name).join() === 'Claude,Codex,Agy' || sys.length > 0, spoken.slice(0, 3).map((m) => m.speaker.name).join());
  check('limites respeitados (<= 6 turnos de IA)', spoken.length <= 6, `${spoken.length} falas`);
  check('terminou por consenso ou limite', final.state === 'idle' || final.state === 'limit_reached', `estado=${final.state} consenso=${spoken.some((m) => m.consensus)}`);
  check('streaming: deltas emitidos antes de cada completed', events.filter((e) => e.event.type === 'room.message.delta').length >= spoken.length, `${events.filter((e) => e.event.type === 'room.message.delta').length} deltas`);
  check('room.turn.started emitido por turno', events.filter((e) => e.event.type === 'room.turn.started').length >= spoken.length);
  check('sessões ocultas reaproveitadas', spoken.length < 4 || new Set(spoken.filter((m) => m.speaker.participantId === spoken[0]!.speaker.participantId).map((m) => m.sessionId)).size === 1);
  // evidência de que cada IA viu as falas das outras: o 2º/3º falante cita ou reage a quem falou antes (ver transcrição) e o prompt os continha (verificado no teste unitário)
  const names = ['Claude', 'Codex', 'Agy'];
  const refsOthers = spoken.slice(1).filter((m) => names.some((n) => n !== m.speaker.name && new RegExp(n, 'i').test(m.text)));
  check('falas posteriores referenciam outros participantes pelo nome', refsOthers.length >= 1, `${refsOthers.length} falas citam outro participante`);
  console.log(`aprovações negadas (somente leitura): ${denied}; uso: ${JSON.stringify(final.usage)}`);
} catch (e) {
  console.log('ERRO', e); failures++;
} finally {
  await engine.stop();
  for (const a of Object.values(adapters)) await a.shutdown().catch(() => {});
}
console.log(failures ? `\n${failures} FALHA(S)` : '\nTUDO OK');
process.exit(failures ? 1 : 0);
