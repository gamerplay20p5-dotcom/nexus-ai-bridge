// Cliente JSON-RPC 2.0 sobre NDJSON (stdio) para `agy acp`. spawn sem shell; stderr separado; tramas limitadas.
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export type Json = any;
export type RpcError = Error & { code?: string; rpc?: { code?: number; message?: string; data?: unknown } };

const MAX_FRAME = 8 * 1024 * 1024;

export class AcpClient {
  #proc: ChildProcessWithoutNullStreams;
  #nextId = 1;
  #pending = new Map<number | string, { resolve: (v: Json) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout; method: string }>();
  #buf = '';
  #dropping = false;
  #stderr: string[] = [];
  #closed = false;
  readonly exited: Promise<number | null>;
  onNotification: (method: string, params: Json) => void = () => {};
  /** Requisições do agente ao cliente (ex.: session/request_permission). Retorne o result ou lance erro. */
  onRequest: (method: string, params: Json) => Promise<Json> = async () => { throw new Error('method not found'); };
  onExit: (code: number | null) => void = () => {};

  constructor(exe: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
    this.#proc = spawn(exe, args, { cwd, env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: false });
    this.#proc.stdout.setEncoding('utf8');
    this.#proc.stdout.on('data', (d: string) => this.#onData(d));
    this.#proc.stderr.setEncoding('utf8');
    this.#proc.stderr.on('data', (d: string) => { this.#stderr.push(d.slice(0, 500)); if (this.#stderr.length > 20) this.#stderr.shift(); });
    this.#proc.stdin.on('error', () => {});
    this.exited = new Promise((resolve) => {
      this.#proc.on('error', (e) => { this.#fail(new Error(`spawn falhou: ${e.message}`)); resolve(null); });
      this.#proc.on('exit', (code) => { this.#closed = true; this.#fail(new Error(`agy acp encerrou (código ${code})`)); resolve(code); this.onExit(code); });
    });
  }

  get closed(): boolean { return this.#closed; }
  get stderrTail(): string[] { return this.#stderr.slice(); }

  #fail(e: Error): void {
    this.#closed = true;
    for (const [, p] of this.#pending) { if (p.timer) clearTimeout(p.timer); p.reject(Object.assign(e, { code: 'provider' })); }
    this.#pending.clear();
  }

  #onData(chunk: string): void {
    this.#buf += chunk;
    let i: number;
    while ((i = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, i); this.#buf = this.#buf.slice(i + 1);
      if (this.#dropping) { this.#dropping = false; continue; }
      if (line.trim()) this.#onLine(line);
    }
    if (this.#buf.length > MAX_FRAME) { this.#buf = ''; this.#dropping = true; } // trama gigante: descarta até o próximo \n
  }

  #onLine(line: string): void {
    let m: Json; try { m = JSON.parse(line); } catch { return; }
    if (m.method && m.id !== undefined) { // requisição do agente
      void this.onRequest(m.method, m.params).then(
        (result) => this.#write({ jsonrpc: '2.0', id: m.id, result: result ?? {} }),
        (e: Error) => this.#write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: String(e.message).slice(0, 200) } }),
      );
      return;
    }
    if (m.method) { try { this.onNotification(m.method, m.params); } catch { /* handler não derruba o leitor */ } return; }
    if (m.id !== undefined && this.#pending.has(m.id)) {
      const p = this.#pending.get(m.id)!; this.#pending.delete(m.id); if (p.timer) clearTimeout(p.timer);
      if (m.error) p.reject(Object.assign(new Error(m.error.message ?? 'erro RPC'), { rpc: m.error, code: 'provider' }));
      else p.resolve(m.result);
    }
  }

  #write(obj: unknown): void { if (!this.#closed) this.#proc.stdin.write(JSON.stringify(obj) + '\n'); }

  request(method: string, params: Json, timeoutMs: number | null = 60_000): Promise<Json> {
    if (this.#closed) return Promise.reject(Object.assign(new Error('agy acp não está em execução'), { code: 'provider' }));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const entry: { resolve: (v: Json) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout; method: string } = { resolve, reject, method };
      if (timeoutMs) entry.timer = setTimeout(() => { this.#pending.delete(id); reject(Object.assign(new Error(`timeout em ${method}`), { code: 'provider' })); }, timeoutMs);
      this.#pending.set(id, entry);
      this.#write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: Json): void { this.#write({ jsonrpc: '2.0', method, params }); }

  async close(): Promise<void> {
    if (this.#closed) return;
    try { this.#proc.stdin.end(); } catch { /* ignore */ }
    const t = setTimeout(() => { try { this.#proc.kill(); } catch { /* ignore */ } }, 2000);
    await this.exited; clearTimeout(t);
  }
}
