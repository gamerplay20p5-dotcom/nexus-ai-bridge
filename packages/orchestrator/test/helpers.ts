import { DatabaseSync } from 'node:sqlite';
import type { ProviderId, SessionRunner, TaskResult, TurnOptions } from '@nexus/contracts';
import type { GitOps } from '../src/git.ts';

export type Call = { provider: ProviderId; cwd: string; prompt: string; options: TurnOptions; readOnly: boolean; title: string; signal: AbortSignal };
export type Behavior = (call: Call, n: number) => Promise<TaskResult> | TaskResult;

/** SessionRunner FALSO controlável — usado SOMENTE nos testes unitários da lógica. */
export function fakeRunner(behavior: Behavior) {
  const calls: Call[] = []; let running = 0; let maxRunning = 0;
  const runner: SessionRunner = {
    async runTurn(args) {
      const call: Call = { provider: args.provider, cwd: args.cwd, prompt: args.prompt, options: args.options, readOnly: args.readOnly, title: args.title, signal: args.signal };
      calls.push(call); running++; maxRunning = Math.max(maxRunning, running);
      args.onSession?.(`${args.provider}:s${calls.length}`);
      try { return await behavior(call, calls.length); } finally { running--; }
    },
  };
  return { runner, calls, maxRunning: () => maxRunning };
}

export function fakeGit(opts: { repo?: boolean; files?: () => string[] } = {}): GitOps & { worktrees: string[] } {
  const worktrees: string[] = [];
  return {
    worktrees,
    isRepo: async () => opts.repo ?? true,
    head: async () => ((opts.repo ?? true) ? 'abc123' : null),
    isDirty: async () => false,
    worktreeAdd: async (_p, r, t) => { const w = `/wt/${r}-${t}`; worktrees.push(w); return w; },
    changes: async () => { const files = opts.files?.() ?? ['src/a.ts']; return { files, diffStat: `${files.length} files`, diff: `diff --git a/${files[0]}` }; },
  };
}

export const memDb = () => new DatabaseSync(':memory:');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn: () => boolean, ms = 3000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('waitFor: timeout'); await sleep(10); }
}
