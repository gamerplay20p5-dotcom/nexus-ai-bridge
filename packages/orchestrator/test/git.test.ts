import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createGitOps } from '../src/git.ts';

test('git real: worktree isolado em ../.nexus-worktrees, diff, projeto intacto', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-git-'));
  const proj = path.join(root, 'proj'); fs.mkdirSync(proj);
  const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' });
  g(proj, 'init', '-q'); g(proj, 'config', 'user.email', 't@t'); g(proj, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'um\n'); g(proj, 'add', '.'); g(proj, 'commit', '-qm', 'init');
  const ops = createGitOps();
  assert.equal(await ops.isRepo(proj), true); assert.equal(await ops.isRepo(root), false);
  const head = (await ops.head(proj))!;
  const wt = await ops.worktreeAdd(proj, 'r1', 't1', head);
  assert.equal(path.normalize(wt), path.join(root, '.nexus-worktrees', 'r1-t1'));
  fs.writeFileSync(path.join(wt, 'a.txt'), 'dois\n'); fs.writeFileSync(path.join(wt, 'novo.txt'), 'x\n');
  const ch = await ops.changes(wt, head);
  assert.deepEqual(ch.files.sort(), ['a.txt', 'novo.txt']); assert.match(ch.diff, /\+dois/);
  assert.equal(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'um\n');
  assert.equal(await ops.isDirty(proj), false);
  g(proj, 'worktree', 'remove', '--force', wt); fs.rmSync(root, { recursive: true, force: true });
});
