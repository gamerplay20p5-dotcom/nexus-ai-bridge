import type { AgentAdapter, ProviderId, QuotaSnapshot } from '@nexus/contracts';

export type QuotaAlert = { level: 'warning' | 'critical'; window: string; usedPercent: number };
export type QuotaReport = QuotaSnapshot & { alert?: QuotaAlert };

/** Alerta como dado: >=95% critical, >=80% warning (maior janela vence). */
export function quotaAlert(q: QuotaSnapshot): QuotaAlert | undefined {
  let best: QuotaAlert | undefined;
  for (const w of q.windows) {
    if (w.usedPercent == null) continue;
    const level = w.usedPercent >= 95 ? 'critical' : w.usedPercent >= 80 ? 'warning' : null;
    if (level && (!best || w.usedPercent > best.usedPercent)) best = { level, window: w.label, usedPercent: w.usedPercent };
  }
  return best;
}

export function createQuotaService(
  adapters: Map<ProviderId, AgentAdapter> | AgentAdapter[],
  opts: { ttlMs?: number; perProviderTimeoutMs?: number; now?: () => number } = {},
) {
  const list = adapters instanceof Map ? [...adapters.values()] : adapters;
  const ttl = opts.ttlMs ?? 60_000;
  const tmo = opts.perProviderTimeoutMs ?? 20_000;
  const now = opts.now ?? Date.now;
  const listeners = new Set<(q: QuotaReport) => void>();
  const cache = new Map<ProviderId, QuotaReport>();
  const sig = new Map<ProviderId, string>();
  let fetchedAt = 0;
  let inflight: Promise<QuotaReport[]> | null = null;

  async function one(a: AgentAdapter): Promise<QuotaReport> {
    try {
      const q = await Promise.race([
        a.quota(),
        new Promise<never>((_, rej) => { const t = setTimeout(() => rej(new Error('timeout ao consultar cota')), tmo); t.unref?.(); }),
      ]);
      const snap: QuotaSnapshot = { ...q, provider: a.id, measuredAt: q.measuredAt ?? now() };
      const alert = quotaAlert(snap);
      return alert ? { ...snap, alert } : snap;
    } catch (e: any) {
      return { provider: a.id, source: 'unknown', measuredAt: now(), windows: [], note: `Cota indisponível: ${String(e?.message ?? e).slice(0, 200)}` };
    }
  }

  async function refresh(): Promise<QuotaReport[]> {
    const res = await Promise.all(list.map(one));
    fetchedAt = now();
    for (const r of res) {
      cache.set(r.provider, r);
      const s = JSON.stringify([r.source, r.plan, r.windows, r.note]);
      if (sig.get(r.provider) !== s) { sig.set(r.provider, s); for (const l of listeners) { try { l(r); } catch { /* ignora */ } } }
    }
    return res;
  }

  return {
    async get(forceRefresh = false): Promise<QuotaReport[]> {
      if (!forceRefresh && cache.size && now() - fetchedAt < ttl) return list.map((a) => cache.get(a.id)!).filter(Boolean);
      inflight ??= refresh().finally(() => { inflight = null; });
      return inflight;
    },
    onUpdate(cb: (q: QuotaReport) => void): () => void { listeners.add(cb); return () => listeners.delete(cb); },
  };
}
