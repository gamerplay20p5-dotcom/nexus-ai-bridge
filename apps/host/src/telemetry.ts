import { cpus, totalmem, freemem, platform } from 'node:os';
import type { GameModeState, HostTelemetry } from '../../../packages/contracts/src/index.ts';

let last = snapshot();
function snapshot(): { idle: number; total: number } {
  let idle = 0, total = 0;
  for (const c of cpus()) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  }
  return { idle, total };
}

export function cpuPercent(): number {
  const cur = snapshot();
  const dt = cur.total - last.total;
  const di = cur.idle - last.idle;
  last = cur;
  return dt > 0 ? Math.max(0, Math.min(100, Math.round((1 - di / dt) * 100))) : 0;
}

export function telemetry(gameMode: GameModeState): HostTelemetry {
  const tm = totalmem();
  return {
    cpuPercent: cpuPercent(),
    memUsedPercent: Math.round(((tm - freemem()) / tm) * 100),
    gameMode,
    uptimeSec: Math.round(process.uptime()),
    platform: platform(),
  };
}
