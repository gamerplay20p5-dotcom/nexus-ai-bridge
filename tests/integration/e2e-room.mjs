// E2E real de SALA: Codex + Claude + Antigravity debatendo no mesmo chat, via host real + HTTPS tailnet.
const LOCAL = 'http://127.0.0.1:4477';
const BASE = process.env.BASE || 'https://your-pc.your-tailnet.ts.net';
const TW = homedir() + '\\NexusTestWorkspace';
let cookie = '';
const H = (x = {}) => ({ 'content-type': 'application/json', 'x-nexus-client': 'pwa', ...(cookie ? { cookie } : {}), ...x });
const j = async (u, o = {}) => { const r = await fetch(u, { ...o, headers: H(o.headers) }); const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { r, b }; };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const st0 = await j(LOCAL + '/v1/pairing/start', { method: 'POST', body: '{}' });
const rd = await j(BASE + '/v1/pairing/redeem', { method: 'POST', body: JSON.stringify({ code: st0.b.code, deviceName: 'e2e-sala' }) });
await j(LOCAL + `/v1/pairing/requests/${rd.b.requestId}/approve`, { method: 'POST', body: '{}' });
const st = await fetch(BASE + `/v1/pairing/status/${rd.b.requestId}`, { headers: H() });
cookie = (st.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
const me = await j(BASE + '/v1/me'); ok(me.r.ok, 'pareado');
const pol = await j(BASE + '/v1/policy'); console.log('política atual:', JSON.stringify(pol.b.approval), '| memória:', JSON.stringify(pol.b.memory), '| agentes:', JSON.stringify(pol.b.agents));
ok(pol.b.approval?.default === 'ask', 'política padrão = ask (nada liberado por engano)');

const projs = (await j(BASE + '/v1/projects')).b; const proj = (projs.items || projs).find((p) => /NexusTest/i.test(p.name));
ok(!!proj, `projetos listados: ${(projs.items || projs).length}`);

const events = [];
const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/v1/events?after=0', { headers: { cookie } });
ws.onmessage = (m) => { try { events.push(JSON.parse(m.data)); } catch {} };
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')); setTimeout(() => rej(new Error('ws timeout')), 15000); });

for (const r of ((await j(BASE + '/v1/rooms')).b.items || (await j(BASE + '/v1/rooms')).b || [])) { if (r.state === 'running' || r.state === 'paused') await j(BASE + '/v1/rooms/' + r.id + '/stop', { method: 'POST', body: '{}' }); }
const decided = [];
const handleApprovals = async (roomId) => {
  const ap = (await j(BASE + '/v1/approvals')).b; for (const a of (ap.items || ap)) {
    if (a.roomId !== roomId || decided.includes(a.approvalId)) continue; decided.push(a.approvalId);
    const readOnly = /Get-ChildItem|Get-Content|\bdir\b|\bls\b|\bcat\b|\btype\b|Select-String|findstr|rg |grep/i.test(a.detail) && !/Remove|Set-Content|Out-File|>|del |rm /i.test(a.detail);
    const d = await j(BASE + '/v1/approvals/' + a.approvalId + '/decision', { method: 'POST', body: JSON.stringify({ decision: readOnly ? 'allow' : 'deny' }) });
    console.log('  aprovação de sala (' + a.participantName + '): ' + (readOnly ? 'PERMITIDA' : 'NEGADA') + ' -> ' + a.detail.slice(0, 90).replace(/\s+/g, ' '));
  }
};
const mk = await j(BASE + '/v1/rooms', { method: 'POST', body: JSON.stringify({
  title: 'e2e debate', projectId: proj.id,
  participants: [
    { provider: 'claude', name: 'Claude', model: 'haiku', mode: 'plan', role: 'revisor crítico', canWrite: false },
    { provider: 'codex', name: 'Codex', model: 'gpt-5.6-luna', effort: 'low', mode: 'read-only', role: 'implementador', canWrite: false },
    { provider: 'antigravity', name: 'Agy', model: 'claude-sonnet-5-5', effort: 'low', mode: 'plan', role: 'pesquisador', canWrite: false },
  ],
  settings: { style: 'debate', maxRounds: 2, maxTotalTurns: 6, maxCharsPerTurn: 500, stopOnConsensus: true },
}) });
ok(mk.r.status < 300 && mk.b.id, `sala criada (${mk.r.status}) ${mk.b?.error?.message || ''}`);
const roomId = mk.b.id;
const msg = await j(BASE + `/v1/rooms/${roomId}/messages`, { method: 'POST', body: JSON.stringify({ clientMessageId: crypto.randomUUID(), text: 'Vamos debater: o arquivo soma.js desta pasta deveria validar tipos dos argumentos? Cada um dê opinião curta e comente a dos outros.' }) });
ok(msg.r.status < 300, `mensagem do usuário aceita (${msg.r.status})`);

const t0 = Date.now(); let state = '';
while (Date.now() - t0 < 600000) {
  await handleApprovals(roomId); const r = await j(BASE + `/v1/rooms/${roomId}`); state = r.b.state;
  if (['idle', 'limit_reached', 'paused', 'stopped'].includes(state) && Date.now() - t0 > 5000) break; await sleep(4000);
}
const room = (await j(BASE + `/v1/rooms/${roomId}`)).b;
const msgs = (room.messages || []).slice().sort((a, b) => a.seq - b.seq);
console.log(`estado final: ${room.state} | turnos: ${room.usage?.turns} | rodadas: ${room.usage?.rounds} | ${Math.round((Date.now() - t0) / 1000)}s`);
for (const m of msgs) console.log(`  [${m.speaker.kind === 'user' ? 'Você' : m.speaker.kind === 'system' ? 'sistema' : m.speaker.name}] ${m.text.replace(/\s+/g, ' ').slice(0, 130)}`);
const who = new Set(msgs.filter((m) => m.speaker.kind === 'participant').map((m) => m.speaker.name));
ok(['Claude', 'Codex', 'Agy'].every((n) => who.has(n)), `as 3 IAs falaram: ${[...who].join(', ')}`);
const refs = msgs.filter((m) => m.speaker.kind === 'participant' && ['Claude', 'Codex', 'Agy'].some((n) => n !== m.speaker.name && new RegExp(n, 'i').test(m.text)));
ok(refs.length > 0, `IAs citaram/responderam umas às outras (${refs.length} falas)`);
ok(events.some((e) => e.roomId === roomId && e.event?.type === 'room.message.delta'), 'streaming room.message.delta recebido');
ok(events.some((e) => e.event?.type === 'room.turn.started'), 'room.turn.started recebido');
ok(['idle', 'limit_reached'].includes(room.state), `sala terminou sozinha (${room.state})`);
ok((room.usage?.turns ?? 99) <= 6, 'limite maxTotalTurns respeitado');
const pend = (await j(BASE + '/v1/approvals')).b; console.log('aprovações pendentes:', (pend.items || pend).length);

// sessões ocultas não poluem Chats
const chats = (await j(BASE + '/v1/sessions?limit=200')).b.items;
ok(!chats.some((s) => /e2e debate|sala/i.test(s.title) && s.roomId), 'sessões da sala ocultas em Chats');

await j(BASE + `/v1/devices/${me.b.deviceId}`, { method: 'DELETE' });
ws.close(); console.log(process.exitCode ? 'ALGUMA VERIFICAÇÃO FALHOU' : 'E2E SALA OK'); process.exit(process.exitCode || 0);
