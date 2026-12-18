import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { createHost } from '../src/app.ts';
import { createLogger, maskSecrets } from '../src/log.ts';
import { FakeAdapter } from './fake-adapter.ts';
import { makeEnv, openWs, pairDevice, tmp, until, wait, type Env } from './helpers.ts';

const envs: Env[] = [];
async function newEnv(over: Parameters<typeof makeEnv>[0] = {}): Promise<Env> {
  const e = await makeEnv(over);
  envs.push(e);
  return e;
}
after(async () => { for (const e of envs) await e.host.close(); });

async function authed(over: Parameters<typeof makeEnv>[0] = {}): Promise<Env> {
  const e = await newEnv(over);
  e.cookie = (await pairDevice(e)).cookie;
  return e;
}
async function mkSession(e: Env): Promise<string> {
  const r = await e.req('POST', '/v1/sessions', { provider: 'codex', cwd: join(e.root, 'proj'), title: 't' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.id;
}

describe('pareamento', () => {
  it('fluxo completo gera cookie HttpOnly/SameSite=Strict e só guarda hash', async () => {
    const e = await newEnv();
    const { json: start } = await e.req('POST', '/v1/pairing/start', {});
    assert.match(start.code, /^[A-Z2-9]{8}$/);
    assert.ok(start.qrSvg.includes('<svg'));
    const red = await e.req('POST', '/v1/pairing/redeem', { code: start.code, deviceName: 'Pixel' });
    assert.equal(red.status, 200);
    const pend = await e.req('GET', `/v1/pairing/status/${red.json.requestId}`);
    assert.equal(pend.json.state, 'pending');
    assert.equal((await e.req('GET', '/v1/me')).status, 401);
    await e.req('POST', `/v1/pairing/requests/${red.json.requestId}/approve`, {});
    const ok = await e.req('GET', `/v1/pairing/status/${red.json.requestId}`);
    assert.equal(ok.json.state, 'approved');
    const sc = String(ok.headers['set-cookie']);
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Strict/);
    // segunda leitura não reentrega o token
    const again = await e.req('GET', `/v1/pairing/status/${red.json.requestId}`);
    assert.equal(again.headers['set-cookie'], undefined);
    e.cookie = sc.split(';')[0]!;
    const me = await e.req('GET', '/v1/me');
    assert.equal(me.json.deviceName, 'Pixel');
    const token = decodeURIComponent(e.cookie.split('=')[1]!);
    const rows = e.host.ctx.db.prepare('SELECT token_hash FROM devices').all() as { token_hash: string }[];
    assert.ok(rows.every((r) => r.token_hash !== token && r.token_hash.length === 64));
  });

  it('código reutilizado é recusado', async () => {
    const e = await newEnv();
    const { json: s } = await e.req('POST', '/v1/pairing/start', {});
    assert.equal((await e.req('POST', '/v1/pairing/redeem', { code: s.code, deviceName: 'a' })).status, 200);
    const second = await e.req('POST', '/v1/pairing/redeem', { code: s.code, deviceName: 'b' });
    assert.equal(second.status, 400);
    assert.equal(second.json.error.code, 'invalid_code');
  });

  it('código expirado é recusado', async () => {
    const e = await newEnv({ pairing: { ttlMs: 40 } });
    const { json: s } = await e.req('POST', '/v1/pairing/start', {});
    await wait(80);
    assert.equal((await e.req('POST', '/v1/pairing/redeem', { code: s.code, deviceName: 'a' })).status, 400);
  });

  it('rate limit por IP', async () => {
    const e = await newEnv();
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await e.req('POST', '/v1/pairing/redeem', { code: 'ZZZZZZZZ', deviceName: 'x' })).status;
    assert.equal(last, 429);
  });

  it('rotas locais rejeitam acesso não-loopback e proxy (X-Forwarded-For)', async () => {
    const e = await newEnv();
    const remote = await e.host.app.inject({ method: 'POST', url: '/v1/pairing/start', remoteAddress: '100.64.0.9', headers: { 'x-nexus-client': 'pwa' } });
    assert.equal(remote.statusCode, 403);
    const proxied = await e.req('POST', '/v1/pairing/start', {}, { 'x-forwarded-for': '100.64.0.9' });
    assert.equal(proxied.status, 403);
    const page = await e.host.app.inject({ method: 'GET', url: '/pair', headers: { 'x-forwarded-for': '1.2.3.4' } });
    assert.equal(page.statusCode, 403);
    const okPage = await e.host.app.inject({ method: 'GET', url: '/pair' });
    assert.equal(okPage.statusCode, 200);
    assert.match(okPage.body, /Parear/);
  });

  it('mutação sem X-Nexus-Client é bloqueada e Host estranho é rejeitado', async () => {
    const e = await authed();
    const r = await e.host.app.inject({ method: 'POST', url: '/v1/sessions/sync', headers: { cookie: e.cookie } });
    assert.equal(r.statusCode, 403);
    const h = await e.host.app.inject({ method: 'GET', url: '/v1/health', headers: { host: 'evil.example.com' } });
    assert.equal(h.statusCode, 421);
  });
});

describe('revogação', () => {
  it('revoga na hora e derruba o WS', async () => {
    const e = await authed();
    const { json: me } = await e.req('GET', '/v1/me');
    const { closed } = await openWs(e, '/v1/events');
    const other = await pairDevice(e, 'Outro'); // segundo aparelho revoga o primeiro
    const saved = e.cookie;
    e.cookie = other.cookie;
    const del = await e.req('DELETE', `/v1/devices/${me.deviceId}`);
    assert.equal(del.status, 200);
    assert.equal(await closed, 4401);
    e.cookie = saved;
    assert.equal((await e.req('GET', '/v1/me')).status, 401);
  });
});

describe('paths', () => {
  it('bloqueia fora das raízes, travessia, junction e arquivos sensíveis', async () => {
    const e = await authed();
    const outside = tmp('nexus-outside-');
    assert.equal((await e.req('POST', '/v1/projects', { path: outside })).status, 403);
    assert.equal((await e.req('POST', '/v1/projects', { path: join(e.root, 'proj', '..', '..') })).status, 403);
    assert.equal((await e.req('POST', '/v1/projects', { path: 'relativo' })).status, 400);
    // junction dentro da raiz apontando para fora
    symlinkSync(outside, join(e.root, 'escape'), 'junction');
    assert.equal((await e.req('POST', '/v1/projects', { path: join(e.root, 'escape') })).status, 403);
    const list = await e.req('GET', `/v1/fs/list?path=${encodeURIComponent(e.root)}`);
    assert.equal(list.status, 200);
    assert.ok(!list.json.entries.some((x: any) => x.name === 'escape'));
    // projeto válido + diff
    const p = await e.req('POST', '/v1/projects', { path: join(e.root, 'proj') });
    assert.equal(p.status, 201);
    const id = p.json.id;
    writeFileSync(join(e.root, 'proj', '.env'), 'SECRET=1');
    assert.equal((await e.req('GET', `/v1/projects/${id}/diff?path=.env`)).status, 403);
    assert.equal((await e.req('GET', `/v1/projects/${id}/diff?path=${encodeURIComponent('..\\..\\x')}`)).status, 400);
    assert.equal((await e.req('GET', `/v1/projects/${id}/diff?path=${encodeURIComponent('../x')}`)).status, 400);
    assert.equal((await e.req('GET', `/v1/projects/${id}/diff?path=${encodeURIComponent('C:\\Windows\\win.ini')}`)).status, 400);
    assert.equal((await e.req('GET', `/v1/projects/${id}/diff?path=${encodeURIComponent('escape/a.txt')}`)).status < 500, true);
    mkdirSync(join(e.root, 'proj', 'sub'), { recursive: true });
    symlinkSync(outside, join(e.root, 'proj', 'sub', 'out'), 'junction');
    writeFileSync(join(outside, 'f.txt'), 'x');
    assert.equal((await e.req('GET', `/v1/projects/${id}/diff?path=${encodeURIComponent('sub/out/f.txt')}`)).status, 403);
  });

  it('máscara de segredos nos logs', () => {
    assert.ok(!maskSecrets('Authorization: Bearer abcdefghijklmnop1234').includes('abcdefghijklmnop1234'));
    assert.ok(!maskSecrets('cookie nexus_dev=AAAAAAAAAAAAAAAA').includes('AAAAAAAAAAAAAAAA'));
    assert.ok(!maskSecrets('{"token":"supersecret123"}').includes('supersecret123'));
  });
});

describe('sessões e turnos', () => {
  it('envia mensagem, faz streaming e é idempotente por clientMessageId', async () => {
    const e = await authed();
    const sid = await mkSession(e);
    const body = { clientMessageId: 'c1', text: 'oi' };
    const a = await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, body);
    assert.equal(a.status, 202);
    assert.deepEqual(a.json, { accepted: true, queued: false });
    const b = await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, body);
    assert.deepEqual(b.json, a.json);
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'idle' && e.fake.sendCalls.length === 1);
    await wait(50);
    assert.equal(e.fake.sendCalls.length, 1);
    const hist = await e.req('GET', `/v1/sessions/${encodeURIComponent(sid)}/messages`);
    assert.deepEqual(hist.json.messages.map((m: any) => m.role), ['user', 'assistant']);
    const detail = await e.req('GET', `/v1/sessions/${encodeURIComponent(sid)}`);
    assert.equal(detail.json.state, 'idle');
    assert.ok(detail.json.options.length >= 1);
  });

  it('fila: um escritor por sessão, segunda mensagem fica queued e roda em ordem', async () => {
    const e = await authed();
    const sid = await mkSession(e);
    const u = `/v1/sessions/${encodeURIComponent(sid)}/messages`;
    const r1 = await e.req('POST', u, { clientMessageId: 'q1', text: 'slow um' });
    const r2 = await e.req('POST', u, { clientMessageId: 'q2', text: 'slow dois' });
    assert.equal(r1.json.queued, false);
    assert.equal(r2.json.queued, true);
    await until(() => e.fake.sendCalls.length === 2 && e.host.ctx.sessions.getSummary(sid).state === 'idle', 4000);
    assert.equal(e.fake.maxActive, 1);
    assert.deepEqual(e.fake.sendCalls.map((c) => c.text), ['slow um', 'slow dois']);
  });

  it('opções mudam no próximo turno', async () => {
    const e = await authed();
    const sid = await mkSession(e);
    const put = await e.req('PUT', `/v1/sessions/${encodeURIComponent(sid)}/options`, { model: 'm2' });
    assert.equal(put.json.find((o: any) => o.category === 'model').currentValue, 'm2');
    await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'o1', text: 'x' });
    await until(() => e.fake.sendCalls.length === 1);
    assert.equal(e.fake.sendCalls[0]!.opts.model, 'm2');
  });

  it('limite global de turnos simultâneos', async () => {
    const e = await authed({ config: { maxConcurrentTurns: 1 } });
    const s1 = await mkSession(e);
    const s2 = await mkSession(e);
    await e.req('POST', `/v1/sessions/${encodeURIComponent(s1)}/messages`, { clientMessageId: 'g1', text: 'slow a' });
    await e.req('POST', `/v1/sessions/${encodeURIComponent(s2)}/messages`, { clientMessageId: 'g2', text: 'slow b' });
    await until(() => e.fake.sendCalls.length === 2, 6000);
    assert.equal(e.fake.maxActive, 1);
  });

  it('cancel interrompe o turno', async () => {
    const e = await authed();
    const sid = await mkSession(e);
    await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'h1', text: 'hang' });
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'running');
    assert.equal((await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/cancel`, {})).status, 200);
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'interrupted');
  });

  it('kill switch bloqueia novos turnos e cancela os ativos', async () => {
    const e = await authed();
    const sid = await mkSession(e);
    await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'k1', text: 'hang' });
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'running');
    const k = await e.req('POST', '/v1/kill', {});
    assert.equal(k.json.killed, true);
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'interrupted');
    assert.equal((await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'k2', text: 'x' })).status, 423);
    await e.req('POST', '/v1/kill', { release: true });
    assert.equal((await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'k3', text: 'x' })).status, 202);
  });

  it('sync reconcilia por provider+externalId e updatedAt (não por título)', async () => {
    const fake = new FakeAdapter('codex');
    const e = await authed({ fake });
    const cwd = join(e.root, 'proj');
    fake.sessions = [{ provider: 'codex', externalId: 'x1', cwd, title: 'igual', updatedAt: 1000, origin: 'imported' }, { provider: 'codex', externalId: 'x2', cwd, title: 'igual', updatedAt: 2000, origin: 'imported' }];
    const r = await e.req('POST', '/v1/sessions/sync', {});
    assert.deepEqual(r.json, { added: 2, updated: 0 });
    fake.sessions[0] = { ...fake.sessions[0]!, updatedAt: 5000, title: 'novo' };
    const r2 = await e.req('POST', '/v1/sessions/sync', {});
    assert.deepEqual(r2.json, { added: 0, updated: 1 });
    const list = await e.req('GET', '/v1/sessions?provider=codex');
    assert.equal(list.json.items.length, 2);
    assert.equal(list.json.items[0].id, 'codex:x1');
    // renomear no Nexus não é sobrescrito pelo provedor
    await e.req('PATCH', '/v1/sessions/codex%3Ax1', { title: 'meu titulo', pinned: true });
    fake.sessions[0] = { ...fake.sessions[0]!, updatedAt: 9000, title: 'outro' };
    await e.req('POST', '/v1/sessions/sync', {});
    const one = await e.req('GET', '/v1/sessions/codex%3Ax1');
    assert.equal(one.json.title, 'meu titulo');
    assert.equal(one.json.pinned, true);
  });
});

describe('aprovações', () => {
  async function startApproval(e: Env, id: string) {
    const sid = await mkSession(e);
    await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: id, text: 'approve' });
    await until(() => e.host.ctx.sessions.pendingFor().length === 1);
    return { sid, ap: e.host.ctx.sessions.pendingFor()[0]! };
  }

  it('allow libera o turno', async () => {
    const e = await authed();
    const { sid, ap } = await startApproval(e, 'a1');
    assert.equal(e.host.ctx.sessions.getSummary(sid).state, 'waiting_approval');
    assert.equal((await e.req('GET', '/v1/approvals')).json.length, 1);
    assert.equal((await e.req('POST', `/v1/approvals/${ap.approvalId}/decision`, { decision: 'allow' })).status, 200);
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'idle');
    assert.deepEqual(e.fake.decisions, [{ id: ap.approvalId, d: 'allow' }]);
    assert.equal((await e.req('POST', `/v1/approvals/${ap.approvalId}/decision`, { decision: 'allow' })).status, 409);
  });

  it('deny nega', async () => {
    const e = await authed();
    const { sid, ap } = await startApproval(e, 'a2');
    await e.req('POST', `/v1/approvals/${ap.approvalId}/decision`, { decision: 'deny' });
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'idle');
    assert.equal(e.fake.decisions[0]!.d, 'deny');
  });

  it('timeout nega sozinho e decisão tardia dá 409', async () => {
    const e = await authed({ config: { approvalTimeoutMs: 150 } });
    const { sid, ap } = await startApproval(e, 'a3');
    await until(() => e.host.ctx.sessions.pendingFor().length === 0 && e.host.ctx.sessions.getSummary(sid).state === 'idle');
    assert.equal(e.fake.decisions[0]!.d, 'deny');
    assert.equal((await e.req('POST', `/v1/approvals/${ap.approvalId}/decision`, { decision: 'allow' })).status, 409);
    const row = e.host.ctx.db.prepare('SELECT resolved_by FROM approvals').get() as { resolved_by: string };
    assert.equal(row.resolved_by, 'timeout');
  });
});

describe('websocket', () => {
  it('hello, replay por after, subscribe e gap', async () => {
    const e = await authed({ config: { eventRetention: 5 } });
    const sid = await mkSession(e);
    const { ws, msgs } = await openWs(e, '/v1/events?after=0');
    await until(() => msgs.some((m) => m.type === 'hello'));
    const hello = msgs.find((m) => m.type === 'hello');
    assert.equal(typeof hello.lastSeq, 'number');
    ws.send(JSON.stringify({ type: 'subscribe', sessionId: sid }));
    await wait(30);
    await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'w1', text: 'oi' });
    await until(() => msgs.some((m) => m.event?.type === 'message.completed'));
    const seqs = msgs.filter((m) => m.seq).map((m) => m.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
    assert.ok(msgs.some((m) => m.event?.type === 'message.delta'));
    ws.close();

    // retenção 5 -> after=0 antigo não é gap (after<=0), mas after=1 é
    for (let i = 0; i < 520; i++) e.host.ctx.bus.emit({ type: 'error', code: 'x', message: String(i) });
    const { ws: ws2, msgs: m2 } = await openWs(e, '/v1/events?after=1');
    await until(() => m2.length >= 2);
    assert.equal(m2[0].type, 'hello');
    assert.equal(m2[1].type, 'gap');
    ws2.close();

    // replay normal a partir de um seq recente
    const last = e.host.ctx.bus.lastSeq();
    e.host.ctx.bus.emit({ type: 'error', code: 'y', message: 'novo' });
    const { ws: ws3, msgs: m3 } = await openWs(e, `/v1/events?after=${last}`);
    await until(() => m3.length >= 2);
    assert.equal(m3[1].event.message, 'novo');
    ws3.close();
  });

  it('sem cookie o upgrade é recusado', async () => {
    const e = await newEnv();
    const { msgs, closed } = await openWs(e, '/v1/events', '');
    await closed;
    assert.equal(msgs.length, 0);
  });
});

describe('recuperação', () => {
  it('reiniciar marca turnos running como interrupted, nega aprovações e não reexecuta', async () => {
    const dir = tmp('nexus-rec-');
    const root = tmp('nexus-rec-root-');
    const e1 = await makeEnv({ dir, root });
    e1.cookie = (await pairDevice(e1)).cookie;
    const sid = await mkSession(e1);
    await e1.host.close();
    // simula queda no meio do turno: estado sujo no banco
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(dir, 'nexus.db'));
    db.prepare("UPDATE sessions SET state='running' WHERE id=?").run(sid);
    db.prepare("INSERT INTO approvals(id, adapter_approval_id, session_id, provider, request, status, requested_at, expires_at) VALUES ('zz','zz',?,?,?,?,?,?)")
      .run(sid, 'codex', '{}', 'pending', Date.now(), Date.now() + 100000);
    db.prepare("INSERT INTO idempotency(client_message_id, session_id, status, response, created_at) VALUES ('m-crash', ?, 'running', ?, ?)")
      .run(sid, JSON.stringify({ accepted: true, queued: false }), Date.now());
    db.close();

    const fake2 = new FakeAdapter('codex');
    const e2 = await makeEnv({ dir, root, fake: fake2 });
    envs.push(e2);
    assert.equal(e2.host.ctx.sessions.getSummary(sid).state, 'interrupted');
    assert.equal(e2.host.ctx.sessions.pendingFor().length, 0);
    const ap = e2.host.ctx.db.prepare("SELECT status, resolved_by FROM approvals WHERE id='zz'").get() as { status: string; resolved_by: string };
    assert.deepEqual({ ...ap }, { status: 'deny', resolved_by: 'system' });
    // reenvio com o mesmo clientMessageId NÃO reexecuta
    e2.cookie = (await pairDevice(e2)).cookie;
    const r = await e2.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'm-crash', text: 'repete' });
    assert.equal(r.status, 202);
    await wait(100);
    assert.equal(fake2.sendCalls.length, 0);
  });
});

describe('infra', () => {
  it('provedor ausente aparece como indisponível e health responde', async () => {
    const e = await authed();
    assert.equal((await e.req('GET', '/v1/health')).json.ok, true);
    const prov = await e.req('GET', '/v1/providers');
    assert.equal(prov.json.length, 3);
    assert.equal(prov.json.find((p: any) => p.provider === 'claude').installed, false);
    assert.equal((await e.req('GET', '/v1/providers/claude/models')).status, 503);
    assert.equal((await e.req('GET', '/v1/runs')).status, 501);
    const host = await e.req('GET', '/v1/host');
    assert.equal(host.status, 200);
    assert.equal(typeof host.json.telemetry.cpuPercent, 'number');
    assert.equal((await e.req('PUT', '/v1/gamemode', { enabled: true })).json.enabled, true);
  });

  it('serve página de status quando não há PWA e index quando há', async () => {
    const e = await newEnv();
    const r = await e.host.app.inject({ method: 'GET', url: '/' });
    assert.equal(r.statusCode, 200);
    const dist = tmp('nexus-dist-');
    writeFileSync(join(dist, 'index.html'), '<html>PWA</html>');
    const h = await createHost({ dataDir: tmp('nexus-d2-'), adapters: new Map(), skipPlugins: true, logger: createLogger(null), distDir: dist, config: { allowedRoots: [dist], port: 0 } });
    const spa = await h.app.inject({ method: 'GET', url: '/qualquer/rota' });
    assert.match(spa.body, /PWA/);
    assert.equal((await h.app.inject({ method: 'GET', url: '/v1/nada' })).statusCode, 401);
    assert.equal((await h.app.inject({ method: 'GET', url: '/../../etc/passwd' })).statusCode < 500, true);
    await h.close();
  });
});

describe('orquestrador real (plugin)', () => {
  it('carrega @nexus/orchestrator, serve /v1/team/roles e respeita modo jogo', async () => {
    const dir = tmp('nexus-orch-');
    const root = tmp('nexus-orch-root-');
    const host = await createHost({ dataDir: dir, adapters: new Map([['codex', new FakeAdapter('codex')]]), logger: createLogger(null), config: { allowedRoots: [root], port: 0 } });
    try {
      assert.ok(host.ctx.orchestration.instance, host.ctx.orchestration.reason);
      const e = { host } as unknown as Env;
      const { cookie } = await pairDevice(Object.assign(e, { cookie: '', async req(m: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
        const r = await host.app.inject({ method: m as 'GET', url, payload: body === undefined ? undefined : JSON.stringify(body), headers: { 'x-nexus-client': 'pwa', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } });
        let json: any = null; try { json = r.json(); } catch { /* */ }
        return { status: r.statusCode, json, headers: r.headers };
      } }));
      const r = await host.app.inject({ method: 'GET', url: '/v1/team/roles', headers: { cookie } });
      assert.equal(r.statusCode, 200);
      assert.ok(r.json().length >= 3);
      const gm = await host.app.inject({ method: 'GET', url: '/v1/gamemode', headers: { cookie } });
      assert.equal(gm.json().enabled, false);
    } finally {
      await host.close();
    }
  });
});

describe('sync em segundo plano', () => {
  it('pula o provedor com turno em curso e aplica backoff após falha', async () => {
    const fake = new FakeAdapter('codex');
    let calls = 0;
    let fail = false;
    fake.listSessions = async () => { calls++; if (fail) throw new Error('timeout em thread/list'); return []; };
    const e = await authed({ fake });
    const sid = await mkSession(e);
    await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/messages`, { clientMessageId: 'sy1', text: 'hang' });
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'running');
    await e.host.ctx.sessions.sync({ background: true });
    assert.equal(calls, 0); // turno em curso: não compete
    await e.req('POST', `/v1/sessions/${encodeURIComponent(sid)}/cancel`, {});
    await until(() => e.host.ctx.sessions.getSummary(sid).state === 'interrupted');
    await e.host.ctx.sessions.sync({ background: true });
    assert.equal(calls, 1);
    fail = true;
    await e.host.ctx.sessions.sync({ background: true });
    assert.equal(calls, 2);
    await e.host.ctx.sessions.sync({ background: true });
    assert.equal(calls, 2); // backoff
    await e.host.ctx.sessions.sync(); // manual ignora o backoff
    assert.equal(calls, 3);
  });
});
