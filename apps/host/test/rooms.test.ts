import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AgentAdapter, ProviderId } from '../../../packages/contracts/src/index.ts';
import { FakeAdapter } from './fake-adapter.ts';
import { makeEnv, openWs, pairDevice, tmp, until, wait, type Env } from './helpers.ts';

const envs: Env[] = [];
after(async () => { for (const e of envs) await e.host.close(); });

type Trio = { env: Env; codex: FakeAdapter; claude: FakeAdapter; agy: FakeAdapter };
async function trio(config: Record<string, unknown> = {}, dirs: { dir?: string; root?: string } = {}): Promise<Trio> {
  const codex = new FakeAdapter('codex'), claude = new FakeAdapter('claude'), agy = new FakeAdapter('antigravity');
  const adapters = new Map<ProviderId, AgentAdapter>([['codex', codex], ['claude', claude], ['antigravity', agy]]);
  const env = await makeEnv({ adapters, rooms: true, config, ...dirs, fake: codex } as never);
  envs.push(env);
  env.cookie = (await pairDevice(env)).cookie;
  return { env, codex, claude, agy };
}
const mkRoom = async (e: Env, settings: Record<string, unknown> = {}, writer: string | null = null) => {
  const r = await e.req('POST', '/v1/rooms', {
    title: 'Debate', cwd: join(e.root, 'proj'), settings: { style: 'roundrobin', maxRounds: 1, maxTotalTurns: 3, ...settings },
    participants: [{ provider: 'codex', name: 'Codex', canWrite: writer === 'codex' }, { provider: 'claude', name: 'Claude', canWrite: writer === 'claude' }, { provider: 'antigravity', name: 'Agy' }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const post = (e: Env, id: string, text: string, cid = `c-${Math.random()}`) => e.req('POST', `/v1/rooms/${id}/messages`, { clientMessageId: cid, text });
const state = (e: Env, id: string) => e.host.ctx.rooms.engine.getRoom(id).state as string;

describe('salas', () => {
  it('3 participantes: deltas com roomId, sessões ocultas reutilizadas e replay por sala', async () => {
    const { env: e, codex, claude, agy } = await trio();
    assert.ok(e.host.ctx.rooms.engine, e.host.ctx.rooms.reason);
    const room = await mkRoom(e);
    const { ws, msgs } = await openWs(e, '/v1/events?after=0');
    ws.send(JSON.stringify({ type: 'subscribe', roomId: room.id }));
    assert.equal((await post(e, room.id, 'olá time', 'm1')).status, 202);
    await until(() => state(e, room.id) === 'idle' && codex.sendCalls.length === 1 && claude.sendCalls.length === 1 && agy.sendCalls.length === 1, 6000);
    const types = msgs.filter((m) => m.roomId === room.id && m.event).map((m) => m.event.type);
    assert.ok(types.length > 0);
    assert.ok(types.includes('room.message.delta'));
    assert.equal(types.filter((t) => t === 'room.message.completed').length >= 4, true); // user + 3 falas
    const seqs = msgs.filter((m) => m.seq).map((m) => m.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
    // ocultas
    assert.equal((await e.req('GET', '/v1/sessions')).json.items.length, 0);
    const hidden = (await e.req('GET', '/v1/sessions?includeRoom=1')).json.items;
    assert.equal(hidden.length, 3);
    // eventos dessas sessões carregam roomId
    assert.ok(msgs.some((m) => m.event?.type === 'turn.state' && m.roomId === room.id));
    // 2ª mensagem reutiliza as mesmas sessões
    await post(e, room.id, 'e agora?', 'm2');
    await until(() => state(e, room.id) === 'idle' && codex.sendCalls.length === 2, 6000);
    assert.equal(codex.sendCalls[0]!.ref.externalId, codex.sendCalls[1]!.ref.externalId);
    assert.equal(codex.n, 1);
    // sala nunca recebe o MCP nexus_agents
    assert.ok(!(codex.sendCalls[0]!.opts.mcpServers ?? []).some((m) => m.name === 'nexus_agents'));
    // replay: reconexão com after=0 + subscribe devolve a sala em ordem, sem lacunas
    const re = await openWs(e, '/v1/events?after=0');
    re.ws.send(JSON.stringify({ type: 'subscribe', roomId: room.id, after: 0 }));
    await wait(150);
    const rseq = re.msgs.filter((m) => m.seq).map((m) => m.seq);
    assert.equal(new Set(rseq).size, rseq.length); // sem duplicatas
    const roomSeq = re.msgs.filter((m) => m.event?.type?.startsWith('room.')).map((m) => m.seq);
    assert.deepEqual(roomSeq, [...roomSeq].sort((a, b) => a - b)); // ordem das falas da sala preservada
    assert.ok(re.msgs.filter((m) => m.event?.type === 'room.message.completed').length >= 8);
    ws.close(); re.ws.close();
  });

  it('aprovação inline traz roomId/participantName; allow libera a sala', async () => {
    const { env: e, claude } = await trio();
    const room = await mkRoom(e, {}, 'claude');
    claude.approveNext = true;
    const { msgs } = await openWs(e, '/v1/events?after=0');
    await post(e, room.id, 'faça algo', 'a1');
    await until(() => e.host.ctx.sessions.pendingFor().length === 1, 6000);
    await until(() => state(e, room.id) === 'waiting_approval');
    const ap = (await e.req('GET', '/v1/approvals')).json[0];
    assert.equal(ap.participantName, 'Claude');
    assert.equal(ap.roomId, room.id);
    await until(() => msgs.some((m) => m.event?.type === 'approval.requested' && m.roomId === room.id));
    assert.equal((await e.req('POST', `/v1/approvals/${ap.approvalId}/decision`, { decision: 'allow' })).status, 200);
    await until(() => state(e, room.id) === 'idle', 6000);
    assert.equal(claude.decisions[0]!.d, 'allow');
    assert.ok(e.host.ctx.db.prepare("SELECT 1 FROM events WHERE type='room.state' AND envelope LIKE '%\"state\":\"waiting_approval\"%'").get());
  });

  it('override da sala (approval all) aprova sozinho; hard stop continua humano', async () => {
    const { env: e, codex } = await trio();
    const r2 = await e.req('POST', '/v1/rooms', {
      title: 'All', cwd: join(e.root, 'proj'), confirmAll: true, settings: { style: 'roundrobin', maxRounds: 1, maxTotalTurns: 1, approval: 'all' },
      participants: [{ provider: 'codex', name: 'Codex', canWrite: true }],
    });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    codex.approveNext = true;
    await post(e, r2.json.id, 'rode', 'p1');
    await until(() => state(e, r2.json.id) === 'idle', 6000);
    assert.equal(e.host.ctx.sessions.pendingFor().length, 0);
    assert.equal(codex.decisions.at(-1)!.d, 'allow');
  });

  it('stop cancela o turno em andamento; kill pausa as salas; restart pausa e nega pendentes', async () => {
    const dir = tmp('nexus-room-d-'), root = tmp('nexus-room-r-');
    mkdirSync(join(root, 'proj'), { recursive: true });
    const { env: e, codex, claude } = await trio({}, { dir, root });
    const room = await mkRoom(e);
    codex.hangNext = true;
    await post(e, room.id, 'um', 's1');
    await until(() => state(e, room.id) === 'running' && codex.sendCalls.length === 1, 6000);
    assert.equal((await e.req('POST', `/v1/rooms/${room.id}/stop`, {})).status, 200);
    await until(() => state(e, room.id) === 'stopped', 6000);
    await until(() => e.host.ctx.sessions.runningCount() === 0, 6000);

    const room2 = await mkRoom(e);
    claude.delayMs = 0;
    codex.hangNext = true;
    await post(e, room2.id, 'dois', 's2');
    await until(() => state(e, room2.id) === 'running' && e.host.ctx.sessions.runningCount() === 1, 6000);
    assert.equal((await e.req('POST', '/v1/kill', {})).json.killed, true);
    await until(() => state(e, room2.id) === 'paused', 6000);
    assert.equal(e.host.ctx.sessions.runningCount(), 0);
    const aud = e.host.ctx.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action LIKE 'room.%'").get() as { n: number };
    assert.ok(aud.n >= 4);

    // reinício: sala 'running' + aprovação pendente (estado de queda) viram paused/negada
    await e.host.close();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(dir, 'nexus.db'));
    db.prepare("UPDATE rooms SET state='running' WHERE id=?").run(room2.id);
    const sess = db.prepare("SELECT id FROM sessions WHERE room_id=? LIMIT 1").get(room2.id) as { id: string };
    db.prepare("UPDATE sessions SET state='waiting_approval' WHERE id=?").run(sess.id);
    db.prepare("INSERT INTO approvals(id, adapter_approval_id, session_id, provider, request, status, requested_at, expires_at) VALUES ('rz','rz',?,?,?,?,?,?)").run(sess.id, 'codex', '{}', 'pending', Date.now(), Date.now() + 1e5);
    db.close();
    const e2 = await trio({}, { dir, root });
    assert.equal(state(e2.env, room2.id), 'paused');
    assert.equal(e2.env.host.ctx.sessions.pendingFor().length, 0);
    assert.equal(e2.env.host.ctx.sessions.getSummary(sess.id).state, 'interrupted');
  });

  it('limite global de turnos vale também entre turnos de sala', async () => {
    const { env: e, codex, claude, agy } = await trio({ maxConcurrentTurns: 1 });
    for (const f of [codex, claude, agy]) f.delayMs = 60;
    const room = await mkRoom(e, { style: 'parallel' });
    await post(e, room.id, 'todos', 'g1');
    await until(() => state(e, room.id) === 'idle' && codex.sendCalls.length + claude.sendCalls.length + agy.sendCalls.length === 3, 8000);
    assert.equal(Math.max(codex.maxActive, claude.maxActive, agy.maxActive), 1);
    // nenhuma delas rodou simultaneamente com outra (contador global)
    assert.equal(e.host.ctx.sessions.runningCount(), 0);
  });
});
