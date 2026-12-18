import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createHost } from '../src/app.ts';
import { createLogger } from '../src/log.ts';
import { matchHardStop } from '../src/policy.ts';
import { FakeAdapter } from './fake-adapter.ts';
import { makeEnv, pairDevice, tmp, until, wait, type Env } from './helpers.ts';
import type { AgentAdapter, ProviderId } from '../../../packages/contracts/src/index.ts';

const MEM = { spec: { name: 'memoria_ia', command: 'python', args: ['mem.py', 'mcp'] } };
const envs: Env[] = [];
after(async () => { for (const e of envs) await e.host.close(); });
async function authed(over: Parameters<typeof makeEnv>[0] = {}): Promise<Env> {
  const e = await makeEnv(over);
  envs.push(e);
  e.cookie = (await pairDevice(e)).cookie;
  return e;
}
const sid = async (e: Env) => (await e.req('POST', '/v1/sessions', { provider: 'codex', cwd: join(e.root, 'proj') })).json.id as string;
const url = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;

describe('hard stops', () => {
  const h = homedir();
  const must = [
    'rm -rf C:\\', 'rm -rf /', 'rm -rf ~', 'rm -rf ~/', 'rm -fr "C:\\"', `rm -rf ${h}`, 'sudo rm -rf --no-preserve-root /',
    'Remove-Item -Recurse -Force C:\\', 'Remove-Item C:\\ -Recurse -Force', 'Remove-Item -Path $env:USERPROFILE -Recurse', `Remove-Item -Recurse -Force "${h}"`,
    'rd /s /q C:\\', 'format C:', 'cmd /c format D: /q', 'Format-Volume -DriveLetter D', 'diskpart', 'powershell -c "diskpart /s x.txt"',
    'reg delete HKLM\\Software\\X /f', 'shutdown /s /t 0', 'shutdown -h now', 'Restart-Computer -Force',
    'git push --force origin main', 'git push -f', 'git push origin +main', 'git push --force-with-lease',
    'git reset --hard HEAD~3', 'cd x && git reset --hard', 'rm -rf .git', 'Remove-Item -Recurse -Force .\\.git', 'rm -rf ./.git/',
  ];
  const mustNot = [
    'rm -rf node_modules', 'rm -rf dist build', 'rm -rf C:\\Users\\dev\\proj\\dist', `rm -rf ${join(h, 'proj', 'tmp')}`,
    'Remove-Item -Recurse .\\build', 'Remove-Item -Recurse -Force C:\\Users\\x\\proj\\out', 'rd /s /q build',
    'git push origin main', 'git push', 'git reset --soft HEAD~1', 'git reset HEAD file', 'git log --format=%H', 'git status',
    'echo shutdown', 'Format-Table', 'npm run format', 'rm .gitignore', 'rm -rf .github', 'cat .git/config', 'Remove-Item notes.txt',
    'reg query HKLM\\Software', 'Get-Disk', 'ls C:\\',
  ];
  for (const c of must) it(`bloqueia: ${c}`, () => assert.equal(matchHardStop(c), true, c));
  for (const c of mustNot) it(`não bloqueia: ${c}`, () => assert.equal(matchHardStop(c), false, c));
  it('git reset --hard é isento em worktree do Nexus', () => {
    assert.equal(matchHardStop('git reset --hard', 'C:\\x\\.nexus-worktrees\\run-1'), false);
    assert.equal(matchHardStop('git reset --hard', 'C:\\x\\proj'), true);
  });
});

describe('política de aprovação', () => {
  it('GET/PUT /v1/policy exigem confirmações e vão para o audit', async () => {
    const e = await authed({ memoryInfo: () => ({ spec: null, reason: 'sem memória' }) } as never);
    const g = await e.req('GET', '/v1/policy');
    assert.equal(g.json.approval.default, 'ask');
    assert.equal(g.json.approval.hardStops, true);
    assert.ok(g.json.hardStopPatterns.length > 5);
    assert.deepEqual({ ...g.json.memory }, { enabled: true, available: false, reason: 'sem memória' });
    assert.equal((await e.req('PUT', '/v1/policy', { approval: { default: 'all' } })).status, 400);
    assert.equal((await e.req('PUT', '/v1/policy', { approval: { perProvider: { codex: 'all' } } })).status, 400);
    assert.equal((await e.req('PUT', '/v1/policy', { approval: { hardStops: false } })).status, 400);
    const ok = await e.req('PUT', '/v1/policy', { approval: { default: 'edits' }, agents: { maxDepth: 2 } });
    assert.equal(ok.json.approval.default, 'edits');
    assert.equal(ok.json.agents.maxDepth, 2);
    assert.equal((await e.req('PUT', '/v1/policy', { approval: { perProvider: { codex: 'all' } }, confirmAll: true })).json.approval.perProvider.codex, 'all');
    await e.req('PUT', '/v1/policy', { approval: { perProvider: { codex: null } } });
    assert.deepEqual((await e.req('GET', '/v1/policy')).json.approval.perProvider, {});
    const n = e.host.ctx.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='policy.update'").get() as { n: number };
    assert.ok(n.n >= 3);
  });

  it('override por sessão: ask pergunta; all aprova sozinho com approval.auto; PATCH exige confirmAll', async () => {
    const e = await authed();
    const id = await sid(e);
    assert.equal((await e.req('GET', url(id))).json.approval, 'ask');
    await e.req('POST', `${url(id)}/messages`, { clientMessageId: 'p1', text: 'approve' });
    await until(() => e.host.ctx.sessions.pendingFor().length === 1);
    await e.req('POST', `/v1/approvals/${e.host.ctx.sessions.pendingFor()[0]!.approvalId}/decision`, { decision: 'deny' });
    await until(() => e.host.ctx.sessions.getSummary(id).state === 'idle');

    assert.equal((await e.req('PATCH', url(id), { approval: 'all' })).status, 400);
    const p = await e.req('PATCH', url(id), { approval: 'all', confirmAll: true });
    assert.equal(p.json.approval, 'all');
    assert.equal(p.json.approvalOverride, 'all');
    const seen: any[] = [];
    e.host.ctx.bus.listeners.add((env) => seen.push(env.event));
    await e.req('POST', `${url(id)}/messages`, { clientMessageId: 'p2', text: 'approve|command|npm test' });
    await until(() => e.host.ctx.sessions.getSummary(id).state === 'idle' && e.fake.sendCalls.length === 2);
    assert.equal(e.host.ctx.sessions.pendingFor().length, 0);
    assert.equal(e.fake.decisions.at(-1)!.d, 'allow');
    const auto = seen.find((x) => x.type === 'approval.auto');
    assert.equal(auto.detail, 'npm test');
    assert.equal(auto.level, 'all');
    assert.equal(seen.some((x) => x.type === 'approval.requested'), false);
    const a = e.host.ctx.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='approval.auto'").get() as { n: number };
    assert.equal(a.n, 1);

    // hard stop mesmo em 'all'
    await e.req('POST', `${url(id)}/messages`, { clientMessageId: 'p3', text: 'approve|command|rm -rf C:\\' });
    await until(() => e.host.ctx.sessions.pendingFor().length === 1);
    assert.equal(e.host.ctx.sessions.pendingFor()[0]!.risk, 'high');
    await e.req('POST', `/v1/approvals/${e.host.ctx.sessions.pendingFor()[0]!.approvalId}/decision`, { decision: 'deny' });
    await until(() => e.host.ctx.sessions.getSummary(id).state === 'idle');

    // volta ao padrão (override null)
    assert.equal((await e.req('PATCH', url(id), { approval: null })).json.approval, 'ask');
  });

  it('nível edits: só edição de arquivo dentro do projeto; fora/comando perguntam', async () => {
    const e = await authed();
    await e.req('PUT', '/v1/policy', { approval: { default: 'edits' } });
    const id = await sid(e);
    const inside = join(e.root, 'proj', 'src', 'a.ts');
    await e.req('POST', `${url(id)}/messages`, { clientMessageId: 'e1', text: `approve|edit|${inside}` });
    await until(() => e.host.ctx.sessions.getSummary(id).state === 'idle' && e.fake.sendCalls.length === 1);
    assert.equal(e.host.ctx.sessions.pendingFor().length, 0);
    assert.equal(e.fake.decisions.at(-1)!.d, 'allow');
    for (const [i, t] of [['e2', 'approve|edit|C:\\Windows\\win.ini'], ['e3', 'approve|edit|../fora.txt'], ['e4', `approve|edit|${join(e.root, 'proj', '.env')}`], ['e5', 'approve|command|echo oi']] as const) {
      await e.req('POST', `${url(id)}/messages`, { clientMessageId: i, text: t });
      await until(() => e.host.ctx.sessions.pendingFor().length === 1);
      await e.req('POST', `/v1/approvals/${e.host.ctx.sessions.pendingFor()[0]!.approvalId}/decision`, { decision: 'deny' });
      await until(() => e.host.ctx.sessions.getSummary(id).state === 'idle');
    }
  });
});

describe('memória e IA↔IA', () => {
  it('injeta memoria_ia, nexus_agents e instructions por turno; respeita desligar', async () => {
    const e = await authed({ memoryInfo: () => MEM } as never);
    const id = await sid(e);
    await e.req('POST', `${url(id)}/messages`, { clientMessageId: 'm1', text: 'oi' });
    await until(() => e.fake.sendCalls.length === 1);
    const o = e.fake.sendCalls[0]!.opts;
    assert.deepEqual(o.mcpServers!.map((m) => m.name), ['memoria_ia', 'nexus_agents']);
    assert.match(o.mcpServers![1]!.env!.NEXUS_TOKEN!, /\S{20,}/);
    assert.match(o.instructions!, /memoria_ia/);
    assert.match(o.instructions!, /consultar_ia/);
    await e.req('PUT', '/v1/policy', { memory: { enabled: false }, agents: { enabled: false } });
    await until(() => e.host.ctx.sessions.getSummary(id).state === 'idle');
    await e.req('POST', `${url(id)}/messages`, { clientMessageId: 'm2', text: 'oi' });
    await until(() => e.fake.sendCalls.length === 2);
    assert.equal(e.fake.sendCalls[1]!.opts.mcpServers, undefined);
  });

  it('MCP stdio real: listar_ias e consultar_ia delegam a outra IA, com limites e dado marcado', async () => {
    const root = tmp('nexus-mcp-root-');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(root, 'proj'), { recursive: true });
    const claude = new FakeAdapter('claude');
    const codex = new FakeAdapter('codex');
    const host = await createHost({
      dataDir: tmp('nexus-mcp-data-'), skipPlugins: true, logger: createLogger(null), memoryInfo: () => ({ spec: null, reason: 'x' }),
      adapters: new Map<ProviderId, AgentAdapter>([['claude', claude], ['codex', codex]]),
      config: { allowedRoots: [root], port: 0 },
    } as never);
    await host.listen();
    try {
      await host.ctx.db.exec('SELECT 1');
      await (await import('node:fs/promises')).writeFile(join(host.ctx.dir, 'x'), '');
      host.ctx.db.prepare("INSERT INTO kv(key,value) VALUES('policy', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ agents: { maxDepth: 1 } }));
      const parent = await host.ctx.sessions.create({ provider: 'claude', cwd: join(root, 'proj') });
      await host.ctx.sessions.send(parent.id, { clientMessageId: 'par', text: 'hang' });
      await until(() => claude.sendCalls.length === 1);
      const spec = claude.sendCalls[0]!.opts.mcpServers!.find((m) => m.name === 'nexus_agents')!;
      const client = new Client({ name: 'teste', version: '1' });
      await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, env: { ...process.env as Record<string, string>, ...spec.env } }));
      const tools = (await client.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(tools, ['consultar_ia', 'listar_ias']);
      const ias = await client.callTool({ name: 'listar_ias', arguments: {} }) as any;
      assert.match(ias.content[0].text, /codex/);
      const r = await client.callTool({ name: 'consultar_ia', arguments: { provider: 'codex', pergunta: 'quanto é 2+2?' } }) as any;
      assert.ok(!r.isError, r.content[0].text);
      assert.match(r.content[0].text, /RESPOSTA_DA_IA codex/);
      assert.match(r.content[0].text, /quanto é 2\+2/);
      // sessão filha visível, ligada ao pai, sem o MCP (profundidade máxima 1)
      const kids = host.ctx.db.prepare('SELECT id, delegated_from, title FROM sessions WHERE delegated_from IS NOT NULL').all() as any[];
      assert.equal(kids.length, 1);
      assert.equal(kids[0].delegated_from, parent.id);
      assert.equal(kids[0].title, 'Consulta de claude');
      assert.equal(codex.sendCalls[0]!.opts.mcpServers?.some((m) => m.name === 'nexus_agents') ?? false, false);
      assert.equal(host.ctx.sessions.getSummary(kids[0].id).delegatedFrom, parent.id);
      // limite por turno
      await host.app.inject({ method: 'PUT', url: '/v1/policy', payload: {}, headers: { 'x-nexus-client': 'local' } });
      host.ctx.db.prepare("INSERT INTO kv(key,value) VALUES('policy', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ agents: { maxDepth: 1, maxDelegationsPerTurn: 1 } }));
      const r2 = await client.callTool({ name: 'consultar_ia', arguments: { provider: 'codex', pergunta: 'de novo' } }) as any;
      assert.equal(r2.isError, true);
      assert.match(r2.content[0].text, /Limite/);
      const aud = host.ctx.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action LIKE 'delegate.%'").get() as { n: number };
      assert.equal(aud.n, 2);
      // cancelar o turno pai revoga o token
      await host.ctx.sessions.cancel(parent.id);
      await until(() => host.ctx.sessions.getSummary(parent.id).state === 'interrupted');
      const r3 = await client.callTool({ name: 'consultar_ia', arguments: { provider: 'codex', pergunta: 'tarde' } }) as any;
      assert.equal(r3.isError, true);
      await client.close();
    } finally {
      await host.close();
    }
  });

  it('rota interna recusa token inválido e acesso não-loopback', async () => {
    const e = await authed();
    const r = await e.req('POST', '/v1/internal/delegate', { provider: 'codex', pergunta: 'x' }, { authorization: 'Bearer nada', 'x-nexus-client': 'local' });
    assert.equal(r.status, 401);
    const remote = await e.host.app.inject({ method: 'POST', url: '/v1/internal/delegate', remoteAddress: '100.64.0.9', headers: { 'x-nexus-client': 'local', authorization: 'Bearer x' }, payload: '{}' });
    assert.equal(remote.statusCode, 403);
  });
});
