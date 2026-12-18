import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { discoverProjects, backfillProjects } from '../src/projects.ts';
import { canonicalizeDir, isDenied, setDenyPrefixes } from '../src/security.ts';
import { FakeAdapter } from './fake-adapter.ts';
import { makeEnv, pairDevice, tmp, type Env } from './helpers.ts';

// helpers.ts zera a denylist por prefixo; aqui testamos a lógica de denylist com prefixos explícitos.
const envs: Env[] = [];
after(async () => { for (const e of envs) await e.host.close(); });

describe('denylist', () => {
  it('bloqueia AppData, credenciais/histórico dos provedores e sistema', () => {
    setDenyPrefixes(null); // padrão real
    const h = homedir();
    for (const p of [join(h, 'AppData', 'Local', 'x'), join(h, '.ssh'), join(h, '.claude', 'projects'), join(h, 'proj', '.codex'), join(h, '.aws'), 'C:\\Windows\\System32', 'C:\\Program Files\\App']) {
      assert.equal(isDenied(p), true, p);
    }
    assert.equal(isDenied(join(h, 'Zomboid', 'Workshop')), false);
    assert.equal(isDenied(join(h, 'Documents')), false);
    assert.throws(() => canonicalizeDir(join(h, 'AppData'), [h]), /Pasta protegida/);
    setDenyPrefixes([]);
  });
});

describe('config', () => {
  it('migra config existente acrescentando a pasta do usuário sem apagar o resto', () => {
    const dir = tmp('nexus-cfg-');
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ port: 4477, allowedRoots: ['D:\\\\meus'] }));
    const cfg = loadConfig(dir);
    assert.deepEqual(cfg.allowedRoots, ['D:\\\\meus', homedir()]);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).allowedRoots, ['D:\\\\meus', homedir()]);
    assert.deepEqual(loadConfig(dir).allowedRoots, ['D:\\\\meus', homedir()]); // idempotente
  });
});

describe('descoberta de projetos', () => {
  it('resolve raiz por .git, não duplica aninhados, ignora removidos e casa por maior prefixo', async () => {
    const fake = new FakeAdapter('codex');
    const e = await makeEnv({ fake });
    envs.push(e);
    e.cookie = (await pairDevice(e)).cookie;
    const r = e.root;
    mkdirSync(join(r, 'alpha', '.git'), { recursive: true });
    mkdirSync(join(r, 'alpha', 'src', 'deep'), { recursive: true });
    mkdirSync(join(r, 'beta'), { recursive: true });
    mkdirSync(join(r, 'beta', 'nested'), { recursive: true });
    const outside = tmp('nexus-out-');
    const mk = (id: string, cwd: string, t: number) => ({ provider: 'codex' as const, externalId: id, cwd, title: id, updatedAt: t, origin: 'imported' as const });
    fake.sessions = [
      mk('a1', join(r, 'alpha', 'src', 'deep'), 3000), mk('a2', join(r, 'alpha'), 2000), mk('b1', join(r, 'beta', 'nested'), 5000),
      mk('b2', join(r, 'beta'), 1000), mk('o1', outside, 4000), { ...mk('arq', join(r, 'beta'), 500), archived: true },
    ];
    await e.req('POST', '/v1/sessions/sync', {});
    const list = (await e.req('GET', '/v1/projects')).json as any[];
    // alpha (via .git) e beta (cwd mais externo vence, nested não vira projeto separado); 'outside' fora das raízes
    assert.deepEqual(list.map((p) => p.name).sort(), ['alpha', 'beta']);
    assert.deepEqual(list.map((p) => p.name), ['beta', 'alpha']); // lastActivity desc
    const alpha = list.find((p) => p.name === 'alpha');
    assert.equal(alpha.sessionCount, 2);
    assert.equal(alpha.lastActivity, 3000);
    assert.equal(list.find((p) => p.name === 'beta').sessionCount, 3); // inclui arquivada
    // sessão arquivada marcada
    const arq = await e.req('GET', '/v1/sessions?archived=1');
    assert.equal(arq.json.items.length, 1);
    // fora das raízes: listada, mas não continuável
    const o1 = (await e.req('GET', '/v1/sessions/codex%3Ao1')).json;
    assert.equal(o1.continuable, false);
    assert.equal((await e.req('POST', '/v1/sessions/codex%3Ao1/messages', { clientMessageId: 'x', text: 'oi' })).status, 403);
    // remover projeto => não reaparece
    await e.req('DELETE', `/v1/projects/${alpha.id}`);
    await e.req('POST', '/v1/sessions/sync', {});
    assert.deepEqual(((await e.req('GET', '/v1/projects')).json as any[]).map((p) => p.name), ['beta']);
    // idempotente
    assert.deepEqual(discoverProjects(e.host.ctx.db, e.host.ctx.config), []);
    assert.equal(backfillProjects(e.host.ctx.db), 0);
  });
});
