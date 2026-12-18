import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RUN_LIMITS } from '@nexus/contracts';
import type { TeamRole } from '@nexus/contracts';
import { validatePlan } from '../src/dag.ts';
import { DEFAULT_ROLES } from '../src/team.ts';
import { parseVerdict, redactSecrets, parseAuthorizedFiles } from '../src/handoff.ts';

const roles = new Map<string, TeamRole>(DEFAULT_ROLES.map((r) => [r.id, r]));
const ctx = { roles, limits: DEFAULT_RUN_LIMITS, mode: 'team' as const };
const T = (key: string, roleId: string, permissions: 'read' | 'write', dependsOn: string[] = []) => ({ key, title: key, roleId, permissions, dependsOn });

test('plano válido do pipeline', () => {
  const v = validatePlan([T('a', 'researcher', 'read'), T('b', 'architect', 'read', ['a']), T('c', 'implementer', 'write', ['b']), T('d', 'reviewer', 'read', ['c'])], ctx);
  assert.deepEqual(v, { ok: true, errors: [] });
});
test('detecta ciclo', () => {
  const v = validatePlan([T('a', 'researcher', 'read', ['b']), T('b', 'architect', 'read', ['a'])], ctx);
  assert.ok(v.errors.some((e) => e.includes('ciclo')));
});
test('dependência inexistente, auto-dependência e chave duplicada', () => {
  const v = validatePlan([T('a', 'researcher', 'read', ['x']), T('a', 'architect', 'read', ['a'])], ctx);
  assert.ok(v.errors.some((e) => e.includes('inexistente')) && v.errors.some((e) => e.includes('duplicada')) && v.errors.some((e) => e.includes('si mesma')));
});
test('papel inexistente e capacidade de escrita', () => {
  assert.ok(validatePlan([T('a', 'nao-existe', 'read')], ctx).errors[0]!.includes('papel inexistente'));
  assert.ok(validatePlan([T('a', 'researcher', 'write')], ctx).errors[0]!.includes('permissão de escrita'));
});
test('provedor não autorizado', () => {
  const v = validatePlan([T('a', 'implementer', 'write')], { ...ctx, availableProviders: new Set(['claude' as const]) });
  assert.ok(v.errors.some((e) => e.includes('sem adaptador')));
});
test('orçamento maxTasks', () => {
  const plan = Array.from({ length: 9 }, (_, i) => T(`t${i}`, 'researcher', 'read'));
  assert.ok(validatePlan(plan, ctx).errors.some((e) => e.includes('orçamento')));
});
test('duas escritas concorrentes são recusadas; encadeadas são aceitas', () => {
  const bad = validatePlan([T('a', 'implementer', 'write'), T('b', 'implementer', 'write')], ctx);
  assert.ok(bad.errors.some((e) => e.includes('escritas concorrentes')));
  assert.ok(validatePlan([T('a', 'implementer', 'write'), T('b', 'implementer', 'write', ['a'])], ctx).ok);
});
test('fan-out limitado', () => {
  const plan = [T('root', 'researcher', 'read'), ...Array.from({ length: 5 }, (_, i) => T(`k${i}`, 'architect', 'read', ['root']))];
  assert.ok(validatePlan(plan, ctx).errors.some((e) => e.includes('fan-out')));
});
test('compare: somente leitura e independente', () => {
  const c = { ...ctx, mode: 'compare' as const };
  assert.ok(validatePlan([T('a', 'implementer', 'write')], c).errors.some((e) => e.includes('somente leitura')));
  assert.ok(validatePlan([T('a', 'researcher', 'read'), T('b', 'architect', 'read', ['a'])], c).errors.some((e) => e.includes('independentes')));
});
test('determinístico', () => {
  const p = [T('a', 'researcher', 'read', ['b']), T('b', 'architect', 'read', ['a'])];
  assert.deepEqual(validatePlan(p, ctx), validatePlan(p, ctx));
});
test('veredito, segredos e arquivos autorizados', () => {
  assert.equal(parseVerdict('ok\nVEREDITO: APROVADO'), 'approved');
  assert.equal(parseVerdict('VEREDITO: APROVADO\nmas depois\n**VEREDITO: REPROVADO**'), 'rejected');
  assert.equal(parseVerdict('sem nada'), null);
  const s = redactSecrets('chave sk-abcdefghijklmnopqrstuvwx e api_key=supersecret123 e Bearer abcdefghijklmnopqrstuvwxyz');
  assert.ok(!s.includes('sk-abcdef') && !s.includes('supersecret123') && !s.includes('abcdefghijklmnopqrstuvwxyz'));
  assert.deepEqual(parseAuthorizedFiles('plano\nARQUIVOS:\n- src/a.ts\n- ../fora.ts\n- C:\\x.ts\n- `b/c.js`\n\nresto'), ['src/a.ts', 'b/c.js']);
});
