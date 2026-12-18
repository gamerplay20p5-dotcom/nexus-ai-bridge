import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import type { AgentAdapter, QuotaSnapshot } from '@nexus/contracts';
import { createGameMode } from '../src/gamemode.ts';
import { createQuotaService, quotaAlert } from '../src/quota.ts';

test('modo jogo: detecção automática liga/desliga e limita turnos/pesadas', async () => {
  let procs = ['chrome', 'node']; let running = 0; const changes: boolean[] = [];
  const gm = createGameMode({ listProcessNames: async () => procs, getRunningTurns: () => running, onChange: (s) => changes.push(s.enabled), listProcesses: async () => [] });
  assert.deepEqual(gm.canStartTurn(), { ok: true }); assert.equal(gm.concurrencyLimit(), 3);
  await gm.poll(); assert.equal(gm.get().enabled, false);
  procs = ['chrome', 'Cs2']; await gm.poll();
  assert.equal(gm.get().enabled, true); assert.equal(gm.get().detectedGame, 'Cs2');
  assert.equal(gm.concurrencyLimit(), 1);
  assert.equal(gm.canStartTurn({ heavy: true }).ok, false);
  assert.equal(gm.canStartTurn().ok, true);
  running = 1; assert.equal(gm.canStartTurn().ok, false);
  procs = ['chrome']; await gm.poll();
  assert.equal(gm.get().enabled, false); assert.equal(gm.concurrencyLimit(), 3);
  assert.deepEqual(changes, [true, false]);
});

test('modo jogo: processo listado pelo usuário e modo manual não é desligado pela detecção', async () => {
  const gm = createGameMode({ listProcessNames: async () => ['meujogo'], userGames: ['MeuJogo.exe'], listProcesses: async () => [] });
  await gm.poll(); assert.equal(gm.get().enabled, true);
  const gm2 = createGameMode({ listProcessNames: async () => [], listProcesses: async () => [] });
  gm2.set({ enabled: true, auto: true }); await gm2.poll(); assert.equal(gm2.get().enabled, true);
  gm2.set({ enabled: false }); assert.equal(gm2.get().enabled, false);
});

test('lowerPriorityOfChildren: só descendentes não interativos; nunca o jogo nem o próprio host', async () => {
  const calls: [number, number][] = [];
  const gm = createGameMode({
    rootPid: 100, setPriority: (pid, p) => { calls.push([pid, p]); },
    listProcessNames: async () => [],
    listProcesses: async () => [
      { pid: 100, ppid: 1, name: 'node' }, { pid: 101, ppid: 100, name: 'codex' }, { pid: 102, ppid: 101, name: 'git' },
      { pid: 103, ppid: 100, name: 'conhost' }, { pid: 104, ppid: 100, name: 'cs2' }, { pid: 200, ppid: 1, name: 'cs2' }, { pid: 201, ppid: 1, name: 'outro' },
    ],
  });
  const r = await gm.lowerPriorityOfChildren();
  assert.deepEqual(r.changed.sort(), [101, 102]);
  assert.deepEqual(r.skipped.sort(), [103, 104]);
  assert.ok(calls.every(([, p]) => p === os.constants.priority.PRIORITY_BELOW_NORMAL));
  assert.ok(!calls.some(([pid]) => [100, 104, 200, 201].includes(pid)));
});

test('telemetria real', async () => {
  const gm = createGameMode({ listProcessNames: async () => [] });
  await new Promise((r) => setTimeout(r, 50));
  const t = await gm.telemetry();
  assert.ok(t.cpuPercent >= 0 && t.cpuPercent <= 100); assert.ok(t.memUsedPercent > 0 && t.memUsedPercent <= 100);
  assert.equal(t.platform, process.platform); assert.ok(t.uptimeSec > 0);
});

const adapter = (id: any, q: () => Promise<QuotaSnapshot>): AgentAdapter => ({ id, quota: q } as any);

test('cotas: cache, tolerância a falhas, sem fabricar, alertas e onUpdate só quando muda', async () => {
  let pct = 50; let claudeCalls = 0; let fail = false;
  const svc = createQuotaService([
    adapter('codex', async () => ({ provider: 'codex', source: 'provider', measuredAt: 1, windows: [{ label: '5h', usedPercent: pct }] })),
    adapter('claude', async () => { claudeCalls++; throw new Error('sem endpoint'); }),
    adapter('antigravity', async () => { if (fail) throw new Error('x'); return { provider: 'antigravity', source: 'unknown', measuredAt: 1, windows: [] }; }),
  ], { ttlMs: 60_000 });
  const updates: string[] = []; svc.onUpdate((q) => updates.push(q.provider));
  const a = await svc.get();
  assert.equal(a.length, 3);
  const claude = a.find((q) => q.provider === 'claude')!;
  assert.equal(claude.source, 'unknown'); assert.deepEqual(claude.windows, []); assert.match(claude.note!, /indisponível/);
  await svc.get(); assert.equal(claudeCalls, 1, 'cache respeitado');
  updates.length = 0; pct = 85; const b = await svc.get(true);
  assert.deepEqual(updates, ['codex']);
  assert.deepEqual(b.find((q) => q.provider === 'codex')!.alert, { level: 'warning', window: '5h', usedPercent: 85 });
  pct = 96; assert.equal(quotaAlert({ provider: 'codex', source: 'provider', measuredAt: 1, windows: [{ label: 'w', usedPercent: 96 }, { label: 'n', usedPercent: null }] })!.level, 'critical');
  assert.equal(quotaAlert({ provider: 'codex', source: 'provider', measuredAt: 1, windows: [{ label: 'w', usedPercent: 79 }] }), undefined);
});

test('modo jogo ligado: prioridade baixa em UMA passada (sem varredura a cada ciclo) e restaura ao sair', async () => {
  const calls: [number, number][] = []; let scans = 0; let procs = ['cs2'];
  const gm = createGameMode({
    rootPid: 100, setPriority: (pid, p) => { calls.push([pid, p]); },
    listProcessNames: async () => procs,
    listProcesses: async () => { scans++; return [{ pid: 100, ppid: 1, name: 'node' }, { pid: 101, ppid: 100, name: 'codex' }]; },
  });
  await gm.poll(); await gm.poll(); await gm.poll();
  assert.equal(scans, 1, 'só uma varredura de processos enquanto o jogo roda');
  assert.ok(calls.some(([pid, p]) => pid === 100 && p === os.constants.priority.PRIORITY_BELOW_NORMAL), 'host desce a própria prioridade');
  procs = ['chrome']; await gm.poll();
  assert.ok(calls.some(([pid, p]) => pid === 100 && p === os.constants.priority.PRIORITY_NORMAL), 'volta ao normal quando o jogo fecha');
  await gm.poll(); assert.equal(scans, 1);
});
