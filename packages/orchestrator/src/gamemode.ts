import os from 'node:os';
import { execFile } from 'node:child_process';
import type { GameModeState, HostTelemetry } from '@nexus/contracts';

/** Executáveis (nome do processo, minúsculo, sem .exe) de jogos conhecidos. Editável via opção/`userGames`. */
export const KNOWN_GAME_PROCESSES: string[] = [
  'valorant-win64-shipping', 'cs2', 'csgo', 'dota2', 'fortniteclient-win64-shipping', 'league of legends',
  'r5apex', 'overwatch', 'gta5', 'gtav', 'rdr2', 'eldenring', 'cyberpunk2077', 'witcher3', 'robloxplayerbeta',
  'destiny2', 'rocketleague', 'helldivers2', 'palworld-win64-shipping', 'bg3', 'bg3_dx11', 'starfield',
  'hogwartslegacy', 'eurotrucks2', 'fallguys_client', 'minecraft.windows', 'tslgame', 'deadbydaylight-win64-shipping',
];

/** Processos que nunca tocamos ao baixar prioridade (interativos/sistema). */
const NEVER_TOUCH = new Set(['conhost', 'explorer', 'windowsterminal', 'wt', 'dwm', 'csrss', 'winlogon', 'svchost']);

export type ProcInfo = { pid: number; ppid: number; name: string };

export type GameModeOptions = {
  onChange?: (state: GameModeState) => void;
  getRunningTurns?: () => number;
  /** Lista de nomes de processos em execução (injetável nos testes). */
  listProcessNames?: () => Promise<string[]>;
  /** Lista pid/ppid/nome (injetável nos testes). */
  listProcesses?: () => Promise<ProcInfo[]>;
  setPriority?: (pid: number, priority: number) => void;
  knownGames?: string[];
  userGames?: string[];
  normalConcurrency?: number;
  pollMs?: number;
  rootPid?: number;
};

const DEFAULT_STATE = (): GameModeState => ({
  enabled: false, auto: true, detectedGame: null,
  limits: { maxConcurrentTurns: 1, pauseBuilds: true, lowerChildPriority: true },
});

function ps(script: string, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** Somente nomes de processo (tasklist nativo, sem PowerShell); não lê memória nem injeta nada. */
export async function defaultListProcessNames(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  const out = await new Promise<string>((resolve, reject) => {
    execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { timeout: 15_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
  return out.split(/\r?\n/).map((l) => /^"([^"]+)"/.exec(l)?.[1]?.toLowerCase().replace(/\.exe$/, '') ?? '').filter(Boolean);
}

export async function defaultListProcesses(): Promise<ProcInfo[]> {
  if (process.platform !== 'win32') return [];
  const out = await ps('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress');
  if (!out.trim()) return [];
  const raw = JSON.parse(out);
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr.map((p: any) => ({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), name: String(p.Name ?? '').toLowerCase().replace(/\.exe$/, '') }));
}

export type GameMode = ReturnType<typeof createGameMode>;

export function createGameMode(opts: GameModeOptions = {}) {
  const state: GameModeState = DEFAULT_STATE();
  const normalConcurrency = opts.normalConcurrency ?? 3;
  const listNames = opts.listProcessNames ?? defaultListProcessNames;
  const listProcs = opts.listProcesses ?? defaultListProcesses;
  const setPrio = opts.setPriority ?? ((pid: number, p: number) => os.setPriority(pid, p));
  const known = new Set((opts.knownGames ?? KNOWN_GAME_PROCESSES).map((s) => s.toLowerCase()));
  const user = new Set((opts.userGames ?? []).map((s) => s.toLowerCase().replace(/\.exe$/, '')));
  const rootPid = opts.rootPid ?? process.pid;
  let timer: ReturnType<typeof setInterval> | null = null;
  let autoEnabled = false; // ligado pela detecção automática
  let polling = false;
  let lowered = false; // host já está com prioridade baixa por causa do modo jogo
  let lastCpu = os.cpus();

  const snapshot = (): GameModeState => ({ ...state, limits: { ...state.limits } });
  const notify = () => { try { opts.onChange?.(snapshot()); } catch { /* ignora */ } };

  function isGame(name: string): boolean { return known.has(name) || user.has(name); }

  async function detect(): Promise<string | null> {
    const names = await listNames();
    for (const n of names) if (isGame(n.toLowerCase().replace(/\.exe$/, ''))) return n;
    return null;
  }

  /** Baixa a prioridade apenas dos descendentes não interativos do host. Nunca mexe em jogos nem encerra processos. */
  async function lowerPriorityOfChildren(pid: number = rootPid): Promise<{ changed: number[]; skipped: number[] }> {
    const all = await listProcs();
    const byParent = new Map<number, ProcInfo[]>();
    for (const p of all) { const l = byParent.get(p.ppid) ?? []; l.push(p); byParent.set(p.ppid, l); }
    const desc: ProcInfo[] = []; const seen = new Set<number>([pid]); const stack = [pid];
    while (stack.length) {
      for (const c of byParent.get(stack.pop()!) ?? []) {
        if (seen.has(c.pid)) continue; seen.add(c.pid); desc.push(c); stack.push(c.pid);
      }
    }
    const changed: number[] = []; const skipped: number[] = [];
    for (const p of desc) {
      if (isGame(p.name) || NEVER_TOUCH.has(p.name)) { skipped.push(p.pid); continue; }
      try { setPrio(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); changed.push(p.pid); } catch { skipped.push(p.pid); }
    }
    return { changed, skipped };
  }

  async function poll(): Promise<void> {
    if (polling) return; polling = true;
    try {
      if (state.auto) {
        let game: string | null = null;
        try { game = await detect(); } catch { game = state.detectedGame ?? null; }
        const changedGame = (game ?? null) !== (state.detectedGame ?? null);
        state.detectedGame = game;
        if (game && !state.enabled) { state.enabled = true; autoEnabled = true; notify(); }
        else if (!game && state.enabled && autoEnabled) { state.enabled = false; autoEnabled = false; notify(); }
        else if (changedGame) notify();
      }
      // Prioridade baixa SEM varredura periódica: o próprio host desce uma vez (filhos novos herdam a classe no Windows) e os filhos
      // que já existem são ajustados numa única passada. Nada de PowerShell a cada ciclo durante o jogo.
      if (state.enabled && state.limits.lowerChildPriority) {
        if (!lowered) {
          lowered = true;
          try { setPrio(rootPid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
          try { await lowerPriorityOfChildren(); } catch { /* best effort */ }
        }
      } else if (lowered) {
        lowered = false;
        try { setPrio(rootPid, os.constants.priority.PRIORITY_NORMAL); } catch { /* best effort */ }
      }
    } finally { polling = false; }
  }

  function canStartTurn(o: { heavy?: boolean } = {}): { ok: boolean; reason?: string } {
    if (!state.enabled) return { ok: true };
    if (o.heavy && state.limits.pauseBuilds) return { ok: false, reason: 'Modo jogo: tarefas pesadas/builds pausadas' };
    const running = opts.getRunningTurns?.() ?? 0;
    if (running >= state.limits.maxConcurrentTurns) return { ok: false, reason: `Modo jogo: limite de ${state.limits.maxConcurrentTurns} turno(s) simultâneo(s)` };
    return { ok: true };
  }

  async function telemetry(): Promise<HostTelemetry> {
    const now = os.cpus(); let idle = 0; let total = 0;
    now.forEach((c, i) => {
      const p = lastCpu[i]; if (!p) return;
      const a = c.times, b = p.times;
      const t = (a.user - b.user) + (a.nice - b.nice) + (a.sys - b.sys) + (a.idle - b.idle) + (a.irq - b.irq);
      total += t; idle += a.idle - b.idle;
    });
    lastCpu = now;
    const cpuPercent = total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : 0;
    const memUsedPercent = Math.round((1 - os.freemem() / os.totalmem()) * 1000) / 10;
    return { cpuPercent, memUsedPercent, gameMode: snapshot(), uptimeSec: Math.round(os.uptime()), platform: process.platform };
  }

  return {
    get: snapshot,
    set(patch: { enabled?: boolean; auto?: boolean; limits?: Partial<GameModeState['limits']> }): GameModeState {
      if (typeof patch.auto === 'boolean') state.auto = patch.auto;
      if (typeof patch.enabled === 'boolean') { state.enabled = patch.enabled; autoEnabled = false; }
      if (patch.limits) {
        const l = patch.limits;
        if (Number.isInteger(l.maxConcurrentTurns) && l.maxConcurrentTurns! >= 1) state.limits.maxConcurrentTurns = Math.min(l.maxConcurrentTurns!, normalConcurrency);
        if (typeof l.pauseBuilds === 'boolean') state.limits.pauseBuilds = l.pauseBuilds;
        if (typeof l.lowerChildPriority === 'boolean') state.limits.lowerChildPriority = l.lowerChildPriority;
      }
      notify();
      if (state.auto) void poll();
      return snapshot();
    },
    start(): void {
      if (timer) return;
      void poll();
      timer = setInterval(() => void poll(), opts.pollMs ?? 60_000);
      timer.unref?.();
    },
    stop(): void { if (timer) clearInterval(timer); timer = null; },
    poll,
    canStartTurn,
    concurrencyLimit: (): number => (state.enabled ? Math.min(state.limits.maxConcurrentTurns, normalConcurrency) : normalConcurrency),
    telemetry,
    lowerPriorityOfChildren,
    addUserGame(name: string): void { user.add(name.toLowerCase().replace(/\.exe$/, '')); },
    removeUserGame(name: string): void { user.delete(name.toLowerCase().replace(/\.exe$/, '')); },
    listUserGames: (): string[] => [...user],
  };
}
