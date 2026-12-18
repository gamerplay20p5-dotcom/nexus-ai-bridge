import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountLoginState, AccountProfile, AdapterOptions, AgentAdapter, ProviderId, QuotaSnapshot } from '../../../packages/contracts/src/index.ts';
import { PROVIDERS } from '../../../packages/contracts/src/index.ts';
import { tolerantImport } from './adapters.ts';
import { audit } from './db.ts';
import type { EventBus } from './events.ts';
import { HttpError, errMsg, now, uuid, type Logger } from './util.ts';

type Row = { id: string; provider: ProviderId; label: string; home_dir: string; created_at: number; is_default: number };
export type AdapterFactory = (provider: ProviderId, opts: AdapterOptions) => AgentAdapter | Promise<AgentAdapter>;
type Login = { state: AccountLoginState; cancel?: () => void };

const DEFAULT_LABEL: Record<ProviderId, string> = { codex: 'Codex (conta padrão)', claude: 'Claude (conta padrão)', antigravity: 'Antigravity (conta padrão)' };
/** Provedores com isolamento de perfil implementado (CODEX_HOME). */
const MULTI_ACCOUNT: Partial<Record<ProviderId, (home: string) => Record<string, string>>> = {
  codex: (home) => ({ CODEX_HOME: home }),
};

export const defaultAccountId = (p: ProviderId): string => `default-${p}`;
/** null = conta padrão do provedor. */
export function normalizeProfile(id: string | null | undefined): string | null {
  if (!id || id === 'default' || id.startsWith('default-')) return null;
  return id;
}

export class AccountService {
  db: DatabaseSync;
  dir: string;
  bus: EventBus;
  log: Logger;
  defaults: Map<ProviderId, AgentAdapter>;
  baseOpts: AdapterOptions;
  factory: AdapterFactory;
  private custom = new Map<string, AgentAdapter>();
  private logins = new Map<string, Login>();
  private infoCache = new Map<string, { at: number; v: { loggedIn: boolean | 'unknown'; plan?: string; email?: string } }>();

  constructor(deps: { db: DatabaseSync; dir: string; bus: EventBus; log: Logger; defaults: Map<ProviderId, AgentAdapter>; baseOpts: AdapterOptions; factory?: AdapterFactory }) {
    this.db = deps.db; this.dir = deps.dir; this.bus = deps.bus; this.log = deps.log; this.defaults = deps.defaults; this.baseOpts = deps.baseOpts;
    this.factory = deps.factory ?? (async (provider, opts) => {
      const mod = await tolerantImport(`@nexus/adapter-${provider}`, `packages/adapters/${provider}`);
      const create = mod.createAdapter as (o: AdapterOptions) => AgentAdapter | Promise<AgentAdapter>;
      return create(opts);
    });
  }

  private rows(): Row[] {
    return this.db.prepare('SELECT * FROM accounts ORDER BY created_at').all() as Row[];
  }
  private row(id: string): Row | undefined {
    return this.db.prepare('SELECT * FROM accounts WHERE id=?').get(id) as Row | undefined;
  }

  /** Instancia os adaptadores das contas já cadastradas (no start do host). */
  async init(): Promise<void> {
    for (const r of this.rows()) {
      try { await this.instantiate(r); } catch (e) { this.log.warn(`conta ${r.id}: adaptador indisponível`, { e: errMsg(e) }); }
    }
  }

  private async instantiate(r: Row): Promise<AgentAdapter> {
    const envOf = MULTI_ACCOUNT[r.provider];
    if (!envOf) throw new HttpError(400, 'multi_account_unsupported', 'multi-conta ainda não suportada para este provedor');
    mkdirSync(r.home_dir, { recursive: true });
    const a = await this.factory(r.provider, { ...this.baseOpts, profileId: r.id, env: envOf(r.home_dir) });
    this.custom.set(r.id, a);
    return a;
  }

  adapterOf(provider: ProviderId, profileId: string | null | undefined): AgentAdapter | undefined {
    const p = normalizeProfile(profileId);
    if (!p) return this.defaults.get(provider);
    const a = this.custom.get(p);
    return a && this.row(p)?.provider === provider ? a : undefined;
  }

  /** Resolve o id público (default-<provider> ou custom). */
  resolve(id: string): { provider: ProviderId; profileId: string | null; label: string; isDefault: boolean; adapter: AgentAdapter | undefined; createdAt: number } {
    const m = id.match(/^default-(codex|claude|antigravity)$/);
    if (m) {
      const provider = m[1] as ProviderId;
      return { provider, profileId: null, label: DEFAULT_LABEL[provider], isDefault: true, adapter: this.defaults.get(provider), createdAt: 0 };
    }
    const r = this.row(id);
    if (!r) throw new HttpError(404, 'not_found', 'Conta não encontrada.');
    return { provider: r.provider, profileId: r.id, label: r.label, isDefault: false, adapter: this.custom.get(r.id), createdAt: r.created_at };
  }

  labelOf(profileId: string | null | undefined, provider?: ProviderId): string | undefined {
    const p = normalizeProfile(profileId);
    if (p) return this.row(p)?.label;
    return provider ? DEFAULT_LABEL[provider] : undefined;
  }

  private async info(key: string, a: AgentAdapter | undefined): Promise<{ loggedIn: boolean | 'unknown'; plan?: string; email?: string }> {
    const c = this.infoCache.get(key);
    if (c && now() - c.at < 30_000) return c.v;
    let v: { loggedIn: boolean | 'unknown'; plan?: string; email?: string } = { loggedIn: 'unknown' };
    if (a) {
      try {
        if (a.accountInfo) v = await a.accountInfo();
        else { const d = await a.detect(); v = { loggedIn: d.loggedIn, plan: d.note }; }
      } catch { /* mantém unknown */ }
    }
    this.infoCache.set(key, { at: now(), v });
    return v;
  }

  async profile(id: string): Promise<AccountProfile> {
    const r = this.resolve(id);
    const i = await this.info(id, r.adapter);
    return {
      id, provider: r.provider, label: r.label, isDefault: r.isDefault, loggedIn: i.loggedIn,
      ...(i.plan ? { plan: i.plan } : {}), ...(i.email ? { email: i.email } : {}), createdAt: r.createdAt,
    };
  }

  async list(provider?: ProviderId): Promise<AccountProfile[]> {
    const ids = [...PROVIDERS.filter((p) => !provider || p === provider).map(defaultAccountId), ...this.rows().filter((r) => !provider || r.provider === provider).map((r) => r.id)];
    const all = await Promise.all(ids.map((id) => this.profile(id)));
    for (const a of all) { // mesmo e-mail em duas contas do mesmo provedor = login embaraçado (limites iguais nas duas)
      const twin = a.email ? all.find((b) => b.id !== a.id && b.provider === a.provider && b.email && b.email === a.email) : undefined;
      if (twin) a.duplicateOf = twin.label;
    }
    return all;
  }

  /** Contas (não padrão) logadas, para sync/cotas. */
  async syncSources(): Promise<{ provider: ProviderId; profileId: string; adapter: AgentAdapter }[]> {
    const out: { provider: ProviderId; profileId: string; adapter: AgentAdapter }[] = [];
    for (const r of this.rows()) {
      const a = this.custom.get(r.id);
      if (!a) continue;
      const i = await this.info(r.id, a);
      if (i.loggedIn === false) continue; // sem login: pula
      out.push({ provider: r.provider, profileId: r.id, adapter: a });
    }
    return out;
  }

  async create(provider: ProviderId, label: string, actor: string | null): Promise<AccountProfile> {
    if (!MULTI_ACCOUNT[provider]) throw new HttpError(400, 'multi_account_unsupported', 'multi-conta ainda não suportada para este provedor');
    const id = `a-${uuid().slice(0, 8)}`;
    const home = join(this.dir, 'accounts', provider, id);
    this.db.prepare('INSERT INTO accounts(id, provider, label, home_dir, created_at, is_default) VALUES (?,?,?,?,?,0)').run(id, provider, label, home, now());
    try { await this.instantiate(this.row(id)!); } catch (e) {
      this.db.prepare('DELETE FROM accounts WHERE id=?').run(id);
      throw e instanceof HttpError ? e : new HttpError(503, 'provider_unavailable', `Adaptador indisponível: ${errMsg(e)}`);
    }
    audit(this.db, 'account.create', actor, { id, provider, label });
    return this.profile(id);
  }

  rename(id: string, label: string, actor: string | null): Promise<AccountProfile> {
    const r = this.resolve(id);
    if (r.isDefault) throw new HttpError(400, 'default_account', 'A conta padrão não pode ser renomeada.');
    this.db.prepare('UPDATE accounts SET label=? WHERE id=?').run(label, id);
    audit(this.db, 'account.rename', actor, { id, label });
    return this.profile(id);
  }

  async remove(id: string, actor: string | null): Promise<void> {
    const r = this.resolve(id);
    if (r.isDefault) throw new HttpError(400, 'default_account', 'A conta padrão não pode ser removida.');
    this.logins.get(id)?.cancel?.();
    this.logins.delete(id);
    const row = this.row(id)!;
    const a = this.custom.get(id);
    this.custom.delete(id);
    await a?.shutdown().catch(() => undefined);
    this.db.prepare('DELETE FROM accounts WHERE id=?').run(id);
    try { rmSync(row.home_dir, { recursive: true, force: true }); } catch { /* ignora */ }
    // sessões locais da conta saem do índice (o histórico no provedor segue intacto)
    this.db.prepare('DELETE FROM sessions WHERE profile_id=?').run(id);
    audit(this.db, 'account.remove', actor, { id });
  }

  private quotaCache: { at: number; list: QuotaSnapshot[] } | null = null;
  /** Um snapshot por conta (padrão + extras) com profileId/accountLabel; as extras consultam o adaptador da conta. */
  async quotas(base: QuotaSnapshot[], refresh = false): Promise<QuotaSnapshot[]> {
    if (!this.quotaCache || refresh || now() - this.quotaCache.at > 60_000) {
      const list: QuotaSnapshot[] = [];
      for (const s of await this.syncSources()) {
        let q: QuotaSnapshot;
        try { q = await s.adapter.quota(); } catch (e) { q = { provider: s.provider, source: 'unknown', measuredAt: now(), windows: [], note: `cota indisponível: ${errMsg(e)}` }; }
        list.push({ ...q, provider: s.provider, profileId: s.profileId, accountLabel: this.labelOf(s.profileId) });
      }
      this.quotaCache = { at: now(), list };
    }
    return [...base.map((q) => (q.profileId ? q : { ...q, accountLabel: this.labelOf(null, q.provider) })), ...this.quotaCache.list];
  }

  // ---------- login ----------
  getLogin(id: string): AccountLoginState {
    this.resolve(id);
    return this.logins.get(id)?.state ?? { state: 'idle' };
  }

  private setLogin(id: string, state: AccountLoginState, cancel?: () => void): void {
    this.logins.set(id, { state, cancel });
    this.infoCache.delete(id);
    this.bus.emit({ type: 'account.login', accountId: id, login: state });
  }

  async startLogin(id: string, actor: string | null): Promise<AccountLoginState> {
    const r = this.resolve(id);
    if (!r.adapter?.beginLogin) throw new HttpError(400, 'login_unsupported', 'Este provedor não suporta login pelo Nexus.');
    const cur = this.logins.get(id);
    if (cur?.state.state === 'pending') return cur.state;
    const h = await r.adapter.beginLogin();
    this.setLogin(id, h.state, h.cancel);
    audit(this.db, 'account.login.start', actor, { id });
    h.done.then((s) => { this.setLogin(id, s); audit(this.db, 'account.login.end', actor, { id, state: s.state }); })
      .catch((e) => this.setLogin(id, { state: 'failed', error: errMsg(e) }));
    return h.state;
  }

  cancelLogin(id: string): AccountLoginState {
    this.resolve(id);
    const cur = this.logins.get(id);
    if (cur?.state.state === 'pending') { try { cur.cancel?.(); } catch { /* ignora */ } this.setLogin(id, { state: 'canceled' }); }
    return this.getLogin(id);
  }

  async logout(id: string, actor: string | null): Promise<void> {
    const r = this.resolve(id);
    if (!r.adapter?.logout) throw new HttpError(400, 'logout_unsupported', 'Este provedor não suporta logout pelo Nexus.');
    await r.adapter.logout();
    this.infoCache.delete(id);
    this.logins.delete(id);
    audit(this.db, 'account.logout', actor, { id });
  }

  async shutdown(): Promise<void> {
    for (const a of this.custom.values()) await a.shutdown().catch(() => undefined);
  }
}
