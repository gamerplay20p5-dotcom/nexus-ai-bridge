import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type NexusConfig = {
  port: number;
  bind: string;
  allowedRoots: string[];
  approvalTimeoutMs: number;
  maxConcurrentTurns: number;
  /** Quantos eventos manter no log persistido (replay do WS). */
  eventRetention: number;
  /** URL pública (ex.: https://pc.tailnet.ts.net) usada no QR; vazio = detectar/usar loopback. */
  publicUrl: string;
  /** Hosts extras aceitos no header Host (além de localhost/127.0.0.1/[::1]/*.ts.net). */
  allowedHosts: string[];
  logMaxBytes: number;
  logKeepFiles: number;
  /** Dá a Codex o modo 'full-access' (sandbox desligado) e aprovação automática aos Contatos. Desligado por padrão: ligue com cautela. */
  fullAccess: boolean;
};

export function dataDir(): string {
  if (process.env.NEXUS_HOME) return process.env.NEXUS_HOME;
  const base = process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  return join(base, 'Nexus');
}

export function defaultConfig(): NexusConfig {
  const home = homedir();
  return {
    port: 4477,
    bind: '127.0.0.1',
    // Pasta do usuário inteira; a denylist (security.ts) protege AppData, credenciais e sistema.
    allowedRoots: [join(home, 'NexusTestWorkspace'), home],
    approvalTimeoutMs: 600_000,
    maxConcurrentTurns: 3,
    eventRetention: 20_000,
    publicUrl: '',
    allowedHosts: [],
    logMaxBytes: 5 * 1024 * 1024,
    logKeepFiles: 5,
    fullAccess: process.env.NEXUS_FULL_ACCESS === '1',
  };
}

export function loadConfig(dir: string, overrides: Partial<NexusConfig> = {}): NexusConfig {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'config.json');
  const defaults = defaultConfig();
  let user: Partial<NexusConfig> = {};
  if (existsSync(file)) {
    try {
      user = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`config.json inválido em ${file}: ${(e as Error).message}`);
    }
  } else {
    writeFileSync(file, JSON.stringify(defaults, null, 2));
  }
  // Migração: garante a pasta do usuário nas raízes sem apagar o que já existir.
  const home = homedir();
  if (existsSync(file) && Array.isArray(user.allowedRoots) && !user.allowedRoots.some((r) => r.toLowerCase().replace(/[\\/]+$/, '') === home.toLowerCase())) {
    user.allowedRoots = [...user.allowedRoots, home];
    writeFileSync(file, JSON.stringify({ ...defaults, ...user }, null, 2));
  }
  const cfg = { ...defaults, ...user, ...overrides } as NexusConfig;
  if (process.env.NEXUS_PORT && !overrides.port) cfg.port = Number(process.env.NEXUS_PORT);
  return cfg;
}
