import { randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { audit } from './db.ts';
import { RateLimiter } from './security.ts';
import { HttpError, newToken, now, sha256hex, uuid } from './util.ts';

export const PAIR_TTL_MS = 5 * 60_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I

export type PairState = 'pending' | 'approved' | 'denied' | 'expired';

export type DeviceRow = { id: string; name: string; token_hash: string; created_at: number; last_seen_at: number | null; revoked_at: number | null; ip: string | null };

export function normalizeCode(c: string): string {
  return c.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export class PairingService {
  db: DatabaseSync;
  /** Tokens aprovados aguardando a entrega única ao aparelho (nunca persistidos em claro). */
  private tokens = new Map<string, string>();
  private perIp: RateLimiter;
  private failuresGlobal: RateLimiter;
  private startLimiter: RateLimiter;
  ttlMs: number;

  constructor(db: DatabaseSync, opts: { ttlMs?: number; perIpLimit?: number; globalFailLimit?: number } = {}) {
    this.db = db;
    this.ttlMs = opts.ttlMs ?? PAIR_TTL_MS;
    this.perIp = new RateLimiter(opts.perIpLimit ?? 5, 5 * 60_000); // 5 tentativas por IP / 5 min
    this.failuresGlobal = new RateLimiter(opts.globalFailLimit ?? 20, 5 * 60_000);
    this.startLimiter = new RateLimiter(20, 60_000);
  }

  start(): { code: string; expiresAt: number } {
    if (!this.startLimiter.hit('start')) throw new HttpError(429, 'rate_limited', 'Muitos códigos gerados.');
    this.db.prepare('DELETE FROM pairing_codes WHERE expires_at < ?').run(now() - 3600_000);
    let code = '';
    for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)];
    const t = now();
    this.db.prepare('INSERT INTO pairing_codes(code_hash, created_at, expires_at) VALUES (?,?,?)').run(sha256hex(code), t, t + this.ttlMs);
    audit(this.db, 'pairing.start', null);
    return { code, expiresAt: t + this.ttlMs };
  }

  redeem(rawCode: string, deviceName: string, ip: string): { requestId: string } {
    if (this.perIp.blocked(ip) || this.failuresGlobal.blocked('global')) {
      throw new HttpError(429, 'rate_limited', 'Muitas tentativas. Aguarde alguns minutos.');
    }
    this.perIp.hit(ip);
    const code = normalizeCode(rawCode);
    const hash = sha256hex(code);
    const t = now();
    const row = this.db.prepare('SELECT * FROM pairing_codes WHERE code_hash=?').get(hash) as
      | { expires_at: number; used_at: number | null }
      | undefined;
    // Uso único: marca como usado atomicamente.
    let ok = false;
    if (row && row.used_at === null && row.expires_at >= t) {
      const r = this.db.prepare('UPDATE pairing_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL').run(t, hash);
      ok = Number(r.changes) === 1;
    }
    if (!ok) {
      this.failuresGlobal.hit('global');
      audit(this.db, 'pairing.redeem_failed', null, undefined, ip);
      throw new HttpError(400, 'invalid_code', 'Código inválido, expirado ou já usado.');
    }
    const id = uuid();
    this.db.prepare('INSERT INTO pairing_requests(id, device_name, ip, state, created_at, expires_at) VALUES (?,?,?,?,?,?)').run(
      id, deviceName, ip, 'pending', t, t + this.ttlMs,
    );
    audit(this.db, 'pairing.redeem', null, { requestId: id, deviceName }, ip);
    return { requestId: id };
  }

  private expireStale(): void {
    this.db.prepare("UPDATE pairing_requests SET state='expired' WHERE state='pending' AND expires_at < ?").run(now());
  }

  pending(): { id: string; deviceName: string; ip: string | null; createdAt: number; expiresAt: number }[] {
    this.expireStale();
    const rows = this.db.prepare("SELECT * FROM pairing_requests WHERE state='pending' ORDER BY created_at").all() as {
      id: string; device_name: string; ip: string | null; created_at: number; expires_at: number;
    }[];
    return rows.map((r) => ({ id: r.id, deviceName: r.device_name, ip: r.ip, createdAt: r.created_at, expiresAt: r.expires_at }));
  }

  decide(requestId: string, approve: boolean, by = 'local'): void {
    this.expireStale();
    const row = this.db.prepare('SELECT * FROM pairing_requests WHERE id=?').get(requestId) as
      | { state: string; device_name: string; ip: string | null }
      | undefined;
    if (!row) throw new HttpError(404, 'not_found', 'Pedido inexistente.');
    if (row.state !== 'pending') throw new HttpError(409, 'not_pending', `Pedido já está ${row.state}.`);
    const t = now();
    if (!approve) {
      this.db.prepare("UPDATE pairing_requests SET state='denied', decided_at=? WHERE id=?").run(t, requestId);
      audit(this.db, 'pairing.denied', null, { requestId, by });
      return;
    }
    const token = newToken();
    const deviceId = uuid();
    this.db.prepare('INSERT INTO devices(id, name, token_hash, created_at, ip) VALUES (?,?,?,?,?)').run(deviceId, row.device_name, sha256hex(token), t, row.ip);
    this.db.prepare("UPDATE pairing_requests SET state='approved', decided_at=?, device_id=? WHERE id=?").run(t, deviceId, requestId);
    this.tokens.set(requestId, token);
    audit(this.db, 'pairing.approved', deviceId, { requestId, by });
  }

  /** Estado público. Quando aprovado, entrega o token UMA vez (depois responde só state/deviceId sem token). */
  status(requestId: string): { state: PairState; deviceId?: string; token?: string } {
    this.expireStale();
    const row = this.db.prepare('SELECT state, device_id, delivered FROM pairing_requests WHERE id=?').get(requestId) as
      | { state: PairState; device_id: string | null; delivered: number }
      | undefined;
    if (!row) throw new HttpError(404, 'not_found', 'Pedido inexistente.');
    if (row.state === 'approved') {
      const token = this.tokens.get(requestId);
      if (token && row.delivered === 0) {
        this.tokens.delete(requestId);
        this.db.prepare('UPDATE pairing_requests SET delivered=1 WHERE id=?').run(requestId);
        return { state: 'approved', deviceId: row.device_id!, token };
      }
      return { state: 'approved', deviceId: row.device_id! };
    }
    return { state: row.state };
  }

  /** Dispositivo pelo token (hash) — null se inexistente ou revogado. */
  authenticate(token: string): DeviceRow | null {
    const row = this.db.prepare('SELECT * FROM devices WHERE token_hash=?').get(sha256hex(token)) as DeviceRow | undefined;
    if (!row || row.revoked_at !== null) return null;
    const t = now();
    if (!row.last_seen_at || t - row.last_seen_at > 60_000) {
      this.db.prepare('UPDATE devices SET last_seen_at=? WHERE id=?').run(t, row.id);
    }
    return row;
  }

  listDevices(): { id: string; name: string; createdAt: number; lastSeenAt: number | null; revokedAt: number | null }[] {
    const rows = this.db.prepare('SELECT * FROM devices ORDER BY created_at DESC').all() as DeviceRow[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastSeenAt: r.last_seen_at, revokedAt: r.revoked_at }));
  }

  revoke(deviceId: string): boolean {
    const r = this.db.prepare('UPDATE devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now(), deviceId);
    return Number(r.changes) === 1;
  }
}
