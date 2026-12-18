import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AdapterOptions, AgentAdapter, ProviderId, ProviderStatus } from '../../../packages/contracts/src/index.ts';
import { PROVIDERS } from '../../../packages/contracts/src/index.ts';
import { errMsg, type Logger } from './util.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');

const NO_CAPS = {
  list: false, history: false, resume: false, liveAttach: false, approvals: false, cancel: false, steer: false,
  models: false, quota: false, usage: false, attachments: false, fork: false, commands: false,
};

export function unavailableStatus(provider: ProviderId, note: string): ProviderStatus {
  return { provider, installed: false, loggedIn: 'unknown', capabilities: { ...NO_CAPS }, note };
}

/** Resolve a entrada de um pacote do workspace caso o link em node_modules não exista. */
function workspaceEntry(dir: string): string | null {
  const pj = join(dir, 'package.json');
  if (!existsSync(pj)) return null;
  try {
    const j = JSON.parse(readFileSync(pj, 'utf8'));
    let e: unknown = j.exports;
    if (e && typeof e === 'object' && '.' in (e as object)) e = (e as Record<string, unknown>)['.'];
    if (e && typeof e === 'object') e = (e as Record<string, unknown>).import ?? (e as Record<string, unknown>).default;
    const rel = (typeof e === 'string' ? e : j.main) ?? 'src/index.ts';
    const full = join(dir, rel);
    return existsSync(full) ? full : null;
  } catch {
    return null;
  }
}

/** Import dinâmico tolerante: pacote nomeado; se não resolver, tenta o diretório do workspace. */
export async function tolerantImport(name: string, workspaceDir: string): Promise<Record<string, unknown>> {
  try {
    return (await import(name)) as Record<string, unknown>;
  } catch (e1) {
    const entry = workspaceEntry(join(REPO, workspaceDir));
    if (!entry) throw e1;
    return (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
  }
}

export type AdapterRegistry = {
  adapters: Map<ProviderId, AgentAdapter>;
  reasons: Map<ProviderId, string>;
};

export async function loadAdapters(opts: AdapterOptions, log: Logger): Promise<AdapterRegistry> {
  const adapters = new Map<ProviderId, AgentAdapter>();
  const reasons = new Map<ProviderId, string>();
  for (const p of PROVIDERS) {
    try {
      const mod = await tolerantImport(`@nexus/adapter-${p}`, `packages/adapters/${p}`);
      const create = mod.createAdapter as ((o: AdapterOptions) => AgentAdapter | Promise<AgentAdapter>) | undefined;
      if (typeof create !== 'function') throw new Error('o pacote não exporta createAdapter');
      adapters.set(p, await create(opts));
      log.info(`adaptador ${p} carregado`);
    } catch (e) {
      const why = `adaptador indisponível: ${errMsg(e)}`;
      reasons.set(p, why);
      log.warn(`adaptador ${p}: ${why}`);
    }
  }
  return { adapters, reasons };
}
