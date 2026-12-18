import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProviderId, QuotaSnapshot } from '@nexus/contracts';
import { PROVIDERS } from '@nexus/contracts';
import { api } from '../api';
import { Meter } from '../ui';
import { Chip, Empty, ErrorNote, Icon, ProviderMark, PROVIDER_LABEL, Spinner, StateChip, dur, sessionHref, timeAgo, useNow } from '../ui';
import { PChip, ROOM_STATE } from './Rooms';
import { ApprovalCard, useApprovals } from './shared';

const SRC: Record<string, [string, 'ok' | 'neutral' | 'warn']> = { provider: ['Confirmada pelo provedor', 'ok'], 'local-estimate': ['Estimativa local', 'warn'], unknown: ['Desconhecida', 'neutral'] };

function QuotaCard({ provider, q, now }: { provider: ProviderId; q?: QuotaSnapshot; now: number }) {
  const [src, tone] = q ? SRC[q.source] ?? SRC.unknown : SRC.unknown;
  return (
    <li className={`card quota p-${provider}`}>
      <div className="task-h"><ProviderMark provider={provider} size={26} /><div className="row-main"><span className="row-title">{PROVIDER_LABEL[provider]}{q?.accountLabel ? `, conta ${q.accountLabel}` : ''}{q?.plan ? ` · ${q.plan}` : ''}</span></div><Chip tone={tone}>{src}</Chip></div>
      {q && q.windows.length > 0 && q.source !== 'unknown' ? q.windows.map((w) => (
        <div key={w.label}><Meter label={w.label} value={w.usedPercent} />{w.resetsAt && <p className="hint">Renova {w.resetsAt > now ? `em ${dur(Math.round((w.resetsAt - now) / 1000))}` : 'agora há pouco'}</p>}</div>
      )) : <p className="hint">{q?.note ?? 'O provedor não informa o uso restante. Nenhum número é estimado.'}</p>}
      <p className="hint">{q ? `Medido ${timeAgo(q.measuredAt, now)}` : 'Ainda não medido'}{q?.note && q.windows.length > 0 ? ` · ${q.note}` : ''}</p>
    </li>
  );
}

export function ActivityScreen() {
  const qc = useQueryClient();
  const now = useNow(1000);
  const approvals = useApprovals();
  const runs = useQuery({ queryKey: ['runs'], queryFn: api.runs, refetchInterval: 20_000 });
  const quotas = useQuery({ queryKey: ['quotas'], queryFn: () => api.quotas(), refetchInterval: 60_000 });
  const host = useQuery({ queryKey: ['host'], queryFn: api.host, refetchInterval: 15_000 });
  const rooms = useQuery({ queryKey: ['rooms'], queryFn: api.rooms, refetchInterval: 20_000 });
  const liveRooms = rooms.data?.filter((r) => r.state === 'running' || r.state === 'waiting_approval' || r.state === 'paused') ?? [];
  const sessions = useQuery({ queryKey: ['sessions', { scope: 'activity' }], queryFn: () => api.sessions({ limit: 60 }), refetchInterval: 20_000 });
  const refresh = useMutation({ mutationFn: () => api.quotas(true), onSuccess: (d) => qc.setQueryData(['quotas'], d) });
  const failed = sessions.data?.items.filter((s) => s.state === 'failed') ?? [];
  const running = sessions.data?.items.filter((s) => s.state === 'running' || s.state === 'queued') ?? [];
  const t = host.data?.telemetry;
  return (
    <div className="pane page">
      <header className="bar"><h1>Atividade</h1></header>
      <div className="scroll pad">
        <section aria-label="Aprovações pendentes"><h2 className="group-h">Aprovações pendentes<span>{approvals.data?.length ?? 0}</span></h2>
          {approvals.isError ? <ErrorNote error={approvals.error} /> : approvals.data?.length ? approvals.data.map((a) => <ApprovalCard key={a.approvalId} a={a} showSession />) : <p className="hint">Nada aguardando você.</p>}
        </section>
        <section aria-label="Em execução"><h2 className="group-h">Em execução<span>{running.length + liveRooms.length + (runs.data?.filter((r) => r.state === 'running').length ?? 0)}</span></h2>
          {running.length === 0 && liveRooms.length === 0 && !runs.data?.some((r) => r.state === 'running') && <p className="hint">Nenhuma IA trabalhando agora.</p>}
          <ul className="rows flat">
            {liveRooms.map((r) => <li key={r.id}><a className="row" href={`#/rooms/${encodeURIComponent(r.id)}`}><span className="pmark folder"><Icon name="team" size={18} /></span><div className="row-main"><span className="row-title">{r.title}</span><div className="pchips">{r.participants.filter((p) => p.enabled).map((p) => <PChip key={p.id} p={p} />)}</div><div className="row-sub">Sala · {r.usage.turns}/{r.settings.maxTotalTurns} turnos</div></div><Chip tone={ROOM_STATE[r.state][1]} dot={r.state === 'running'}>{ROOM_STATE[r.state][0]}</Chip></a></li>)}
            {running.map((s) => <li key={s.id}><a className={`row p-${s.provider}`} href={sessionHref(s.id)}><ProviderMark provider={s.provider} /><div className="row-main"><span className="row-title">{s.title}</span><div className="row-sub">{s.lastMessagePreview}</div></div><StateChip state={s.state} /></a></li>)}
            {runs.data?.filter((r) => r.state === 'running').map((r) => <li key={r.id}><a className="row" href={`#/team/${encodeURIComponent(r.id)}`}><span className="pmark folder"><Icon name="activity" size={18} /></span><div className="row-main"><span className="row-title">{r.title}</span><div className="row-sub">Execução em equipe · {r.tasks.filter((x) => x.state === 'completed').length}/{r.tasks.length} tarefas</div></div><StateChip state="running" /></a></li>)}
          </ul>
        </section>
        <section aria-label="Falhas"><h2 className="group-h">Falhas<span>{failed.length + (runs.data?.filter((r) => r.state === 'failed').length ?? 0)}</span></h2>
          {failed.length === 0 && !runs.data?.some((r) => r.state === 'failed') ? <p className="hint">Sem falhas recentes.</p> : (
            <ul className="rows flat">
              {failed.map((s) => <li key={s.id}><a className={`row p-${s.provider}`} href={sessionHref(s.id)}><ProviderMark provider={s.provider} /><div className="row-main"><span className="row-title">{s.title}</span><div className="row-sub">{timeAgo(s.updatedAt, now)}</div></div><StateChip state="failed" /></a></li>)}
              {runs.data?.filter((r) => r.state === 'failed').map((r) => <li key={r.id}><a className="row" href={`#/team/${encodeURIComponent(r.id)}`}><div className="row-main"><span className="row-title">{r.title}</span><div className="row-sub">Execução falhou</div></div><StateChip state="failed" /></a></li>)}
            </ul>
          )}
        </section>
        <section aria-label="Cotas"><h2 className="group-h">Cotas dos provedores<button className="link-btn" onClick={() => refresh.mutate()} disabled={refresh.isPending}>{refresh.isPending ? 'Atualizando…' : 'Atualizar'}</button></h2>
          {quotas.isPending ? <Spinner /> : quotas.isError ? <ErrorNote error={quotas.error} /> : <ul className="rows cards">{[...PROVIDERS.flatMap((p) => { const l = quotas.data.filter((x) => x.provider === p); return l.length ? l.map((q) => ({ p, q })) : [{ p, q: undefined as QuotaSnapshot | undefined }]; })].map(({ p, q }) => <QuotaCard key={p + (q?.profileId ?? '')} provider={p} q={q} now={now} />)}</ul>}
        </section>
        <section aria-label="Telemetria do PC"><h2 className="group-h">Telemetria do PC</h2>
          {host.isPending ? <Spinner /> : host.isError ? <ErrorNote error={host.error} /> : t ? (
            <div className="card">
              <Meter label="Processador" value={t.cpuPercent} /><Meter label="Memória" value={t.memUsedPercent} />
              <p className="hint">{host.data.hostname} · {t.platform} · ligado há {dur(t.uptimeSec)}{t.gameMode.enabled ? ' · modo jogo ligado' : ''}</p>
            </div>
          ) : <Empty title="Sem telemetria" />}
        </section>
      </div>
    </div>
  );
}
