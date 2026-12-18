import { setDenyPrefixes } from '../src/security.ts';
setDenyPrefixes([]); // tmp fica sob AppData; a denylist padrão é testada em projects.test.ts
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost, type Host, type HostOptions } from '../src/app.ts';
import { createLogger } from '../src/log.ts';
import { FakeAdapter } from './fake-adapter.ts';
import type { AgentAdapter, ProviderId } from '../../../packages/contracts/src/index.ts';

export type Env = { host: Host; fake: FakeAdapter; dir: string; root: string; cookie: string; req: (m: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: any; headers: any }> };

export function tmp(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export async function makeEnv(over: Partial<HostOptions> & { dir?: string; root?: string; fake?: FakeAdapter } = {}): Promise<Env> {
  const dir = over.dir ?? tmp('nexus-data-');
  const root = over.root ?? tmp('nexus-root-');
  mkdirSync(join(root, 'proj'), { recursive: true });
  const fake = over.fake ?? new FakeAdapter('codex');
  const adapters = over.adapters ?? new Map<ProviderId, AgentAdapter>([['codex', fake]]);
  const host = await createHost({
    dataDir: dir, adapters, skipPlugins: true, rooms: over.rooms, accountFactory: over.accountFactory, logger: createLogger(null),
    config: { allowedRoots: [root], port: 0, ...(over.config ?? {}) }, pairing: over.pairing, memoryInfo: over.memoryInfo,
  });
  const env: Env = {
    host, fake, dir, root, cookie: '',
    async req(m, url, body, headers = {}) {
      const r = await host.app.inject({
        method: m as 'GET', url, payload: body === undefined ? undefined : JSON.stringify(body),
        headers: { 'x-nexus-client': 'pwa', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(env.cookie ? { cookie: env.cookie } : {}), ...headers },
      });
      let json: any = null;
      try { json = r.json(); } catch { /* não-JSON */ }
      return { status: r.statusCode, json, headers: r.headers };
    },
  };
  return env;
}

/** Pareia um aparelho completo e devolve o cookie. */
export async function pairDevice(env: Env, name = 'Teste'): Promise<{ cookie: string; deviceId: string }> {
  const { json: start } = await env.req('POST', '/v1/pairing/start', {});
  const { json: red } = await env.req('POST', '/v1/pairing/redeem', { code: start.code, deviceName: name });
  await env.req('POST', `/v1/pairing/requests/${red.requestId}/approve`, {});
  const r = await env.req('GET', `/v1/pairing/status/${red.requestId}`);
  const sc = String(r.headers['set-cookie']);
  const cookie = sc.split(';')[0]!;
  return { cookie, deviceId: r.json.deviceId };
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(fn: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await wait(15); }
  throw new Error('timeout aguardando condição');
}

/** Abre WS capturando mensagens desde o primeiro frame (hello). */
export async function openWs(env: Env, path: string, cookie = env.cookie): Promise<{ ws: any; msgs: any[]; closed: Promise<number> }> {
  const msgs: any[] = [];
  let resolveClosed!: (c: number) => void;
  const closed = new Promise<number>((r) => { resolveClosed = r; });
  const ws = await env.host.app.injectWS(path, { headers: { host: 'localhost', ...(cookie ? { cookie } : {}) } }, {
    onInit(w: any) {
      w.on('message', (d: Buffer) => msgs.push(JSON.parse(d.toString())));
      w.on('close', (c: number) => resolveClosed(c));
    },
  });
  return { ws, msgs, closed };
}
