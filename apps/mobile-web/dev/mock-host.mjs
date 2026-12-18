// Servidor FALSO usado só para desenvolver a UI. Não faz parte do build. Implementa o essencial de docs/api.md.
// Uso: node dev/mock-host.mjs [--open]   (PORT=4477 por padrão; --open dispensa pareamento)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 4477);
const OPEN = process.argv.includes('--open');
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const now = () => Date.now();
const id = () => crypto.randomUUID();
const PAIR_CODE = 'MOCK-4242';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

// ---------- dados ----------
const projects = [
  { id: 'p1', name: 'loja-online', path: 'C:\\Dev\\loja-online', gitBranch: 'feature/carrinho', gitDirty: true, addedAt: now() - 9e8 },
  { id: 'p2', name: 'bot-discord', path: 'C:\\Dev\\bot-discord', gitBranch: 'main', gitDirty: false, addedAt: now() - 5e8 },
];
const tree = { 'C:\\Dev': ['loja-online', 'bot-discord', 'estudos', 'jogo-unity'], 'C:\\Dev\\estudos': ['algoritmos', 'rust'], 'C:\\Dev\\jogo-unity': ['Assets'] };
const mk = (provider, ext, title, projectId, ago, state = 'idle', extra = {}) => ({
  id: `${provider}:${ext}`, provider, title, projectId, cwd: projects.find((p) => p.id === projectId).path, updatedAt: now() - ago,
  state, origin: 'local', pinned: false, archived: false, approval: 'ask', approvalOverride: null, gitBranch: projects.find((p) => p.id === projectId).gitBranch, lastMessagePreview: '', ...extra,
});
const sessions = [
  mk('claude', 'a1', 'Revisar fluxo do carrinho', 'p1', 4 * 60e3, 'idle', { pinned: true, lastMessagePreview: 'Encontrei duas condições de corrida em addItem.' }),
  mk('codex', 'b2', 'Corrigir testes de checkout', 'p1', 20 * 60e3, 'idle', { lastMessagePreview: 'Testes passando: 42 ok, 0 falhas.' }),
  mk('antigravity', 'c3', 'Pesquisar gateway de pagamento', 'p1', 3 * 3600e3, 'idle', { lastMessagePreview: 'Comparativo entre três provedores pronto.' }),
  mk('codex', 'f6', 'Refatorar relatórios (conta trabalho)', 'p1', 50 * 60e3, 'idle', { profileId: 'acc-codex-2', accountLabel: 'Codex trabalho', lastMessagePreview: 'Mapeei as queries lentas do relatório mensal.' }),
  mk('codex', 'd4', 'Comando /sorteio do bot', 'p2', 26 * 3600e3, 'idle', { origin: 'imported', lastMessagePreview: 'Adicionei o comando com cooldown de 30 s.' }),
  mk('claude', 'e5', 'Migrar para slash commands v2', 'p2', 3 * 86400e3, 'failed', { lastMessagePreview: 'Falha de autenticação no provedor.' }),
];
sessions.push(
  mk('claude', 'k1', 'Sonnet', 'p1', 12 * 60e3, 'idle', { contactId: 'claude-sonnet', approval: 'all', lastMessagePreview: 'Corrigi o login e rodei os testes (12 ok)' }),
  mk('codex', 'k2', 'Astra', 'p1', 26 * 3600e3, 'idle', { contactId: 'gpt-astra', approval: 'all', lastMessagePreview: 'Eu dividiria em 3 módulos: carrinho, cupom e frete.' }),
  mk('antigravity', 'k3', 'Hydrogen', 'p1', 2 * 86400e3, 'idle', { contactId: 'gemini-hydrogen', approval: 'all', lastMessagePreview: 'Achei 4 arquivos que usam a função' }),
  mk('claude', 'k4', 'Haiku', 'p2', 4 * 86400e3, 'running', { contactId: 'claude-haiku', approval: 'all', lastMessagePreview: 'Resumo da documentação do Fastify…' }),
);
const history = new Map([
  ['claude:k1', [
    { id: 'k1', role: 'user', text: 'Corrige o bug do login e roda os testes', ts: now() - 16 * 60e3 },
    { id: 'k2', role: 'tool', text: '', ts: now() - 15 * 60e3, tool: { name: 'Edit', status: 'ok', summary: 'src/auth.ts' } },
    { id: 'k3', role: 'assistant', ts: now() - 12 * 60e3, text: 'Corrigi o login (o token expirava antes da hora) e rodei os testes: **12 ok**.' },
    { id: 'k4', role: 'user', text: 'Chama o Opus pra revisar', ts: now() - 11 * 60e3 },
    { id: 'k5', role: 'assistant', ts: now() - 9 * 60e3, text: 'Chamei o Opus: aprovou, com 1 sugestão (logar o erro de refresh).' },
  ]],
  ['claude:a1', [
    { id: 'm1', role: 'user', text: 'Revise o fluxo do carrinho e procure condições de corrida.', ts: now() - 9 * 60e3 },
    { id: 'm2', role: 'tool', text: '', ts: now() - 8 * 60e3, tool: { name: 'Read', status: 'ok', summary: 'src/cart/addItem.ts (84 linhas)' } },
    { id: 'm3', role: 'tool', text: 'src/cart/addItem.ts:41  await db.update(cart)\nsrc/cart/removeItem.ts:22  await db.update(cart)', ts: now() - 8 * 60e3, tool: { name: 'Grep', status: 'ok', summary: 'db.update em 2 arquivos' } },
    { id: 'm4', role: 'assistant', ts: now() - 4 * 60e3, text: 'Encontrei **duas condições de corrida** em `addItem`:\n\n1. A leitura do carrinho e a gravação não estão na mesma transação.\n2. O contador de itens é recalculado fora do lock.\n\nSugestão de correção:\n\n```ts\nawait db.transaction(async (tx) => {\n  const cart = await tx.cart.lockForUpdate(userId);\n  cart.items.push(item);\n  await tx.cart.save(cart);\n});\n```\n\nDocumentação: https://example.com/transactions' },
  ]],
  ['codex:b2', [
    { id: 'm1', role: 'user', text: 'Os testes de checkout estão quebrando, corrija.', ts: now() - 40 * 60e3 },
    { id: 'm2', role: 'assistant', text: 'Corrigi o arredondamento de centavos em `totals.ts`. Testes passando: **42 ok, 0 falhas**.', ts: now() - 20 * 60e3 },
  ]],
]);
const optModel = (p) => ({ id: 'model', category: 'model', name: 'Modelo', currentValue: p === 'claude' ? 'sonnet' : p === 'codex' ? 'gpt-5-codex' : 'gemini-pro', options: p === 'claude' ? [{ value: 'opus', name: 'Opus' }, { value: 'sonnet', name: 'Sonnet' }, { value: 'haiku', name: 'Haiku' }] : p === 'codex' ? [{ value: 'gpt-5-codex', name: 'GPT-5 Codex' }, { value: 'gpt-5-mini', name: 'GPT-5 Mini' }] : [{ value: 'gemini-pro', name: 'Gemini Pro' }, { value: 'gemini-flash', name: 'Gemini Flash' }] });
const optionsFor = (p) => [optModel(p),
  { id: 'effort', category: 'effort', name: 'Esforço', currentValue: 'medium', options: [{ value: 'low', name: 'Baixo' }, { value: 'medium', name: 'Médio' }, { value: 'high', name: 'Alto' }] },
  { id: 'mode', category: 'mode', name: 'Modo', currentValue: 'default', options: [{ value: 'default', name: 'Pedir aprovação' }, { value: 'plan', name: 'Planejar' }, { value: 'auto-edit', name: 'Editar sozinho' }] }];
const commandsFor = (p) => [
  { name: 'compact', description: 'Resume o histórico para liberar contexto', source: 'builtin' },
  { name: 'review', description: 'Revisa as alterações pendentes do git', source: 'builtin' },
  { name: 'model', description: 'Troca o modelo desta conversa', hint: '<modelo>', source: 'builtin' },
  { name: 'init', description: 'Cria o arquivo de instruções do projeto', source: 'builtin' },
  { name: 'plan', description: 'Entra no modo de planejamento', source: 'slash' },
  { name: 'pesquisar', description: 'Skill: pesquisa em múltiplas fontes e resume', hint: '<tema>', source: 'skill' },
  { name: 'test-driven', description: 'Skill: escreve o teste antes da implementação', source: 'skill' },
].concat(p === 'claude' ? [{ name: 'memory', description: 'Edita os arquivos de memória', source: 'builtin' }] : []);
let roles = [
  { id: 'r-pesq', name: 'Pesquisa', provider: 'antigravity', permissions: 'read', systemHint: 'Levante opções e riscos.' },
  { id: 'r-arq', name: 'Arquitetura e revisão', provider: 'claude', effort: 'high', permissions: 'read' },
  { id: 'r-impl', name: 'Implementação', provider: 'codex', permissions: 'write' },
];
let gamemode = { enabled: false, auto: true, detectedGame: null, limits: { maxConcurrentTurns: 1, pauseBuilds: true, lowerChildPriority: true } };
const devices = [{ id: 'dev-1', name: 'Pixel 8 (Nexus)', createdAt: now() - 3 * 86400e3, lastSeenAt: now() }, { id: 'dev-2', name: 'Tablet da sala', createdAt: now() - 9 * 86400e3, lastSeenAt: now() - 2 * 86400e3 }];
let policy = { approval: { default: 'ask', perProvider: {}, hardStops: true }, memory: { enabled: true }, agents: { enabled: true, maxDelegationsPerTurn: null, maxDepth: 2 } };
const HARD = ['format [a-z]:', 'rm -rf /', 'Remove-Item -Recurse (raiz de unidade)', 'git push --force', 'diskpart', 'reg delete HKLM', 'shutdown'];
const effLevel = (s) => s.approvalOverride ?? policy.approval.perProvider[s.provider] ?? policy.approval.default;
const recompute = () => { for (const s of sessions) { const a = effLevel(s); if (a !== s.approval) { s.approval = a; emit({ type: 'session.updated', session: { ...s } }, { sessionId: s.id }); } } };
const approvals = new Map();
let accounts = [
  { id: 'acc-codex-1', provider: 'codex', label: 'Codex principal', isDefault: true, loggedIn: true, plan: 'Plus', email: 'ana@exemplo.com', createdAt: now() - 9e8 },
  { id: 'acc-codex-2', provider: 'codex', label: 'Codex trabalho', isDefault: false, loggedIn: true, plan: 'Pro', email: 'trabalho@exemplo.com', createdAt: now() - 4e8 },
  { id: 'acc-claude-1', provider: 'claude', label: 'Claude', isDefault: true, loggedIn: true, plan: 'Max', createdAt: now() - 9e8 },
  { id: 'acc-agy-1', provider: 'antigravity', label: 'Antigravity', isDefault: true, loggedIn: 'unknown', createdAt: now() - 9e8 },
];
const logins = new Map();
const setLogin = (acc, login) => { logins.set(acc.id, login); emit({ type: 'account.login', accountId: acc.id, login }); };
const runs = [];
const idem = new Map();

// ---------- WS ----------
let seq = 100;
const log = [];
const clients = new Set();
function emit(event, extra = {}) {
  const env = { seq: ++seq, eventId: id(), occurredAt: now(), event, ...extra };
  log.push(env); if (log.length > 2000) log.shift();
  for (const c of clients) if (c.readyState === 1) c.send(JSON.stringify(env));
}
const setState = (s, state) => { s.state = state; s.updatedAt = now(); emit({ type: 'turn.state', state }, { sessionId: s.id }); emit({ type: 'session.updated', session: { ...s } }, { sessionId: s.id }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runTurn(s, text) {
  const hist = history.get(s.id) ?? history.set(s.id, []).get(s.id);
  const mid = id();
  hist.push({ id: mid, role: 'user', text, ts: now() });
  setState(s, 'running');
  await sleep(500);
  if (/limite-de-uso/i.test(text)) { emit({ type: 'error', code: 'rate_limit', message: 'Limite de uso do plano atingido nesta conta. Tente de novo quando a janela renovar.' }, { sessionId: s.id }); return finish(s, 'failed'); }
  if (s.cancel) { s.cancel = false; return finish(s, 'interrupted'); }
  const tid = id();
  emit({ type: 'tool.started', toolId: tid, name: 'Read', summary: 'lendo arquivos do projeto' }, { sessionId: s.id });
  await sleep(700);
  emit({ type: 'tool.completed', toolId: tid, status: 'ok', summary: 'src/index.ts (120 linhas)' }, { sessionId: s.id });
  hist.push({ id: id(), role: 'tool', text: '', ts: now(), tool: { name: 'Read', status: 'ok', summary: 'src/index.ts (120 linhas)' } });
  if (/memória|memoria/i.test(text) && policy.memory.enabled) {
    const t2 = id(); emit({ type: 'tool.started', toolId: t2, name: 'mcp__memoria_ia__buscar', summary: 'carrinho' }, { sessionId: s.id }); await sleep(400);
    emit({ type: 'tool.completed', toolId: t2, status: 'ok', summary: 'carrinho' }, { sessionId: s.id });
  }
  if (/consult/i.test(text) && policy.agents.enabled) {
    const other = s.provider === 'codex' ? 'claude' : 'codex';
    const child = mk(other, 'dg' + id().slice(0, 4), 'Consulta de ' + s.provider, s.projectId, 0, 'idle', { delegatedFrom: s.id, lastMessagePreview: 'Resposta da consulta.' });
    sessions.unshift(child); history.set(child.id, [{ id: id(), role: 'assistant', text: 'Resposta da consulta (simulada).', ts: now() }]);
    emit({ type: 'session.updated', session: { ...child } }, { sessionId: child.id });
    const t3 = id(); emit({ type: 'tool.started', toolId: t3, name: 'consultar_ia', summary: other + ' ' + child.id }, { sessionId: s.id }); await sleep(600);
    emit({ type: 'tool.completed', toolId: t3, status: 'ok', summary: other + ' ' + child.id }, { sessionId: s.id });
  }
  if (/aprov|rm |apagar|instal|editar|formatar/i.test(text)) {
    const hard = /formatar/i.test(text), isEdit = /editar/i.test(text);
    const a = { approvalId: id(), kind: isEdit ? 'edit' : 'command', title: isEdit ? 'Editar arquivo' : 'Executar comando', detail: hard ? 'format C: /q' : isEdit ? 'src/index.ts (+3 −1)' : /rm /.test(text) ? 'rm -rf ./build && npm run build' : 'npm install --save-dev vitest', cwd: s.cwd, risk: hard || /rm /.test(text) ? 'high' : 'medium', allowSessionScope: true, sessionId: s.id, provider: s.provider, requestedAt: now(), expiresAt: now() + 90_000 };
    const lvl = effLevel(s);
    const auto = !hard || !policy.approval.hardStops ? (lvl === 'all' || (lvl === 'edits' && isEdit)) : false;
    if (auto) emit({ type: 'approval.auto', title: a.title, detail: a.detail, kind: a.kind, level: lvl }, { sessionId: s.id });
    else {
    approvals.set(a.approvalId, a);
    setState(s, 'waiting_approval');
    emit({ type: 'approval.requested', approval: a }, { sessionId: s.id });
    const decision = await new Promise((res) => { a.resolve = res; setTimeout(() => res('deny'), 90_000); });
    approvals.delete(a.approvalId);
    emit({ type: 'approval.resolved', approvalId: a.approvalId, decision, by: 'phone' }, { sessionId: s.id });
    setState(s, 'running');
    if (decision === 'deny') { const m = id(); const t = 'Entendido, não executei o comando. Posso seguir de outra forma se quiser.'; emit({ type: 'message.completed', messageId: m, text: t }, { sessionId: s.id }); hist.push({ id: m, role: 'assistant', text: t, ts: now() }); return finish(s, 'idle', t); }
    }
  }
  const reply = `Aqui vai a resposta simulada para: "${text.slice(0, 60)}".\n\n- Analisei o projeto **${path.basename(s.cwd)}**\n- Nenhuma alteração destrutiva foi feita\n\n\`\`\`js\nconsole.log('olá do host falso');\n\`\`\`\n\nPosso continuar quando quiser.`;
  const m = id();
  for (const part of reply.match(/.{1,14}/gs)) {
    if (s.cancel) { s.cancel = false; return finish(s, 'interrupted'); }
    emit({ type: 'message.delta', messageId: m, text: part }, { sessionId: s.id });
    await sleep(70);
  }
  emit({ type: 'message.completed', messageId: m, text: reply }, { sessionId: s.id });
  hist.push({ id: m, role: 'assistant', text: reply, ts: now() });
  emit({ type: 'diff.updated', files: [{ path: 'src/index.ts', added: 3, removed: 1 }], unifiedDiff: DIFF }, { sessionId: s.id });
  finish(s, 'idle', reply.slice(0, 80));
}
function finish(s, state, preview) { if (preview) s.lastMessagePreview = preview; s.queue?.length ? (setState(s, 'idle'), runTurn(s, s.queue.shift())) : setState(s, state); }
const DIFF = `diff --git a/src/index.ts b/src/index.ts\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -10,7 +10,9 @@ export function main() {\n   const app = createApp();\n-  app.listen(3000);\n+  const port = Number(process.env.PORT ?? 3000);\n+  app.listen(port);\n+  console.log('porta', port);\n   return app;\n }`;

// ---------- orquestração simulada ----------
function advanceRun(run) {
  const t = run.tasks.find((x) => x.state === 'queued' && x.dependsOn.every((d) => run.tasks.find((y) => y.id === d)?.state === 'completed'));
  if (!t) { if (run.tasks.every((x) => x.state === 'completed')) { run.state = 'completed'; emit({ type: 'run.updated', run }, { runId: run.id }); } return; }
  t.state = 'running'; emit({ type: 'task.state', task: t }, { runId: run.id, taskId: t.id });
  setTimeout(() => { if (run.state === 'canceled' || t.state !== 'running') return; t.state = 'completed'; t.resultPreview = `Resultado de "${t.title}": ok.`; emit({ type: 'task.state', task: t }, { runId: run.id, taskId: t.id }); advanceRun(run); }, 4000);
}

// ---------- salas simuladas ----------
const rooms = [];
const PL = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity' };
const QUOTA_PCT = { codex: 38, claude: 97, antigravity: null };
const roomOut = (r) => { const { messages, ctl, mseq, ...o } = r; return o; };
const roomState = (r, state, speaker = null) => { r.state = state; r.currentSpeakerId = speaker; r.updatedAt = now(); emit({ type: 'room.state', room: roomOut(r) }, { roomId: r.id }); };
const rmsg = (r, speaker, text, round = 0, extra = {}) => {
  const m = { id: id(), roomId: r.id, seq: ++r.mseq, round, ts: now(), speaker, text, mentions: [...text.matchAll(/@(\w+)/g)].map((x) => r.participants.find((p) => p.name === x[1])?.id).filter(Boolean), ...extra };
  r.messages.push(m); r.lastMessagePreview = text.slice(0, 80); emit({ type: 'room.message.completed', message: m }, { roomId: r.id }); return m;
};
const sys = (r, text) => rmsg(r, { kind: 'system' }, text);
const rgate = async (r) => {
  while (r.ctl.paused && !r.ctl.step && !r.ctl.stopped) await sleep(120);
  if (r.ctl.step) { r.ctl.step = false; r.ctl.pauseAfter = true; if (r.state === 'paused') roomState(r, 'running'); }
  return !r.ctl.stopped;
};
const effRoomLevel = (r, p) => r.settings.approval ?? policy.approval.perProvider[p.provider] ?? policy.approval.default;
async function rspeak(r, p, round, others) {
  r.usage.turns++; r.usage.turnsByParticipant[p.id] = (r.usage.turnsByParticipant[p.id] ?? 0) + 1; r.usage.rounds = Math.max(r.usage.rounds, round);
  roomState(r, 'running', p.id);
  emit({ type: 'room.turn.started', participantId: p.id, round }, { roomId: r.id });
  if (/aprov/i.test(r.lastText) && !r.approvedOnce && p.provider === 'codex') {
    r.approvedOnce = true;
    const a = { approvalId: id(), kind: 'command', title: 'Executar comando', detail: 'npm test -- --run', cwd: r.cwd, risk: 'medium', allowSessionScope: true, sessionId: `codex:hid-${p.id}`, provider: p.provider, requestedAt: now(), expiresAt: now() + 90_000, roomId: r.id, participantName: p.name };
    const lvl = effRoomLevel(r, p);
    if (lvl === 'all') emit({ type: 'approval.auto', title: a.title, detail: a.detail, kind: a.kind, level: lvl }, { roomId: r.id, sessionId: a.sessionId });
    else {
      approvals.set(a.approvalId, a); roomState(r, 'waiting_approval', p.id);
      emit({ type: 'approval.requested', approval: strip(a) }, { roomId: r.id, sessionId: a.sessionId });
      const d = await new Promise((res) => { a.resolve = res; setTimeout(() => res('deny'), 90_000); });
      approvals.delete(a.approvalId); emit({ type: 'approval.resolved', approvalId: a.approvalId, decision: d, by: 'phone' }, { roomId: r.id, sessionId: a.sessionId }); roomState(r, 'running', p.id);
    }
  }
  const last = others[others.length - 1];
  const consensus = r.settings.stopOnConsensus && round >= 2;
  const next = others.length ? '' : '';
  const body = `${p.role ? `(${p.role}) ` : ''}Sobre "${r.lastText.slice(0, 50)}": ${PL[p.provider]} sugere começar pelo menor passo reversível.${last ? ` Concordo em parte com @${last}, mas vejo risco no acoplamento.` : ''}${consensus ? '\n\nCONSENSO: seguir com a transação e testes de regressão.' : ''}`;
  const mid = id();
  for (const part of body.match(/.{1,16}/gs)) { if (r.ctl.stopped) break; emit({ type: 'room.message.delta', messageId: mid, participantId: p.id, text: part }, { roomId: r.id }); await sleep(45); }
  rmsg(r, { kind: 'participant', participantId: p.id, provider: p.provider, name: p.name }, body, round, consensus ? { consensus: true } : {});
  roomState(r, r.state === 'waiting_approval' ? 'running' : r.state, null);
  return body;
}
async function rturn(r, p, round, others) {
  if (!(await rgate(r))) return 'stop';
  if (r.settings.maxTotalTurns != null && r.usage.turns >= r.settings.maxTotalTurns) { r.limitReason = `máximo de ${r.settings.maxTotalTurns} turnos por mensagem`; roomState(r, 'limit_reached'); emit({ type: 'room.limit', reason: r.limitReason }, { roomId: r.id }); return 'limit'; }
  if (p.maxTurns && (r.usage.turnsByParticipant[p.id] ?? 0) >= p.maxTurns) { sys(r, `${p.name} pulado: limite de ${p.maxTurns} turnos.`); return 'skip'; }
  const pct = QUOTA_PCT[p.provider];
  if (pct != null && pct >= r.settings.pauseAtQuotaPercent) { sys(r, `${p.name} pulado: cota do ${PL[p.provider]} em ${pct}% (limite ${r.settings.pauseAtQuotaPercent}%, confirmada pelo provedor).`); return 'skip'; }
  const t = await rspeak(r, p, round, others); others.push(p.name);
  if (r.ctl.pauseAfter) { r.ctl.pauseAfter = false; r.ctl.paused = true; roomState(r, 'paused'); }
  return t;
}
async function runRoom(r, text, to) {
  r.ctl = { paused: false, step: false, stopped: false }; r.lastText = text; r.usage.turns = 0; r.usage.turnsByParticipant = {}; r.usage.rounds = 0; r.approvedOnce = false;
  const t0 = now(); const tick = setInterval(() => { r.usage.elapsedMs += 1000; }, 1000);
  const mentioned = [...text.matchAll(/@(\w+)/g)].map((x) => r.participants.find((p) => p.enabled && p.name === x[1])).filter(Boolean);
  const targets = (to?.length ? to.map((i) => r.participants.find((p) => p.id === i)) : mentioned.length ? mentioned : r.participants.filter((p) => p.enabled)).filter(Boolean);
  const style = r.settings.style; const rounds = style === 'debate' ? (r.settings.maxRounds ?? 4) : 1; const others = [];
  roomState(r, 'running');
  let end = null;
  outer: for (let round = 1; round <= rounds; round++) {
    if (style === 'parallel') { const rs = await Promise.all(targets.map((p) => rturn(r, p, round, []))); if (rs.includes('limit')) { end = 'limit'; break; } }
    else for (const p of targets) { const x = await rturn(r, p, round, others); if (x === 'limit' || x === 'stop') { end = x; break outer; } }
    const last = r.messages.filter((m) => m.round === round && m.speaker.kind === 'participant');
    if (r.settings.stopOnConsensus && last.length && last.every((m) => m.consensus)) { sys(r, 'Consenso alcançado. Debate encerrado.'); break; }
    if (/estagn/i.test(text) && round === 1) { sys(r, 'Conversa estagnada: as respostas estão se repetindo, então a sala pausou para não gastar a cota à toa.'); r.ctl.paused = true; roomState(r, 'paused'); if (!(await rgate(r))) { end = 'stop'; break; } roomState(r, 'running'); }
    if (r.settings.pauseBetweenRounds && round < rounds) { r.ctl.paused = true; roomState(r, 'paused'); if (!(await rgate(r))) { end = 'stop'; break; } roomState(r, 'running'); }
  }
  clearInterval(tick);
  if (end === 'limit') return;
  roomState(r, end === 'stop' || r.ctl.stopped ? 'stopped' : 'idle');
}
const roomCreate = (b, proj) => {
  const settings = { style: 'debate', maxRounds: null, maxTotalTurns: null, turnTimeoutMs: 2700000, maxCharsPerTurn: null, stopOnConsensus: true, pauseBetweenRounds: false, pauseAtQuotaPercent: 95, synthesizerId: null, approval: null, ...b.settings };
  const participants = (b.participants ?? []).slice(0, 6).map((p, i) => ({ id: 'pt' + (i + 1), enabled: true, canWrite: false, ...p, name: p.name || PL[p.provider] }));
  const r = { id: 'room-' + id().slice(0, 6), title: b.title || 'Sala', projectId: proj.id, cwd: proj.path, createdAt: now(), updatedAt: now(), state: 'idle', participants, settings, usage: { turns: 0, turnsByParticipant: {}, rounds: 0, elapsedMs: 0 }, currentSpeakerId: null, lastMessagePreview: '', messages: [], mseq: 0, ctl: { paused: false, step: false, stopped: false } };
  rooms.unshift(r); return r;
};

// ---------- HTTP ----------
const sessionsOf = (u) => {
  let l = sessions.filter((s) => !s.archived || u.searchParams.get('archived'));
  const q = u.searchParams.get('q')?.toLowerCase(); const p = u.searchParams.get('provider'); const pr = u.searchParams.get('projectId');
  if (q) l = l.filter((s) => (s.title + s.lastMessagePreview).toLowerCase().includes(q));
  if (p) l = l.filter((s) => s.provider === p);
  if (pr) l = l.filter((s) => s.projectId === pr);
  const ct = u.searchParams.get('contact'); if (ct) l = l.filter((s) => (ct === '*' ? !!s.contactId : s.contactId === ct));
  if (u.searchParams.get('pinned')) l = l.filter((s) => s.pinned);
  const pf = u.searchParams.get('profileId'); if (pf) l = l.filter((s) => (s.profileId ?? accounts.find((a) => a.provider === s.provider && a.isDefault)?.id) === pf);
  return l.sort((a, b) => b.updatedAt - a.updatedAt);
};
const sessionDetail = (s) => ({ ...s, options: optionsFor(s.provider), commands: commandsFor(s.provider), pending: [...approvals.values()].filter((a) => a.sessionId === s.id).map(({ resolve, ...a }) => a), lastSeq: seq });
const strip = ({ resolve, ...a }) => a;

const authed = new Set();
const pairReqs = new Map();
const readBody = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { res(b ? JSON.parse(b) : {}); } catch { res({}); } }); });
const cookieOf = (req) => /nexus_dev=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
const isAuthed = (req) => OPEN || authed.has(cookieOf(req));

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (data, code = 200, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(data === undefined ? '' : JSON.stringify(data)); };
  const err = (code, c, message) => json({ error: { code: c, message } }, code);
  if (!u.pathname.startsWith('/v1')) {
    let f = path.join(DIST, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    if (!fs.existsSync(f)) return err(404, 'not_found', 'dist ausente: rode o build');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] ?? 'application/octet-stream' }); return fs.createReadStream(f).pipe(res);
  }
  const p = u.pathname.slice(3); const m = req.method;
  if (p === '/health') return json({ ok: true, version: '0.0.0-mock' });
  if (p === '/pairing/redeem' && m === 'POST') {
    const b = await readBody(req);
    if (String(b.code).toUpperCase() !== PAIR_CODE) return err(400, 'bad_code', 'Código inválido ou expirado.');
    const rid = id(); pairReqs.set(rid, { state: 'pending', name: b.deviceName }); setTimeout(() => (pairReqs.get(rid).state = 'approved'), 3000);
    return json({ requestId: rid });
  }
  if (p.startsWith('/pairing/status/')) {
    const r = pairReqs.get(p.split('/').pop()); if (!r) return err(404, 'not_found', 'Pedido desconhecido.');
    if (r.state === 'approved' && !r.sent) { r.sent = true; const tok = id(); authed.add(tok); return json({ state: 'approved', deviceId: 'dev-new' }, 200, { 'Set-Cookie': `nexus_dev=${tok}; HttpOnly; SameSite=Strict; Path=/` }); }
    return json({ state: r.sent ? 'expired' : r.state });
  }
  if (!isAuthed(req)) return err(401, 'unauthorized', 'Aparelho não pareado.');
  if (m !== 'GET' && req.headers['x-nexus-client'] !== 'pwa') return err(403, 'csrf', 'Cabeçalho X-Nexus-Client ausente.');
  const body = m === 'GET' ? {} : await readBody(req);
  let mm;
  if (p === '/me') return json({ deviceId: 'dev-1', deviceName: 'Pixel 8 (Nexus)' });
  if (p === '/devices') return json(devices.map((d) => ({ ...d, current: d.id === 'dev-1' })));
  if (m === 'DELETE' && (mm = /^\/devices\/(.+)$/.exec(p))) { const i = devices.findIndex((d) => d.id === mm[1]); if (i >= 0) devices.splice(i, 1); return json(undefined, 204); }
  if (p === '/host') return json({ hostname: 'NOTEBOOK-MALAIO', platform: 'win32', uptimeSec: 86400 * 2 + 3600, telemetry: tele(), gameMode: gamemode });
  if (p === '/providers') return json([
    { provider: 'codex', installed: true, version: '0.58.0', loggedIn: true, capabilities: caps(true) },
    { provider: 'claude', installed: true, version: '2.1.4', loggedIn: true, capabilities: caps(true) },
    { provider: 'antigravity', installed: true, version: '1.2.0', loggedIn: 'unknown', capabilities: caps(false), note: 'Cota não exposta' }]);
  if ((mm = /^\/providers\/(\w+)\/(models|options|commands)$/.exec(p))) {
    const [, pv, what] = mm;
    return json(what === 'options' ? optionsFor(pv) : what === 'commands' ? commandsFor(pv) : optModel(pv).options.map((o) => ({ id: o.value, name: o.name })));
  }
  if (p === '/quotas') return json([
    { provider: 'codex', profileId: 'acc-codex-1', accountLabel: 'Codex principal', source: 'provider', measuredAt: now() - 40e3, plan: 'Plus', windows: [{ label: 'Janela de 5 h', usedPercent: 38, resetsAt: now() + 2.5 * 3600e3 }, { label: 'Semanal', usedPercent: 74, resetsAt: now() + 3 * 86400e3 }] },
    { provider: 'codex', profileId: 'acc-codex-2', accountLabel: 'Codex trabalho', source: 'provider', measuredAt: now() - 60e3, plan: 'Pro', windows: [{ label: 'Janela de 5 h', usedPercent: 12, resetsAt: now() + 4 * 3600e3 }, { label: 'Semanal', usedPercent: 21, resetsAt: now() + 5 * 86400e3 }] },
    { provider: 'claude', profileId: 'acc-claude-1', accountLabel: 'Claude', source: 'provider', measuredAt: now() - 90e3, plan: 'Max', windows: [{ label: 'Janela de 5 h', usedPercent: 97, resetsAt: now() + 50 * 60e3 }] },
    { provider: 'antigravity', profileId: 'acc-agy-1', accountLabel: 'Antigravity', source: 'unknown', measuredAt: now(), windows: [], note: 'O Antigravity não expõe cota por CLI.' }]);
  if (p === '/accounts' && m === 'GET') return json(accounts);
  if (p === '/accounts' && m === 'POST') {
    if (body.provider !== 'codex') return err(400, 'unsupported', 'Este provedor usa a conta já logada no PC. Várias contas só estão disponíveis para o Codex nesta versão.');
    if (!String(body.label ?? '').trim()) return err(400, 'bad_request', 'Informe um nome para a conta.');
    const a = { id: 'acc-' + id().slice(0, 6), provider: 'codex', label: String(body.label).trim(), isDefault: false, loggedIn: false, createdAt: now() }; accounts.push(a); return json(a, 201);
  }
  if ((mm = /^\/accounts\/([^/]+)(?:\/(login(?:\/start|\/cancel)?|logout))?$/.exec(p))) {
    const a = accounts.find((x) => x.id === mm[1]); if (!a) return err(404, 'not_found', 'Conta não encontrada.');
    const act = mm[2];
    if (!act && m === 'PATCH') { if (body.label) a.label = String(body.label); return json(a); }
    if (!act && m === 'DELETE') { if (a.isDefault) return err(400, 'bad_request', 'A conta padrão não pode ser removida.'); accounts = accounts.filter((x) => x !== a); return json(undefined, 204); }
    if (act === 'login' && m === 'GET') return json(logins.get(a.id) ?? { state: 'idle' });
    if (act === 'login/start') {
      const login = { state: 'pending', userCode: 'ABCD-1234', verificationUrl: 'https://auth.exemplo.com/device', expiresAt: now() + 10 * 60e3 };
      setLogin(a, login);
      setTimeout(() => { if (logins.get(a.id)?.state !== 'pending') return; a.loggedIn = true; a.plan = 'Plus'; a.email = a.label.toLowerCase().replace(/\W+/g, '.') + '@exemplo.com'; setLogin(a, { state: 'completed' }); }, 4000);
      return json(login);
    }
    if (act === 'login/cancel') { setLogin(a, { state: 'canceled' }); return json({ ok: true }); }
    if (act === 'logout') { a.loggedIn = false; return json({ ok: true }); }
  }
  if (p === '/projects') return m === 'POST' ? (projects.push({ id: 'p' + (projects.length + 1), name: body.name || path.basename(body.path), path: body.path, addedAt: now() }), json(projects.at(-1), 201)) : json(projects);
  if ((mm = /^\/projects\/([^/]+)(?:\/(status|diff))?$/.exec(p))) {
    if (m === 'DELETE') { const i = projects.findIndex((x) => x.id === mm[1]); if (i >= 0) projects.splice(i, 1); return json(undefined, 204); }
    if (mm[2] === 'status') return json({ gitBranch: 'feature/carrinho', dirty: true, changed: [{ path: 'src/index.ts', status: 'M' }, { path: 'src/cart/addItem.ts', status: 'M' }, { path: 'docs/novo.md', status: '??' }] });
    if (mm[2] === 'diff') return json({ unifiedDiff: DIFF });
  }
  if (p === '/fs/roots') return json([{ name: 'Dev', path: 'C:\\Dev' }]);
  if (p === '/fs/list') { const d = u.searchParams.get('path'); return json((tree[d] ?? []).map((n) => ({ name: n, path: d + '\\' + n }))); }
  if (p === '/sessions' && m === 'GET') return json({ items: sessionsOf(u), nextCursor: undefined });
  if (p === '/sessions/sync') return json({ added: 0, updated: sessions.length });
  if (p === '/sessions' && m === 'POST') {
    const proj = projects.find((x) => x.id === body.projectId) ?? projects[0];
    const acc = body.profileId ? accounts.find((a) => a.id === body.profileId) : undefined;
    const s = mk(body.provider, id().slice(0, 6), body.title || 'Nova conversa', proj.id, 0, 'idle', { ...(acc ? { profileId: acc.id, accountLabel: acc.label } : {}), ...(body.contactId ? { contactId: body.contactId, approval: 'all', approvalOverride: 'all' } : {}) }); sessions.unshift(s); history.set(s.id, []);
    return json(sessionDetail(s), 201);
  }
  if ((mm = /^\/sessions\/([^/]+)(?:\/(messages|cancel|options|assist))?$/.exec(p))) {
    const s = sessions.find((x) => x.id === decodeURIComponent(mm[1])); if (!s) return err(404, 'not_found', 'Conversa não encontrada.');
    if (!mm[2]) { if (m === 'PATCH') { if (body.approval === 'all' && body.confirmAll !== true) return err(400, 'confirm_required', 'Liberar tudo exige confirmAll: true.'); const { confirmAll, approval, ...rest } = body; Object.assign(s, rest); if ('approval' in body) s.approvalOverride = approval ?? null; s.approval = effLevel(s); emit({ type: 'session.updated', session: { ...s } }, { sessionId: s.id }); return json(s); } return json(sessionDetail(s)); }
    if (mm[2] === 'messages' && m === 'GET') return json({ messages: history.get(s.id) ?? [] });
    if (mm[2] === 'messages' && m === 'POST') {
      if (idem.has(body.clientMessageId)) return json(idem.get(body.clientMessageId), 202);
      const busy = s.state !== 'idle' && s.state !== 'failed' && s.state !== 'interrupted';
      const r = { accepted: true, queued: busy }; idem.set(body.clientMessageId, r);
      emit({ type: 'user.message', messageId: id(), text: body.text, clientMessageId: body.clientMessageId }, { sessionId: s.id });
      if (busy) (s.queue ??= []).push(body.text); else runTurn(s, body.text);
      return json(r, 202);
    }
    if (mm[2] === 'assist' && m === 'POST') {
      const g = { provider: body.provider, profileId: body.profileId ?? undefined, name: PL[body.provider] ?? body.provider, guest: true };
      (async () => {
        const hist = history.get(s.id) ?? history.set(s.id, []).get(s.id);
        emit({ type: 'guest.turn.started', guest: g, requestId: body.requestId }, { sessionId: s.id });
        await sleep(600);
        if (/falhar-convidada/i.test(body.prompt)) { emit({ type: 'guest.error', requestId: body.requestId, code: 'guest_failed', message: PL[body.provider] + ' não conseguiu responder agora.' }, { sessionId: s.id }); return; }
        const text = `Revisei o que o ${PL[s.provider]} fez (contexto: ${body.context}).\n\n- A lógica principal está correta\n- Falta tratar o caso de **carrinho vazio**\n\n| Caso | Situação |\n| --- | --- |\n| carrinho vazio | sem teste |\n| desconto acumulado | ok |\n\nSugiro um teste para o primeiro caso.`;
        const mid = id();
        for (const part of text.match(/.{1,18}/gs)) { emit({ type: 'guest.message.delta', guest: g, requestId: body.requestId, messageId: mid, text: part }, { sessionId: s.id }); await sleep(60); }
        hist.push({ id: mid, role: 'assistant', text, ts: now(), speaker: g });
        emit({ type: 'guest.message.completed', guest: g, requestId: body.requestId, messageId: mid, text, sharedBack: !!body.shareBack }, { sessionId: s.id });
        if (body.shareBack) hist.push({ id: id(), role: 'system', text: 'Resposta de ' + PL[body.provider] + ' enviada ao ' + PL[s.provider] + '.', ts: now() });
      })();
      return json({ accepted: true }, 202);
    }
    if (mm[2] === 'cancel') { s.cancel = true; if (s.state === 'waiting_approval') for (const a of approvals.values()) if (a.sessionId === s.id) a.resolve?.('deny'); return json(undefined, 204); }
    if (mm[2] === 'options') return json(optionsFor(s.provider).map((o) => (body[o.category] ? { ...o, currentValue: body[o.category] } : o)));
  }
  if (p === '/approvals') return json([...approvals.values()].map(strip));
  if ((mm = /^\/approvals\/([^/]+)\/decision$/.exec(p))) { const a = approvals.get(mm[1]); if (!a) return err(409, 'gone', 'Pedido expirado ou inexistente.'); a.resolve(body.decision); return json(undefined, 204); }
  if (p === '/team/roles') { if (m === 'PUT') roles = body; return json(roles); }
  if (p === '/runs' && m === 'GET') return json(runs);
  if (p === '/runs' && m === 'POST') {
    const rid = id(); const picked = roles.filter((r) => !body.roles || body.roles.includes(r.id));
    const tasks = picked.map((r, i) => ({ id: id(), runId: rid, title: `${r.name}: ${body.title}`, roleId: r.id, provider: r.provider, sessionId: i === 0 ? 'claude:a1' : null, state: 'draft', dependsOn: body.mode === 'team' && i > 0 ? [] : [], attempt: 1 }));
    if (body.mode === 'team') tasks.forEach((t, i) => (t.dependsOn = i > 0 ? [tasks[i - 1].id] : []));
    const run = { id: rid, title: body.title, projectId: body.projectId, mode: body.mode, state: body.mode === 'team' ? 'waiting_approval' : 'running', createdAt: now(), tasks, limits: { maxConcurrentTasks: 2, maxReviewCycles: 2, taskTimeoutMs: 1.8e6, maxTasks: 8, ...body.limits } };
    runs.unshift(run); if (body.mode === 'compare') tasks.forEach((t) => (t.state = 'queued')), advanceRun(run); else tasks.forEach((t) => (t.state = 'queued'));
    return json(run, 201);
  }
  if ((mm = /^\/runs\/([^/]+)(?:\/(cancel|approve-plan))?$/.exec(p))) {
    const run = runs.find((r) => r.id === mm[1]); if (!run) return err(404, 'not_found', 'Execução não encontrada.');
    if (mm[2] === 'approve-plan') { run.state = 'running'; emit({ type: 'run.updated', run }, { runId: run.id }); advanceRun(run); return json(undefined, 204); }
    if (mm[2] === 'cancel') { run.state = 'canceled'; run.tasks.forEach((t) => !['completed'].includes(t.state) && (t.state = 'canceled')); emit({ type: 'run.updated', run }, { runId: run.id }); return json(undefined, 204); }
    return json(run);
  }
  if ((mm = /^\/tasks\/([^/]+)\/cancel$/.exec(p))) { for (const r of runs) for (const t of r.tasks) if (t.id === mm[1]) { t.state = 'canceled'; emit({ type: 'task.state', task: t }, { runId: r.id }); } return json(undefined, 204); }
  if (p === '/policy') {
    if (m === 'PUT') {
      const wantsAll = body.approval?.default === 'all' || Object.values(body.approval?.perProvider ?? {}).includes('all');
      if (wantsAll && body.confirmAll !== true) return err(400, 'confirm_required', 'Liberar tudo exige confirmAll: true.');
      if (body.approval?.hardStops === false && body.confirmHardStops !== true) return err(400, 'confirm_required', 'Desligar proteções exige confirmHardStops: true.');
      policy = { approval: { ...policy.approval, ...body.approval }, memory: { ...policy.memory, ...body.memory }, agents: { ...policy.agents, ...body.agents } };
      recompute();
    }
    return json({ ...policy, memory: { ...policy.memory, available: true }, hardStopPatterns: HARD });
  }
  if (p === '/rooms' && m === 'GET') return json(rooms.map(roomOut));
  if (p === '/rooms' && m === 'POST') {
    if (body.settings?.approval === 'all' && body.confirmAll !== true) return err(400, 'confirm_required', 'Liberar tudo exige confirmAll: true.');
    if (!body.participants?.length) return err(400, 'bad_request', 'Informe ao menos um participante.');
    const r = roomCreate(body, projects.find((x) => x.id === body.projectId) ?? projects[0]);
    emit({ type: 'room.state', room: roomOut(r) }, { roomId: r.id }); return json(roomOut(r), 201);
  }
  if ((mm = /^\/rooms\/([^/]+)(?:\/(messages|pause|resume|stop|next))?$/.exec(p))) {
    const r = rooms.find((x) => x.id === decodeURIComponent(mm[1])); if (!r) return err(404, 'not_found', 'Sala não encontrada.');
    const act = mm[2];
    if (!act && m === 'GET') return json({ ...roomOut(r), messages: r.messages.slice(-100) });
    if (!act && m === 'DELETE') { rooms.splice(rooms.indexOf(r), 1); return json(undefined, 204); }
    if (!act && m === 'PATCH') {
      if (body.settings?.approval === 'all' && body.confirmAll !== true) return err(400, 'confirm_required', 'Liberar tudo exige confirmAll: true.');
      if (body.title) r.title = body.title;
      if (body.participants) r.participants = body.participants.slice(0, 6).map((q, i) => ({ id: q.id ?? 'pt' + (Date.now() % 100000) + i, enabled: true, canWrite: false, ...q, name: q.name || PL[q.provider] }));
      if (body.settings) r.settings = { ...r.settings, ...body.settings };
      if (r.state === 'limit_reached' && (r.settings.maxTotalTurns == null || r.usage.turns < r.settings.maxTotalTurns)) { r.limitReason = undefined; roomState(r, 'idle'); } else roomState(r, r.state, r.currentSpeakerId);
      return json(roomOut(r));
    }
    if (act === 'messages' && m === 'GET') return json({ messages: [...r.messages].reverse().slice(0, 50) });
    if (act === 'messages' && m === 'POST') {
      if (idem.has('r' + body.clientMessageId)) return json({ accepted: true }, 202);
      idem.set('r' + body.clientMessageId, 1);
      rmsg(r, { kind: 'user' }, body.text);
      runRoom(r, body.text, body.to); return json({ accepted: true }, 202);
    }
    if (act === 'pause') { r.ctl.paused = true; roomState(r, 'paused', r.currentSpeakerId); return json({ ok: true }); }
    if (act === 'resume') { r.ctl.paused = false; roomState(r, 'running', r.currentSpeakerId); return json({ ok: true }); }
    if (act === 'stop') { r.ctl.stopped = true; r.ctl.paused = false; for (const a of approvals.values()) if (a.roomId === r.id) a.resolve?.('deny'); roomState(r, 'stopped'); return json({ ok: true }); }
    if (act === 'next') { r.ctl.step = true; return json({ ok: true }); }
  }
  if (p === '/gamemode') { if (m === 'PUT') { gamemode = { ...gamemode, ...body, limits: { ...gamemode.limits, ...body.limits } }; } return json(gamemode); }
  if (p === '/kill') { for (const s of sessions) if (s.state === 'running' || s.state === 'waiting_approval') { s.cancel = true; for (const a of approvals.values()) a.resolve?.('deny'); } return json({ ok: true }); }
  err(404, 'not_found', `Rota não implementada no mock: ${m} ${p}`);
});
const caps = (v) => ({ list: true, history: true, resume: true, liveAttach: false, approvals: true, cancel: true, steer: v, models: true, quota: v, usage: true, attachments: true, fork: false, commands: true });
let cpu = 22;
const tele = () => ({ cpuPercent: Math.round((cpu = Math.max(3, Math.min(97, cpu + (Math.random() - 0.5) * 14)))), memUsedPercent: 61, gameMode: gamemode, uptimeSec: 86400 * 2 + 3600, platform: 'win32' });
setInterval(() => emit({ type: 'host.telemetry', telemetry: tele() }), 5000);

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, sock, head) => {
  if (!req.url.startsWith('/v1/events') || !isAuthed(req)) { sock.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return sock.destroy(); }
  const after = Number(new URL(req.url, 'http://x').searchParams.get('after') ?? 0);
  wss.handleUpgrade(req, sock, head, (ws) => {
    ws.send(JSON.stringify({ type: 'hello', lastSeq: seq }));
    if (after && log.length && log[0].seq > after + 1) ws.send(JSON.stringify({ type: 'gap', firstSeq: log[0].seq }));
    else if (after) for (const e of log) if (e.seq > after) ws.send(JSON.stringify(e));
    clients.add(ws); ws.on('close', () => clients.delete(ws));
    const t = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'ping', t: now() })), 20_000); ws.on('close', () => clearInterval(t));
    ws.on('message', () => {});
  });
});

{ const proj = projects[0];
  const g = roomCreate({ title: 'Loja — carrinho', participants: [
    { provider: 'claude', name: 'Opus', model: 'opus', role: 'Arquiteto', canWrite: true },
    { provider: 'antigravity', name: 'Neon', model: 'gemini-4-neon', role: 'Arquiteto', canWrite: true },
    { provider: 'codex', name: 'Sol', model: 'gpt-6.2-sol', role: 'Programador', canWrite: true }], settings: { approval: 'all' } }, proj);
  const P = (n) => g.participants.find((x) => x.name === n);
  rmsg(g, { kind: 'user' }, 'Preciso de um carrinho com cupom de desconto. Planejem e façam.');
  rmsg(g, { kind: 'participant', participantId: P('Opus').id, provider: 'claude', name: 'Opus' }, 'Proposta: `cart.ts` guarda os itens e `coupon.ts` valida. **Neon**, revisa o plano? **Sol** implementa.', 1);
  rmsg(g, { kind: 'participant', participantId: P('Neon').id, provider: 'antigravity', name: 'Neon' }, 'Concordo. Só valide cupom expirado no servidor, nunca no cliente.', 1);
  rmsg(g, { kind: 'participant', participantId: P('Sol').id, provider: 'codex', name: 'Sol' }, 'Pronto: 14 testes passando. Cupom expirado responde 410.', 2);
  g.lastMessagePreview = 'Opus: Proposta: cart.ts guarda itens, coupon.ts valida.'; g.updatedAt = now() - 3 * 60e3;
  const g2 = roomCreate({ title: 'Bot do Discord', participants: [{ provider: 'codex', name: 'Sol', model: 'gpt-6.2-sol' }, { provider: 'claude', name: 'Haiku', model: 'haiku' }] }, projects[1]);
  g2.lastMessagePreview = 'Sol: Pronto, subi o comando /ping'; g2.updatedAt = now() - 30 * 3600e3; }
server.listen(PORT, '127.0.0.1', () => console.log(`mock-host em http://127.0.0.1:${PORT}  código de pareamento: ${PAIR_CODE}${OPEN ? '  (modo --open: sem pareamento)' : ''}`));
