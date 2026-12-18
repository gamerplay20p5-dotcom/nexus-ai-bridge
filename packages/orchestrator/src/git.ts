import { execFile } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

/**
 * Operações git usadas pelo orquestrador. Somente: rev-parse, status, worktree add, diff, add -N (no worktree).
 * NUNCA reset/stash/commit/push/merge/checkout. Sempre spawn com args (sem shell).
 */
export interface GitOps {
  isRepo(cwd: string): Promise<boolean>;
  head(cwd: string): Promise<string | null>;
  isDirty(cwd: string): Promise<boolean>;
  worktreeAdd(projectCwd: string, runId: string, taskId: string, baseCommit: string): Promise<string>;
  /** Alterações do worktree em relação ao commit base. */
  changes(worktree: string, baseCommit: string): Promise<{ files: string[]; diffStat: string; diff: string }>;
}

function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(`git ${args[0]}: ${String(stderr || err.message).slice(0, 300)}`)) : resolve(stdout)));
  });
}

export function worktreePathFor(projectCwd: string, runId: string, taskId: string): string {
  return path.join(path.dirname(path.resolve(projectCwd)), '.nexus-worktrees', `${runId}-${taskId}`);
}

export function createGitOps(): GitOps {
  return {
    async isRepo(cwd) { try { return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'; } catch { return false; } },
    async head(cwd) { try { return (await git(cwd, ['rev-parse', 'HEAD'])).trim() || null; } catch { return null; } },
    async isDirty(cwd) { try { return (await git(cwd, ['status', '--porcelain'])).trim().length > 0; } catch { return false; } },
    async worktreeAdd(projectCwd, runId, taskId, baseCommit) {
      const target = worktreePathFor(projectCwd, runId, taskId);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      await git(projectCwd, ['worktree', 'add', '--detach', target, baseCommit]);
      return target;
    },
    async changes(worktree, baseCommit) {
      await git(worktree, ['add', '-N', '.']); // só marca arquivos novos no índice do worktree (sem commit)
      const diff = await git(worktree, ['diff', baseCommit]);
      const diffStat = (await git(worktree, ['diff', '--stat', baseCommit])).trim();
      const files = (await git(worktree, ['diff', '--name-only', baseCommit])).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      return { files, diffStat, diff };
    },
  };
}
