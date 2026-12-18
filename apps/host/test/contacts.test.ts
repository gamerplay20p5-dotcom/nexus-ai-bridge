import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { CONTACTS, HIDDEN_MODELS, contactById } from '../../../packages/contracts/src/index.ts';
import type { AgentAdapter, ProviderId } from '../../../packages/contracts/src/index.ts';
import { FakeAdapter } from './fake-adapter.ts';
import { makeEnv, pairDevice, until, type Env } from './helpers.ts';

const envs: Env[] = [];
after(async () => { for (const e of envs) await e.host.close(); });

describe('contatos', () => {
  it('catálogo: 9 contatos, todos no médio (ou sem esforço), sem o modelo caro', () => {
    assert.equal(CONTACTS.length, 9);
    for (const c of CONTACTS) { assert.ok(c.effort === 'medium' || c.effort === null, c.id); assert.ok(!HIDDEN_MODELS.includes(c.model), c.id); assert.ok(c.persona.length > 40); }
    assert.equal(contactById('gpt-astra')!.model, 'gpt-6.3-astra');
    assert.equal(contactById('gpt-sol')!.model, 'gpt-6.2-sol');
  });

  it('conversa individual: modelo/esforço/modo do contato, acesso total e cargo injetado em todo turno', async () => {
    const claude = new FakeAdapter('claude');
    const e = await makeEnv({ adapters: new Map<ProviderId, AgentAdapter>([['claude', claude]]), fake: claude, config: { fullAccess: true } } as never);
    envs.push(e); e.cookie = (await pairDevice(e)).cookie;
    const r = await e.req('POST', '/v1/sessions', { provider: 'claude', contactId: 'claude-sonnet', cwd: join(e.root, 'proj') });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.contactId, 'claude-sonnet');
    assert.equal(r.json.approval, 'all');
    const id = r.json.id as string;
    const det = (await e.req('GET', `/v1/sessions/${encodeURIComponent(id)}`)).json;
    assert.equal(det.contactId, 'claude-sonnet');
    for (const n of [1, 2]) {
      await e.req('POST', `/v1/sessions/${encodeURIComponent(id)}/messages`, { clientMessageId: `c-${n}`, text: 'oi ' + n });
      await until(() => claude.sendCalls.length >= n);
    }
    for (const call of claude.sendCalls) {
      assert.equal(call.opts.model, 'sonnet'); assert.equal(call.opts.effort, 'medium');
      assert.match(call.opts.instructions ?? '', /PROGRAMMER/);
    }
    const bad = await e.req('POST', '/v1/sessions', { provider: 'claude', contactId: 'nao-existe', cwd: join(e.root, 'proj') });
    assert.equal(bad.status, 400);
  });
});
