import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { NexusConfig } from './config.ts';
import { kvGet, kvSet } from './db.ts';
import { canonicalizeDir, isWithin, realRoots } from './security.ts';
import { uuid, now, type Logger } from './util.ts';

const WIN = process.platform === 'win32';
const norm = (p: string): string => (WIN ? p.toLowerCase() : p).replace(/[\\/]+$/, '');

/** Projeto que contém o cwd, por MAIOR prefixo. */
export function projectIdFor(db: DatabaseSync, cwd: string): string | null {
  if (!cwd) return null;
  const rows = db.prepare('SELECT id, path FROM projects').all() as { id: string; path: string }[];
  let best: { id: string; len: number } | null = null;
  for (const r of rows) {
    if (isWithin(r.path, cwd) && (!best || r.path.length > best.len)) best = { id: r.id, len: r.path.length };
  }
  return best?.id ?? null;
}

/** Recalcula sessions.project_id de todas as sessões. */
export function backfillProjects(db: DatabaseSync): number {
  const rows = db.prepare('SELECT id, cwd, project_id FROM sessions').all() as { id: string; cwd: string; project_id: string | null }[];
  let n = 0;
  const upd = db.prepare('UPDATE sessions SET project_id=? WHERE id=?');
  for (const r of rows) {
    const pid = projectIdFor(db, r.cwd);
    if (pid !== r.project_id) { upd.run(pid, r.id); n++; }
  }
  return n;
}

function ignoredSet(db: DatabaseSync): Set<string> {
  try { return new Set(JSON.parse(kvGet(db, 'ignored_projects') ?? '[]') as string[]); } catch { return new Set(); }
}
export function ignoreProject(db: DatabaseSync, path: string): void {
  const s = ignoredSet(db); s.add(norm(path)); kvSet(db, 'ignored_projects', JSON.stringify([...s]));
}
export function unignoreProject(db: DatabaseSync, path: string): void {
  const s = ignoredSet(db); if (s.delete(norm(path))) kvSet(db, 'ignored_projects', JSON.stringify([...s]));
}

function excludedDirs(): Set<string> {
  const h = homedir();
  const list = [h, join(h, 'Desktop'), join(h, 'Documents'), join(h, 'Downloads'), join(h, 'OneDrive'), join(h, 'Pictures'), join(h, 'Videos'), join(h, 'Music')];
  for (const k of ['SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData']) if (process.env[k]) list.push(process.env[k]!);
  const out = new Set<string>();
  for (const p of list) {
    out.add(norm(p));
    try { out.add(norm(realpathSync.native(p))); } catch { /* inexistente */ }
  }
  return out;
}

/** Raiz do projeto: ancestral mais próximo com .git (dentro da raiz permitida); senão o próprio cwd. */
function findProjectRoot(real: string, roots: string[], excluded: Set<string>): string | null {
  const boundary = roots.filter((r) => isWithin(r, real)).sort((a, b) => b.length - a.length)[0];
  if (!boundary) return null;
  let dir = real;
  for (let i = 0; i < 64; i++) {
    if (excluded.has(norm(dir))) break;
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir || !isWithin(boundary, parent)) break;
    dir = parent;
  }
  return excluded.has(norm(real)) ? null : real;
}

/** Descobre projetos a partir dos cwds das sessões e faz backfill. Devolve os nomes adicionados. */
export function discoverProjects(db: DatabaseSync, config: NexusConfig, log?: Logger): string[] {
  const cwds = (db.prepare("SELECT DISTINCT cwd FROM sessions WHERE cwd <> ''").all() as { cwd: string }[]).map((r) => r.cwd);
  const roots = realRoots(config.allowedRoots);
  const excluded = excludedDirs();
  const ignored = ignoredSet(db);
  const cands = new Map<string, string>();
  const cache = new Map<string, string | null>();
  for (const cwd of cwds) {
    let real: string;
    try { real = canonicalizeDir(cwd, config.allowedRoots); } catch { continue; }
    const root = findProjectRoot(real, roots, excluded);
    if (!root) continue;
    if (!cache.has(norm(root))) {
      let ok: string | null = null;
      try { ok = canonicalizeDir(root, config.allowedRoots); } catch { ok = null; }
      cache.set(norm(root), ok);
    }
    const ok = cache.get(norm(root));
    if (ok && !ignored.has(norm(ok))) cands.set(norm(ok), ok);
  }
  const existing = (db.prepare('SELECT path FROM projects').all() as { path: string }[]).map((r) => r.path);
  const added: string[] = [];
  const ins = db.prepare('INSERT OR IGNORE INTO projects(id, name, path, added_at) VALUES (?,?,?,?)');
  for (const path of [...cands.values()].sort((a, b) => a.length - b.length)) {
    if (existing.some((e) => isWithin(e, path))) continue; // já coberto por um projeto (sem aninhados)
    ins.run(uuid(), basename(path) || path, path, now());
    existing.push(path);
    added.push(basename(path));
  }
  const n = backfillProjects(db);
  if (added.length || n) log?.info('projetos descobertos', { novos: added.length, sessoesAtualizadas: n });
  return added;
}
