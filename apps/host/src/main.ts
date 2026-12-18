import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHost } from './app.ts';
import { dataDir } from './config.ts';

// Pasta de testes do usuário (não toca em projetos existentes).
try { mkdirSync(join(homedir(), 'NexusTestWorkspace'), { recursive: true }); } catch { /* ignora */ }

const host = await createHost({ consoleLog: true });
const pidFile = join(dataDir(), 'host.pid');
try {
  await host.listen();
} catch (e) {
  console.error('Falha ao iniciar o host:', (e as Error).message);
  process.exit(1);
}
writeFileSync(pidFile, String(process.pid));

let stopping = false;
async function stop(sig: string) {
  if (stopping) return;
  stopping = true;
  host.ctx.log.info(`recebido ${sig}, encerrando`);
  const guard = setTimeout(() => process.exit(1), 10_000);
  guard.unref();
  await host.close();
  try { rmSync(pidFile, { force: true }); } catch { /* ignora */ }
  process.exit(0);
}
process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGBREAK', () => void stop('SIGBREAK'));
process.on('unhandledRejection', (e) => host.ctx.log.error('unhandledRejection', { e: String(e) }));
process.on('uncaughtException', (e) => host.ctx.log.error('uncaughtException', { e: String(e) }));
