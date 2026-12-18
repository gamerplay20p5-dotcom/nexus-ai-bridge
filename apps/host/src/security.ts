import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, sep, resolve, basename } from 'node:path';
import { HttpError } from './util.ts';

const WIN = process.platform === 'win32';
const norm = (p: string): string => (WIN ? p.toLowerCase() : p);

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

type ReqLike = { ip?: string; socket: { remoteAddress?: string }; headers: Record<string, string | string[] | undefined> };

/** Cabeçalhos que um proxy (tailscale serve) injeta; sua presença em rotas locais indica acesso remoto. */
const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'x-forwarded-host', 'tailscale-user-login', 'tailscale-user-name'];

/** Loopback de verdade: IP do socket local e nenhum rastro de proxy. */
export function isLocalDirect(req: ReqLike): boolean {
  const addr = req.socket.remoteAddress ?? '';
  if (!LOOPBACK.has(addr)) return false;
  for (const h of PROXY_HEADERS) if (req.headers[h] !== undefined) return false;
  return true;
}

/** IP do cliente para rate limit (confia em X-Forwarded-For só quando o socket é loopback = proxy local). */
export function clientIp(req: ReqLike): string {
  const addr = req.socket.remoteAddress ?? 'unknown';
  if (LOOPBACK.has(addr)) {
    const xff = req.headers['x-forwarded-for'];
    const v = Array.isArray(xff) ? xff[0] : xff;
    if (v) return v.split(',')[0]!.trim();
  }
  return addr;
}

export function isWithin(base: string, target: string): boolean {
  const b = norm(base).replace(/[\\/]+$/, '');
  const t = norm(target).replace(/[\\/]+$/, '');
  return t === b || t.startsWith(b + sep) || (WIN && t.startsWith(b + '/'));
}

/** Resolve (symlink/junction incluídos) as raízes que existem. */
export function realRoots(roots: string[]): string[] {
  const out: string[] = [];
  for (const r of roots) {
    try {
      out.push(realpathSync.native(r));
    } catch {
      /* raiz inexistente é ignorada */
    }
  }
  return out;
}

function assertSanePath(input: string): void {
  if (typeof input !== 'string' || input.length === 0 || input.length > 1024) throw new HttpError(400, 'bad_path', 'Caminho inválido.');
  if (input.includes('\0')) throw new HttpError(400, 'bad_path', 'Caminho inválido.');
}

const DENY_DIR_NAMES = new Set(['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.claude', '.codex']);

function defaultDenyPrefixes(): string[] {
  const list = [join(homedir(), 'AppData')];
  for (const k of ['SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData']) if (process.env[k]) list.push(process.env[k]!);
  if (WIN) list.push('C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)');
  return list;
}
let denyPrefixes = defaultDenyPrefixes();
/** Só para testes (diretórios temporários ficam sob AppData). */
export function setDenyPrefixes(list: string[] | null): void {
  denyPrefixes = list ?? defaultDenyPrefixes();
}

/** Denylist: AppData, sistema e pastas de credenciais/histórico dos provedores. */
export function isDenied(real: string): boolean {
  if (denyPrefixes.some((p) => isWithin(p, real))) return true;
  return real.split(/[\\/]+/).some((seg) => DENY_DIR_NAMES.has(seg.toLowerCase()));
}

/** Canonicaliza um diretório existente e garante que está sob alguma raiz permitida. */
export function canonicalizeDir(input: string, roots: string[]): string {
  assertSanePath(input);
  if (!isAbsolute(input) || /^\\\\/.test(input) || input.startsWith('//')) {
    throw new HttpError(400, 'bad_path', 'Informe um caminho absoluto local.');
  }
  let real: string;
  try {
    real = realpathSync.native(resolve(input));
  } catch {
    throw new HttpError(404, 'not_found', 'Pasta não encontrada.');
  }
  let st;
  try { st = statSync(real); } catch { throw new HttpError(404, 'not_found', 'Pasta não encontrada.'); }
  if (!st.isDirectory()) throw new HttpError(400, 'not_directory', 'O caminho não é uma pasta.');
  const rr = realRoots(roots);
  if (!rr.some((r) => isWithin(r, real))) throw new HttpError(403, 'outside_roots', 'Pasta fora das raízes permitidas.');
  if (isDenied(real)) throw new HttpError(403, 'denied_path', 'Pasta protegida (credenciais/sistema).');
  return real;
}

/** Resolve um caminho RELATIVO dentro de uma raiz (já canônica), bloqueando travessia/symlink/ADS. */
export function resolveInside(rootReal: string, rel: string): string {
  assertSanePath(rel);
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\') || rel.startsWith('/')) {
    throw new HttpError(400, 'bad_path', 'Use caminho relativo.');
  }
  if (rel.includes(':')) throw new HttpError(400, 'bad_path', 'Caminho inválido.');
  const parts = rel.split(/[\\/]+/).filter((p) => p !== '');
  if (parts.some((p) => p === '..')) throw new HttpError(400, 'bad_path', 'Travessia de diretório bloqueada.');
  const joined = join(rootReal, ...parts);
  if (!isWithin(rootReal, joined)) throw new HttpError(403, 'outside_roots', 'Caminho fora do projeto.');
  // Se existir, o realpath (resolve symlink/junction) precisa continuar dentro da raiz; senão, valida o pai existente.
  let probe = joined;
  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync.native(probe);
      if (!isWithin(rootReal, real)) throw new HttpError(403, 'outside_roots', 'Caminho fora do projeto (link simbólico).');
      return probe === joined ? real : joined;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      const parent = join(probe, '..');
      if (parent === probe || parse(probe).root === probe) break;
      probe = parent;
    }
  }
  throw new HttpError(404, 'not_found', 'Caminho não encontrado.');
}

const SENSITIVE_NAME = [
  /^\.env(\..*)?$/i, /\.(pem|key|pfx|p12|ppk|keystore|jks|kdbx|gpg|asc)$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^credentials?(\..*)?$/i, /^secrets?(\..*)?$/i, /^\.npmrc$/i, /^\.netrc$/i, /^\.git-credentials$/i, /^auth\.json$/i,
  /^\.pypirc$/i, /^service[-_]?account.*\.json$/i, /^terraform\.tfstate(\..*)?$/i, /\.tfvars$/i,
];
const SENSITIVE_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.claude', '.codex']);

export function isSensitivePath(p: string): boolean {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  if (parts.some((s) => SENSITIVE_DIRS.has(s.toLowerCase()))) return true;
  const name = basename(p);
  return SENSITIVE_NAME.some((re) => re.test(name));
}

export const SESSION_COOKIE = 'nexus_dev';

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function buildCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${secure ? '; Secure' : ''}`;
}

/** Limitador em memória: janela deslizante por chave. */
export class RateLimiter {
  hits = new Map<string, number[]>();
  limit: number;
  windowMs: number;
  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }
  /** Registra um evento; false se estourou. */
  hit(key: string, t = Date.now()): boolean {
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    arr.push(t);
    this.hits.set(key, arr);
    return arr.length <= this.limit;
  }
  blocked(key: string, t = Date.now()): boolean {
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    return arr.length >= this.limit;
  }
}
