import type { DatabaseSync } from 'node:sqlite';
import type { AgentAdapter, GameModeState, ProviderId } from '../../../packages/contracts/src/index.ts';
import type { NexusConfig } from './config.ts';
import type { EventBus } from './events.ts';
import type { OrchestrationInstance } from './extensions.ts';
import type { PairingService } from './pairing.ts';
import type { SessionManager } from './sessions.ts';
import type { Logger } from './util.ts';
import type { PolicySettings, SessionRunner } from '../../../packages/contracts/src/index.ts';
import type { DelegationTokens } from './delegation.ts';
import type { MemoryInfo } from './policy.ts';

export type Ctx = {
  dir: string;
  distDir: string;
  config: NexusConfig;
  db: DatabaseSync;
  bus: EventBus;
  log: Logger;
  pairing: PairingService;
  sessions: SessionManager;
  adapters: Map<ProviderId, AgentAdapter>;
  reasons: Map<ProviderId, string>;
  orchestration: { instance: OrchestrationInstance | null; reason?: string };
  roots: () => string[];
  /** Fecha o WS de um dispositivo (revogação imediata). */
  dropDevice: (deviceId: string) => void;
  wsCount: () => number;
  gameMode: () => GameModeState;
  setGameMode: (patch: { enabled?: boolean; auto?: boolean; limits?: Partial<GameModeState['limits']> }) => GameModeState;
  /** Rotas já registradas pelo plugin do orquestrador ("METHOD /url"). */
  registered: Set<string>;
  policy: () => PolicySettings;
  memory: () => MemoryInfo;
  delegation: DelegationTokens;
  runner: SessionRunner;
  accounts: import('./accounts.ts').AccountService;
  /** Motor de salas (packages/rooms), se carregado. */
  rooms: { engine: any | null; reason?: string };
  publicBase: () => Promise<string>;
};
