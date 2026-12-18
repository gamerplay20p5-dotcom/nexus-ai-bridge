// Cliente JSON-RPC (NDJSON) por stdio para `codex app-server`. spawn sem shell, stderr separado,
// tramas limitadas. Nunca loga conteúdo de conversa nem credenciais.
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

const MAX_FRAME = 8_000_000;

export type RpcError = Error & { rpc?: { code?: number; message?: string; data?: unknown } };
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; method: string };

export type RpcHandlers = {
  onNotification: (method: string, params: any) => void;
  /** Requisição do servidor ao cliente. Retorna o resultado ou lança para responder com erro. */
  onServerRequest: (method: string, params: any, id: number | string) => Promise<unknown>;
  onExit: (code: number | null) => void;
};

export class RpcClient {
  readonly proc: ChildProcessWithoutNullStreams;
  stderrTail: string[] = [];
  closed = false;
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #buf = '';
  #skipping = false;
  #handlers: RpcHandlers;

  constructor(cmd: string, args: string[], handlers: RpcHandlers, env?: NodeJS.ProcessEnv) {
    this.#handlers = handlers;
    this.proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: false, ...(env ? { env } : {}) });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.proc.stdout.on('data', (d: string) => this.#onData(d));
    this.proc.stderr.on('data', (d: string) => {
      this.stderrTail.push(...d.split(/\r?\n/).filter(Boolean).map((l) => l.slice(0, 300)));
      if (this.stderrTail.length > 50) this.stderrTail.splice(0, this.stderrTail.length - 50);
    });
    this.proc.stdin.on('error', () => {});
    this.proc.on('error', (e) => this.#onClose(null, e));
    this.proc.on('exit', (c) => this.#onClose(c));
  }

  #onClose(code: number | null, err?: Error) {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(new Error(err ? `falha ao iniciar codex: ${err.message}` : `codex app-server encerrou (código ${code}) durante ${p.method}`));
    }
    this.#pending.clear();
    this.#handlers.onExit(code);
  }

  #onData(chunk: string) {
    this.#buf += chunk;
    let i: number;
    while ((i = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, i);
      this.#buf = this.#buf.slice(i + 1);
      if (this.#skipping) { this.#skipping = false; continue; }
      this.#onLine(line);
    }
    if (this.#buf.length > MAX_FRAME) { this.#buf = ''; this.#skipping = true; } // trama gigante: descarta
  }

  #onLine(line: string) {
    if (!line.trim()) return;
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && m.method === undefined) {
      const p = this.#pending.get(m.id);
      if (!p) return;
      this.#pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(Object.assign(new Error(m.error.message ?? 'erro rpc'), { rpc: m.error }));
      else p.resolve(m.result);
      return;
    }
    if (m.method !== undefined && m.id !== undefined) {
      this.#handlers.onServerRequest(m.method, m.params, m.id).then(
        (result) => this.#write({ jsonrpc: '2.0', id: m.id, result }),
        (e: Error) => this.#write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: String(e?.message ?? e).slice(0, 200) } }),
      );
      return;
    }
    if (m.method !== undefined) {
      try { this.#handlers.onNotification(m.method, m.params); } catch { /* handler nunca derruba o leitor */ }
    }
  }

  #write(obj: unknown) {
    if (this.closed || !this.proc.stdin.writable) return;
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  request<T = any>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('codex app-server não está em execução'));
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`timeout em ${method}`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer, method });
      this.#write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params?: unknown) {
    this.#write({ jsonrpc: '2.0', method, params });
  }

  async close() {
    if (this.closed) return;
    try { this.proc.stdin.end(); } catch { /* ignore */ }
    const pid = this.proc.pid;
    const t = setTimeout(() => {
      try {
        if (process.platform === 'win32' && pid) spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, shell: false }).on('error', () => {});
        else this.proc.kill();
      } catch { /* ignore */ }
    }, 1500);
    await new Promise<void>((r) => { if (this.closed) r(); else this.proc.once('exit', () => r()); });
    clearTimeout(t);
  }
}
