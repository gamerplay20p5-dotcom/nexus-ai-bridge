// E2E real: pareia um "celular" (cliente Node), conversa com as 3 IAs via host, testa aprovação allow/deny.
import { homedir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
const LOCAL = 'http://127.0.0.1:4477';
const BASE = process.env.BASE || 'https://your-pc.your-tailnet.ts.net';
const WS = BASE.replace(/^http/, 'ws');
const TW = homedir() + '\\NexusTestWorkspace';
let cookie = '';
const H = (extra = {}) => ({ 'content-type': 'application/json', 'x-nexus-client': 'pwa', ...(cookie ? { cookie } : {}), ...extra });
const j = async (url, opt = {}) => { const r = await fetch(url, { ...opt, headers: H(opt.headers) }); const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { r, b }; };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- pareamento (start/approve só em loopback; redeem/status pelo tailnet HTTPS)
const start = await j(LOCAL + '/v1/pairing/start', { method: 'POST', body: '{}' });
ok(start.r.ok && start.b.code, 'pairing/start (loopback) -> código');
const redeem = await j(BASE + '/v1/pairing/redeem', { method: 'POST', body: JSON.stringify({ code: start.b.code, deviceName: 'e2e-teste' }) });
ok(redeem.r.ok && redeem.b.requestId, 'redeem via HTTPS tailnet');
const reuse = await j(BASE + '/v1/pairing/redeem', { method: 'POST', body: JSON.stringify({ code: start.b.code, deviceName: 'reuso' }) });
ok(!reuse.r.ok, 'código de uso único: reuso rejeitado (' + reuse.r.status + ')');
const noAuth = await j(BASE + '/v1/sessions');
ok(noAuth.r.status === 401, 'sem pareamento -> 401');
const remoteLoop = await j(BASE + '/v1/pairing/start', { method: 'POST', body: '{}' });
ok(!remoteLoop.r.ok, 'pairing/start via tailnet recusado (' + remoteLoop.r.status + ')');
await j(LOCAL + `/v1/pairing/requests/${redeem.b.requestId}/approve`, { method: 'POST', body: '{}' });
const st = await fetch(BASE + `/v1/pairing/status/${redeem.b.requestId}`, { headers: H() });
cookie = (st.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
const stb = await st.json();
ok(stb.state === 'approved' && cookie.includes('nexus_dev'), 'aprovado no PC -> cookie de dispositivo');
const me = await j(BASE + '/v1/me'); ok(me.r.ok, 'GET /v1/me autenticado');

// --- projeto
let proj = await j(BASE + '/v1/projects', { method: 'POST', body: JSON.stringify({ path: TW, name: 'NexusTestWorkspace' }) });
if (!proj.r.ok) proj = { b: (await j(BASE + '/v1/projects')).b.find?.((p) => /NexusTest/i.test(p.name)) };
const projectId = proj.b?.id; ok(!!projectId, 'projeto cadastrado');
const outside = await j(BASE + '/v1/projects', { method: 'POST', body: JSON.stringify({ path: 'C:\\Windows' }) });
ok(!outside.r.ok, 'pasta fora das raízes recusada (' + outside.r.status + ')');

// --- WS
const events = [];
const ws = new WebSocket(WS + '/v1/events?after=0', { headers: { cookie } });
ws.onmessage = (m) => { try { events.push(JSON.parse(m.data)); } catch {} };
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws erro')); setTimeout(() => rej(new Error('ws timeout')), 15000); });
ok(true, 'WebSocket conectado via wss');
const waitFor = async (pred, ms, label) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = events.find(pred); if (e) return e; await sleep(250); } console.log('  (timeout: ' + label + ')'); return null; };

const providers = (await j(BASE + '/v1/providers')).b;
console.log('providers:', providers.map((p) => `${p.provider}:${p.installed ? 'ok' : 'ausente'}/${p.loggedIn}`).join(' '));

async function conversar(provider, extra = {}) {
  const c = await j(BASE + '/v1/sessions', { method: 'POST', body: JSON.stringify({ provider, projectId, title: 'e2e ' + provider, ...extra }) });
  ok(c.r.ok && c.b.id, `${provider}: sessão criada`); if (!c.b.id) return null;
  const id = c.b.id; ws.send(JSON.stringify({ type: 'subscribe', sessionId: id, after: events.at(-1)?.seq ?? 0 }));
  ok((c.b.options?.length ?? 0) > 0, `${provider}: opções (modelo/esforço/modo) = ${(c.b.options || []).map((o) => o.id).join(',')}`);
  ok((c.b.commands?.length ?? 0) > 0, `${provider}: ${c.b.commands?.length} slash commands/skills`);
  return id;
}
async function enviar(id, text, tag) {
  const mark = events.length; const cmid = crypto.randomUUID();
  const s = await j(BASE + `/v1/sessions/${id}/messages`, { method: 'POST', body: JSON.stringify({ clientMessageId: cmid, text }) });
  const dup = await j(BASE + `/v1/sessions/${id}/messages`, { method: 'POST', body: JSON.stringify({ clientMessageId: cmid, text }) });
  ok(s.r.status === 202 && dup.r.ok, `${tag}: enviado (202) e reenvio idempotente (${dup.r.status})`);
  return mark;
}
const evs = (id, mark) => events.slice(mark).filter((e) => e.sessionId === id).map((e) => e.event);

for (const [provider, extra] of [['codex', { mode: 'read-only' }], ['claude', { mode: 'plan' }], ['antigravity', {}]]) {
  const id = await conversar(provider, extra); if (!id) continue;
  const mark = await enviar(id, 'Responda apenas com a palavra PONG', provider);
  await waitFor((e) => e.sessionId === id && e.event.type === 'turn.state' && e.event.state === 'idle' && events.indexOf(e) >= mark, 180000, provider + ' idle');
  const es = evs(id, mark);
  const final = es.filter((e) => e.type === 'message.completed').map((e) => e.text).join(' ');
  ok(es.some((e) => e.type === 'message.delta' || e.type === 'message.completed'), `${provider}: streaming recebido`);
  ok(/PONG/i.test(final), `${provider}: resposta "${final.slice(0, 40).replace(/\n/g, ' ')}"`);
  const msgs = await j(BASE + `/v1/sessions/${id}/messages`);
  ok(msgs.r.ok, `${provider}: histórico lido (${(msgs.b.messages || []).length} msgs)`);
  // continuação na mesma sessão
  const m2 = await enviar(id, 'Qual foi a palavra que pedi na mensagem anterior? Responda só a palavra.', provider + '(2ª)');
  await waitFor((e) => e.sessionId === id && e.event.type === 'turn.state' && e.event.state === 'idle' && events.indexOf(e) >= m2, 180000, provider + ' idle 2');
  ok(/PONG/i.test(evs(id, m2).filter((e) => e.type === 'message.completed').map((e) => e.text).join(' ')), `${provider}: continuação lembrou o contexto`);
}

// --- aprovação pelo "celular" (Codex em modo workspace)
for (const decision of ['allow', 'deny']) {
  const f = `${TW}\\aprovado.txt`; if (existsSync(f)) rmSync(f);
  const id = await conversar('codex', { mode: 'workspace' }); if (!id) continue;
  const mark = await enviar(id, 'Crie o arquivo aprovado.txt contendo a palavra ok nesta pasta.', 'codex-aprovação-' + decision);
  const ap = await waitFor((e) => e.sessionId === id && e.event.type === 'approval.requested' && events.indexOf(e) >= mark, 180000, 'approval.requested');
  ok(!!ap, `aprovação ${decision}: approval.requested chegou ao celular (${ap?.event.approval?.title}: ${(ap?.event.approval?.detail || '').slice(0, 60)})`);
  if (ap) {
    const d = await j(BASE + `/v1/approvals/${ap.event.approval.approvalId}/decision`, { method: 'POST', body: JSON.stringify({ decision }) });
    ok(d.r.ok, `aprovação ${decision}: decisão aceita`);
    const again = await j(BASE + `/v1/approvals/${ap.event.approval.approvalId}/decision`, { method: 'POST', body: JSON.stringify({ decision }) });
    ok(again.r.status === 409, 'decisão repetida -> 409');
    await waitFor((e) => e.sessionId === id && e.event.type === 'turn.state' && e.event.state === 'idle' && events.indexOf(e) >= mark, 180000, 'idle');
    await sleep(1500);
    ok(decision === 'allow' ? existsSync(f) : !existsSync(f), `aprovação ${decision}: arquivo ${decision === 'allow' ? 'criado' : 'NÃO criado'}`);
    if (existsSync(f)) rmSync(f);
  }
}

// --- revogação
const devs = (await j(BASE + '/v1/devices')).b; const mine = (devs.items || devs).find?.((d) => d.id === me.b.deviceId);
const rv = await j(BASE + `/v1/devices/${me.b.deviceId}`, { method: 'DELETE' });
ok(rv.r.ok, 'dispositivo revogado');
const after = await j(BASE + '/v1/sessions'); ok(after.r.status === 401, 'após revogar -> 401');
ws.close(); console.log(process.exitCode ? 'ALGUMA VERIFICAÇÃO FALHOU' : 'E2E COMPLETO OK'); process.exit(process.exitCode || 0);
