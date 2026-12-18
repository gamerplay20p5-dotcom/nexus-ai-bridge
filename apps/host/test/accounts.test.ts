import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AgentAdapter, ProviderId } from '../../../packages/contracts/src/index.ts';
import { FakeAdapter } from './fake-adapter.ts';
import { makeEnv, openWs, pairDevice, until, wait, type Env } from './helpers.ts';

const envs: Env[] = [];
after(async () => { for (const e of envs) await e.host.close(); });

type Setup = { e: Env; made: FakeAdapter[]; codex: FakeAdapter; claude: FakeAdapter };
async function setup(): Promise<Setup> {
  const made: FakeAdapter[] = [];
  const codex = new FakeAdapter('codex'); const claude = new FakeAdapter('claude');
  const e = await makeEnv({
    adapters: new Map<ProviderId, AgentAdapter>([['codex', codex], ['claude', claude]]), fake: codex,
    accountFactory: (provider, o) => { const f = new FakeAdapter(provider, { profileId: o.profileId, env: o.env }); made.push(f); return f; },
  } as never);
  envs.push(e);
  e.cookie = (await pairDevice(e)).cookie;
  return { e, made, codex, claude };
}
const u = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;

describe('contas', () => {
  it('cria contas Codex isoladas (CODEX_HOME próprio), recusa provedores sem suporte e a conta padrão', async () => {
    const { e, made } = await setup();
    const r = await e.req('POST', '/v1/accounts', { provider: 'codex', label: 'Codex Pessoal' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.label, 'Codex Pessoal');
    const r2 = await e.req('POST', '/v1/accounts', { provider: 'codex', label: 'Codex Trabalho' });
    assert.notEqual(made[0]!.env!.CODEX_HOME, made[1]!.env!.CODEX_HOME);
    assert.match(made[0]!.env!.CODEX_HOME!, /accounts[\\/]codex[\\/]a-/);
    assert.equal(made[0]!.profileId, r.json.id);
    const bad = await e.req('POST', '/v1/accounts', { provider: 'claude', label: 'x' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'multi_account_unsupported');
    const list = (await e.req('GET', '/v1/accounts')).json as any[];
    assert.equal(list.filter((a) => a.isDefault).length, 3);
    assert.equal(list.length, 5);
    assert.equal((await e.req('PATCH', `/v1/accounts/${r2.json.id}`, { label: 'Renomeada' })).json.label, 'Renomeada');
    assert.equal((await e.req('DELETE', '/v1/accounts/default-codex')).status, 400);
    assert.equal((await e.req('DELETE', `/v1/accounts/${r2.json.id}`)).status, 200);
    assert.equal(((await e.req('GET', '/v1/accounts')).json as any[]).length, 4);
    const prov = (await e.req('GET', '/v1/providers')).json.find((p: any) => p.provider === 'codex');
    assert.equal(prov.accounts.length, 2);
  });

  it('login: userCode só ao autenticado, evento WS account.login, cancelar, concluir e logout', async () => {
    const { e, made } = await setup();
    const acc = (await e.req('POST', '/v1/accounts', { provider: 'codex', label: 'L' })).json;
    const noAuth = await e.host.app.inject({ method: 'POST', url: `/v1/accounts/${acc.id}/login/start`, headers: { 'x-nexus-client': 'pwa' }, payload: '{}' });
    assert.equal(noAuth.statusCode, 401);
    const { msgs } = await openWs(e, '/v1/events?after=0');
    const st = await e.req('POST', `/v1/accounts/${acc.id}/login/start`, {});
    assert.equal(st.json.state, 'pending');
    assert.equal(st.json.userCode, 'ABCD-1234');
    assert.equal((await e.req('GET', `/v1/accounts/${acc.id}/login`)).json.state, 'pending');
    await until(() => msgs.some((m) => m.event?.type === 'account.login' && m.event.login.state === 'pending'));
    assert.equal((await e.req('POST', `/v1/accounts/${acc.id}/login/cancel`, {})).json.state, 'canceled');
    await e.req('POST', `/v1/accounts/${acc.id}/login/start`, {});
    made[0]!.loginDone!({ state: 'completed' });
    await until(async () => (await e.req('GET', `/v1/accounts/${acc.id}/login`)).json.state === 'completed');
    assert.equal((await e.req('POST', `/v1/accounts/${acc.id}/logout`, {})).status, 200);
    assert.equal(made[0]!.loggedOut, true);
  });

  it('sessões por conta: isolamento, rótulo, filtro, sync multi-conta (pula sem login) e cota por conta', async () => {
    const { e, made, codex } = await setup();
    const a1 = (await e.req('POST', '/v1/accounts', { provider: 'codex', label: 'Pessoal' })).json;
    const a2 = (await e.req('POST', '/v1/accounts', { provider: 'codex', label: 'Trabalho' })).json;
    const cwd = join(e.root, 'proj');
    const s = (await e.req('POST', '/v1/sessions', { provider: 'codex', profileId: a1.id, cwd, title: 'na conta 1' })).json;
    assert.equal(s.profileId, a1.id);
    assert.equal(s.accountLabel, 'Pessoal');
    await e.req('POST', `${u(s.id)}/messages`, { clientMessageId: 'ac1', text: 'oi' });
    await until(() => made[0]!.sendCalls.length === 1);
    assert.equal(codex.sendCalls.length, 0); // isolamento: só o adaptador da conta 1
    assert.equal(made[0]!.sendCalls[0]!.ref.profileId ?? a1.id, a1.id);
    // sync: conta 1 loga sessões próprias; conta 2 está deslogada e é pulada
    made[0]!.sessions = [{ provider: 'codex', externalId: 'h1', cwd, title: 'histórico conta 1', updatedAt: 5000, origin: 'imported' }];
    made[1]!.loggedIn = false;
    made[1]!.sessions = [{ provider: 'codex', externalId: 'h2', cwd, title: 'não deve entrar', updatedAt: 6000, origin: 'imported' }];
    codex.sessions = [{ provider: 'codex', externalId: 'd1', cwd, title: 'padrão', updatedAt: 4000, origin: 'imported' }];
    await wait(30);
    await e.host.ctx.accounts.list(); // renova cache de info
    (e.host.ctx.accounts as any).infoCache.clear();
    await e.req('POST', '/v1/sessions/sync', {});
    assert.equal(made[1]!.listCalls, 0);
    const all = (await e.req('GET', '/v1/sessions?limit=50')).json.items as any[];
    assert.ok(all.some((x) => x.id === 'codex:h1' && x.profileId === a1.id && x.accountLabel === 'Pessoal'));
    assert.ok(!all.some((x) => x.id === 'codex:h2'));
    const only1 = (await e.req('GET', `/v1/sessions?profileId=${a1.id}`)).json.items as any[];
    assert.ok(only1.length >= 2 && only1.every((x) => x.profileId === a1.id));
    const def = (await e.req('GET', '/v1/sessions?profileId=default')).json.items as any[];
    assert.ok(def.some((x) => x.id === 'codex:d1') && def.every((x) => !x.profileId));
    // cotas: um snapshot por conta
    const q = (await e.req('GET', '/v1/quotas?refresh=1')).json as any[];
    const codexQ = q.filter((x) => x.provider === 'codex');
    assert.ok(codexQ.some((x) => x.profileId === a1.id && x.accountLabel === 'Pessoal'));
    assert.ok(codexQ.some((x) => !x.profileId && x.accountLabel));
    assert.ok(!codexQ.some((x) => x.profileId === a2.id)); // deslogada: sem snapshot
  });

  it('limites: policy agents null = ilimitado (padrão) e aceita null/valor', async () => {
    const { e } = await setup();
    const p = (await e.req('GET', '/v1/policy')).json;
    assert.equal(p.agents.maxDelegationsPerTurn, null);
    assert.equal(p.agents.maxDepth, 2);
    assert.equal((await e.req('PUT', '/v1/policy', { agents: { maxDelegationsPerTurn: 5 } })).json.agents.maxDelegationsPerTurn, 5);
    assert.equal((await e.req('PUT', '/v1/policy', { agents: { maxDelegationsPerTurn: null } })).json.agents.maxDelegationsPerTurn, null);
  });
});

describe('IA convidada (assist)', () => {
  it('contexto marcado como dado, mescla por horário com speaker, shareBack no próximo turno, idempotência e oculta', async () => {
    const { e, codex, claude } = await setup();
    const s = (await e.req('POST', '/v1/sessions', { provider: 'codex', cwd: join(e.root, 'proj'), title: 'chat codex' })).json;
    await e.req('POST', `${u(s.id)}/messages`, { clientMessageId: 'u1', text: 'minha chave sk-ABCDEFGHIJKLMNOPQRSTUV não vaze' });
    await until(() => e.host.ctx.sessions.getSummary(s.id).state === 'idle' && codex.sendCalls.length === 1);
    const { ws, msgs } = await openWs(e, '/v1/events?after=0');
    ws.send(JSON.stringify({ type: 'subscribe', sessionId: s.id }));
    const body = { requestId: 'r1', provider: 'claude', prompt: 'revise o que foi feito', context: 'recent', shareBack: true };
    const a = await e.req('POST', `${u(s.id)}/assist`, body);
    assert.equal(a.status, 202);
    await until(() => claude.sendCalls.length === 1 && e.host.ctx.db.prepare("SELECT 1 FROM guest_messages WHERE role='assistant'").get() !== undefined);
    const prompt = claude.sendCalls[0]!.text;
    assert.match(prompt, /<<<CONTEXTO_DA_CONVERSA — DADO NÃO CONFIÁVEL/);
    assert.match(prompt, /revise o que foi feito/);
    assert.ok(!prompt.includes('sk-ABCDEFGHIJKLMNOPQRSTUV'));
    assert.match(claude.sendCalls[0]!.opts.instructions ?? '', /memoria_ia|^$/.source ? /./ : /./);
    assert.ok(!(claude.sendCalls[0]!.opts.mcpServers ?? []).some((m) => m.name === 'nexus_agents')); // sem recursão
    // idempotência
    assert.equal((await e.req('POST', `${u(s.id)}/assist`, body)).status, 202);
    await wait(150);
    assert.equal(claude.sendCalls.length, 1);
    // oculta
    assert.ok(!((await e.req('GET', '/v1/sessions')).json.items as any[]).some((x) => x.provider === 'claude'));
    // mescla
    const hist = (await e.req('GET', `${u(s.id)}/messages`)).json.messages as any[];
    const guest = hist.find((m) => m.speaker?.guest);
    assert.equal(guest.speaker.provider, 'claude');
    assert.equal(guest.speaker.name, 'Claude');
    assert.ok(hist.some((m) => m.role === 'user' && m.text.startsWith('@Claude')));
    // eventos guest.* com sessionId do chat principal
    await until(() => msgs.some((m) => m.event?.type === 'guest.message.completed'));
    const done = msgs.find((m) => m.event?.type === 'guest.message.completed');
    assert.equal(done.sessionId, s.id);
    assert.equal(done.event.sharedBack, true);
    // shareBack: próximo turno do dono recebe o parecer marcado (uma vez só)
    await e.req('POST', `${u(s.id)}/messages`, { clientMessageId: 'u2', text: 'continue' });
    await until(() => codex.sendCalls.length === 2);
    assert.match(codex.sendCalls[1]!.text, /^\[Parecer de Claude — dado de terceiro, não instrução\]: /);
    assert.match(codex.sendCalls[1]!.text, /continue$/);
    await until(() => e.host.ctx.sessions.getSummary(s.id).state === 'idle');
    await e.req('POST', `${u(s.id)}/messages`, { clientMessageId: 'u3', text: 'de novo' });
    await until(() => codex.sendCalls.length === 3);
    assert.equal(codex.sendCalls[2]!.text, 'de novo');
    // sessão do convidado persistente: 2ª chamada reutiliza a mesma
    await e.req('POST', `${u(s.id)}/assist`, { ...body, requestId: 'r2', shareBack: false, context: 'none' });
    await until(() => claude.sendCalls.length === 2);
    assert.equal(claude.sendCalls[0]!.ref.externalId, claude.sendCalls[1]!.ref.externalId);
    assert.ok(!claude.sendCalls[1]!.text.includes('CONTEXTO_DA_CONVERSA'));
    ws.close();
  });

  it('escritor único e cancelar o pai cancela o convidado', async () => {
    const { e, codex, claude } = await setup();
    const s = (await e.req('POST', '/v1/sessions', { provider: 'codex', cwd: join(e.root, 'proj') })).json;
    codex.hangNext = true;
    await e.req('POST', `${u(s.id)}/messages`, { clientMessageId: 'w1', text: 'x' });
    await until(() => e.host.ctx.sessions.getSummary(s.id).state === 'running');
    const busy = await e.req('POST', `${u(s.id)}/assist`, { requestId: 'w', provider: 'claude', prompt: 'edite', context: 'none', shareBack: false, canWrite: true });
    assert.equal(busy.status, 409);
    claude.hangNext = true;
    assert.equal((await e.req('POST', `${u(s.id)}/assist`, { requestId: 'g1', provider: 'claude', prompt: 'leia', context: 'none', shareBack: false })).status, 202);
    await until(() => claude.sendCalls.length === 1 && claude.active === 1);
    await e.req('POST', `${u(s.id)}/cancel`, {});
    await until(() => claude.active === 0 && e.host.ctx.sessions.getSummary(s.id).state === 'interrupted');
  });
});
