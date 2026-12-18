import { execFile } from 'node:child_process';

function git(cwd: string, args: string[], okCodes = [0]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '--no-pager', ...args],
      { cwd, timeout: 10_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout) => {
        const code = err ? (err as { code?: number }).code : 0;
        if (!err || (typeof code === 'number' && okCodes.includes(code))) resolve(String(stdout));
        else reject(err);
      },
    );
  });
}

export async function gitStatus(cwd: string): Promise<{ gitBranch: string; dirty: boolean; changed: { path: string; status: string }[] }> {
  let branch = '';
  try { branch = (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); } catch { return { gitBranch: '', dirty: false, changed: [] }; }
  const out = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']).catch(() => '');
  const changed: { path: string; status: string }[] = [];
  const parts = out.split('\0').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]!;
    const status = e.slice(0, 2).trim() || '?';
    changed.push({ path: e.slice(3), status });
    if (e[0] === 'R' || e[0] === 'C') i++; // entrada de origem do rename
  }
  return { gitBranch: branch, dirty: changed.length > 0, changed };
}

export async function gitBranchOf(cwd: string): Promise<{ gitBranch?: string; gitDirty?: boolean }> {
  const s = await gitStatus(cwd);
  return s.gitBranch ? { gitBranch: s.gitBranch, gitDirty: s.dirty } : {};
}

export async function gitDiff(cwd: string, relPath: string, untracked: boolean): Promise<string> {
  const flags = ['--no-ext-diff', '--no-textconv', '--no-color'];
  let out: string;
  if (untracked) out = await git(cwd, ['diff', ...flags, '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', relPath], [0, 1]);
  else out = await git(cwd, ['diff', ...flags, 'HEAD', '--', relPath]);
  return out.length > 1_000_000 ? out.slice(0, 1_000_000) + '\n[diff truncado]' : out;
}
