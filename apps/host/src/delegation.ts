import { randomBytes } from 'node:crypto';
import { now } from './util.ts';

export type DelegationEntry = { token: string; sessionId: string; depth: number; expiresAt: number; count: number; signal: AbortSignal };

/** Tokens efêmeros por turno: vinculam o MCP nexus_agents a {sessionId, depth} e expiram com o turno. */
export class DelegationTokens {
  private map = new Map<string, DelegationEntry>();
  mint(sessionId: string, depth: number, signal: AbortSignal, ttlMs = 3 * 3600_000): DelegationEntry {
    const token = randomBytes(24).toString('base64url');
    const e: DelegationEntry = { token, sessionId, depth, expiresAt: now() + ttlMs, count: 0, signal };
    this.map.set(token, e);
    return e;
  }
  get(token: string | undefined): DelegationEntry | null {
    if (!token) return null;
    const e = this.map.get(token);
    if (!e) return null;
    if (e.expiresAt < now()) { this.map.delete(token); return null; }
    return e;
  }
  revoke(token: string): void { this.map.delete(token); }
}
