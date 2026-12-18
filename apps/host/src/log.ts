import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from './util.ts';

/** Remove segredos óbvios de uma linha de log. */
export function maskSecrets(s: string): string {
  return s
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/=-]{8,}/gi, '$1***')
    .replace(/(nexus_dev=)[^;\s"']+/gi, '$1***')
    .replace(/("?(?:token|password|secret|api[_-]?key|authorization|cookie|code)"?\s*[:=]\s*"?)[^"\s,;}&]{4,}/gi, '$1***')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, 'sk-***')
    .replace(/\b(?:ghp|gho|github_pat|xox[abp])[-_A-Za-z0-9]{16,}/g, '***')
    .replace(/[A-Za-z0-9_-]{40,}/g, '***');
}

export function createLogger(dir: string | null, opts: { maxBytes?: number; keep?: number; console?: boolean } = {}): Logger {
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const keep = opts.keep ?? 5;
  let file: string | null = null;
  if (dir) {
    const logs = join(dir, 'logs');
    mkdirSync(logs, { recursive: true });
    file = join(logs, 'host.log');
  }
  function rotate() {
    if (!file) return;
    try {
      if (!existsSync(file) || statSync(file).size < maxBytes) return;
      rmSync(`${file}.${keep}`, { force: true });
      for (let i = keep - 1; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
      renameSync(file, `${file}.1`);
    } catch {
      /* rotação é best-effort */
    }
  }
  function write(level: string, msg: string, meta?: Record<string, unknown>) {
    let line = `${new Date().toISOString()} ${level.toUpperCase()} ${msg}`;
    if (meta) {
      try { line += ' ' + JSON.stringify(meta); } catch { /* ignora */ }
    }
    line = maskSecrets(line);
    if (opts.console) (level === 'error' ? console.error : console.log)(line);
    if (file) {
      try {
        rotate();
        appendFileSync(file, line + '\n');
      } catch {
        /* sem disco: não derruba o host */
      }
    }
  }
  return {
    debug: (m, x) => write('debug', m, x),
    info: (m, x) => write('info', m, x),
    warn: (m, x) => write('warn', m, x),
    error: (m, x) => write('error', m, x),
  };
}
