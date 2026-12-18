import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type DeviceInfo } from '../api';
import { conn, hub, toast } from '../hub';
import { Chip, Empty, ErrorNote, Icon, ProviderMark, PROVIDER_LABEL, Sheet, Spinner, Switch, dur, timeAgo } from '../ui';
import type { ApprovalLevel, ProviderId } from '@nexus/contracts';
import { PROVIDERS } from '@nexus/contracts';
import type { PolicyPatch } from '../api';
import { ConfirmAll, LEVELS, useProviders, usePolicy } from './shared';
import { AccountsSection } from './Accounts';

declare const __APP_VERSION__: string | undefined;

export function SettingsScreen() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const devices = useQuery({ queryKey: ['devices'], queryFn: api.devices });
  const providers = useProviders();
  const game = useQuery({ queryKey: ['gamemode'], queryFn: api.gamemode });
  const host = useQuery({ queryKey: ['host'], queryFn: api.host });
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 30_000 });
  const c = conn.use((s) => s);
  const [killOpen, setKillOpen] = useState(false);
  const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeDevice(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['devices'] }); toast('Aparelho revogado.', 'ok'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const putGame = useMutation({
    mutationFn: api.putGamemode,
    onSuccess: (g) => qc.setQueryData(['gamemode'], g),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const kill = useMutation({
    mutationFn: api.kill,
    onSuccess: () => { toast('Kill switch acionado: turnos ativos cancelados e novos bloqueados.', 'warn', { ttl: 10000 }); setKillOpen(false); qc.invalidateQueries(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const policy = usePolicy();
  const pol = policy.data;
  const [cf, setConfirm] = useState<null | { scope: string; patch: PolicyPatch; kind: 'all' | 'hardstops' }>(null);
  const putPolicy = useMutation({
    mutationFn: api.putPolicy,
    onSuccess: (p) => { qc.setQueryData(['policy'], p); setConfirm(null); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const setLevel = (scope: 'default' | ProviderId, v: ApprovalLevel | '') => {
    if (!pol) return;
    const approval = scope === 'default' ? { default: v as ApprovalLevel } : { perProvider: { [scope]: v || null } };
    const name = scope === 'default' ? 'Padrão para todas as IAs' : PROVIDER_LABEL[scope];
    if (v === 'all') setConfirm({ scope: name, patch: { approval, confirmAll: true }, kind: 'all' });
    else putPolicy.mutate({ approval });
  };
  const g = game.data;
  const connLabel = c.state === 'open' ? ['Conectado ao PC', 'ok'] as const : c.state === 'connecting' ? ['Conectando…', 'warn'] as const : ['Desconectado do PC', 'bad'] as const;

  return (
    <div className="pane page">
      <header className="bar"><h1>Ajustes</h1></header>
      <div className="scroll pad">
        <section className="card"><h2>Conexão</h2>
          <div className="kv"><span>Estado</span><Chip tone={connLabel[1]} dot>{connLabel[0]}</Chip></div>
          {c.state !== 'open' && <p className="hint">Tentando reconectar sozinho{c.attempt ? ` (tentativa ${c.attempt})` : ''}. O que já foi carregado continua visível.</p>}
          <div className="kv"><span>Este aparelho</span><span>{me.data?.deviceName ?? '—'}</span></div>
          <div className="kv"><span>PC</span><span>{host.data ? `${host.data.hostname} · ligado há ${dur(host.data.uptimeSec)}` : '—'}</span></div>
          <button className="btn block" onClick={() => hub.reconnect()}>Reconectar agora</button>
          {perm !== 'unsupported' && perm !== 'granted' && <button className="btn block" onClick={async () => setPerm(await Notification.requestPermission())}>Permitir notificações de aprovação</button>}
          {perm === 'granted' && <p className="hint">Notificações locais ativas. Elas não mostram o conteúdo dos pedidos.</p>}
        </section>

        <section className="card"><h2>Modo jogo</h2>
          {game.isPending ? <Spinner /> : game.isError ? <ErrorNote error={game.error} /> : g && (
            <>
              <div className="kv"><span>Ligar agora</span><Switch label="Modo jogo" checked={g.enabled} onChange={(v) => putGame.mutate({ enabled: v })} /></div>
              <div className="kv"><span>Ligar sozinho ao detectar jogo{g.detectedGame ? ` (${g.detectedGame})` : ''}</span><Switch label="Modo jogo automático" checked={g.auto} onChange={(v) => putGame.mutate({ auto: v })} /></div>
              <div className="kv"><span>Turnos simultâneos no máximo</span>
                <div className="stepper"><button className="icon-btn" aria-label="Diminuir" onClick={() => putGame.mutate({ limits: { maxConcurrentTurns: Math.max(1, g.limits.maxConcurrentTurns - 1) } })}>−</button><b>{g.limits.maxConcurrentTurns}</b><button className="icon-btn" aria-label="Aumentar" onClick={() => putGame.mutate({ limits: { maxConcurrentTurns: Math.min(8, g.limits.maxConcurrentTurns + 1) } })}>+</button></div></div>
              <div className="kv"><span>Pausar builds</span><Switch label="Pausar builds" checked={g.limits.pauseBuilds} onChange={(v) => putGame.mutate({ limits: { pauseBuilds: v } })} /></div>
              <div className="kv"><span>Prioridade baixa para processos filhos</span><Switch label="Prioridade baixa" checked={g.limits.lowerChildPriority} onChange={(v) => putGame.mutate({ limits: { lowerChildPriority: v } })} /></div>
            </>
          )}
        </section>

        <section className="card"><h2>Aprovações automáticas</h2>
          {policy.isPending ? <Spinner /> : policy.isError ? <ErrorNote error={policy.error} retry={() => policy.refetch()} /> : pol && (
            <>
              <p className="hint">Define o que a IA pode fazer sem perguntar. Cada conversa ainda pode ter a sua própria escolha.</p>
              <div className="field"><span>Padrão para todas as IAs</span>
                <div className="levels">{LEVELS.map((l) => <button key={l.value} className={'level' + (pol.approval.default === l.value ? ' on' : '')} aria-pressed={pol.approval.default === l.value} disabled={putPolicy.isPending} onClick={() => setLevel('default', l.value)}><b>{l.label}</b><span>{l.desc}</span></button>)}</div>
              </div>
              <div className="field"><span>Por provedor</span>
                {PROVIDERS.map((p) => (
                  <label key={p} className={'prov-level p-' + p}><ProviderMark provider={p} size={26} /><span>{PROVIDER_LABEL[p]}</span>
                    <select aria-label={'Aprovação do ' + PROVIDER_LABEL[p]} value={pol.approval.perProvider[p] ?? ''} onChange={(e) => setLevel(p, e.target.value as ApprovalLevel | '')}>
                      <option value="">Usar o padrão</option>{LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                    </select></label>
                ))}
              </div>
              <div className="kv"><span>Proteções contra ações catastróficas</span><Switch label="Proteções contra ações catastróficas" checked={pol.approval.hardStops} onChange={(v) => (v ? putPolicy.mutate({ approval: { hardStops: true } }) : setConfirm({ scope: 'Proteções', patch: { approval: { hardStops: false }, confirmHardStops: true }, kind: 'hardstops' }))} /></div>
              <p className="hint">Com as proteções ligadas, ações como formatar disco, apagar pastas raiz ou push forçado sempre pedem a sua decisão, mesmo em Liberar tudo.</p>
              {pol.hardStopPatterns && pol.hardStopPatterns.length > 0 && <details className="limits"><summary>Ver padrões protegidos ({pol.hardStopPatterns.length})</summary><ul className="patterns">{pol.hardStopPatterns.map((x) => <li key={x}><code>{x}</code></li>)}</ul></details>}
            </>
          )}
        </section>

        <section className="card"><h2>Memória (memoria-ia)</h2>
          {pol && (
            <>
              <div className="kv"><span>Conectar a memória às conversas</span><Switch label="Memória" checked={pol.memory.enabled} onChange={(v) => putPolicy.mutate({ memory: { enabled: v } })} /></div>
              <div className="kv"><span>Estado</span>{pol.memory.available === undefined ? <Chip>Não informado</Chip> : <Chip tone={pol.memory.available ? 'ok' : 'warn'}>{pol.memory.available ? 'Disponível' : 'Indisponível'}</Chip>}</div>
              {pol.memory.available === false && pol.memory.reason && <p className="hint">{pol.memory.reason}</p>}
              <p className="hint">As IAs buscam contexto antes de trabalhos relevantes e registram decisões duráveis. Segredos nunca são gravados.</p>
            </>
          )}
        </section>

        <section className="card"><h2>Salas</h2>
          <p className="hint">Uma sala reúne Codex, Claude Code e Antigravity na mesma conversa. Elas debatem entre si e com você, sem limite artificial: valem os limites reais dos seus planos, e a sala pausa perto do fim da cota. Crie e acompanhe salas em Chats, na aba Salas. O nível de aprovação de cada sala pode ser próprio.</p>
        </section>

        <section className="card"><h2>IA com IA</h2>
          {pol && (
            <>
              <div className="kv"><span>Permitir que as IAs consultem umas às outras</span><Switch label="IA com IA" checked={pol.agents.enabled} onChange={(v) => putPolicy.mutate({ agents: { enabled: v } })} /></div>
              <div className="kv"><span>Consultas por turno</span><span className="limit-r"><span className="hint">{pol.agents.maxDelegationsPerTurn == null ? 'Ilimitado' : 'Limitado'}</span><Switch label="Limitar consultas por turno" checked={pol.agents.maxDelegationsPerTurn != null} onChange={(v) => putPolicy.mutate({ agents: { maxDelegationsPerTurn: v ? 5 : null } })} /></span></div>
              {pol.agents.maxDelegationsPerTurn != null && <div className="kv"><span>Máximo por turno</span><div className="stepper"><button className="icon-btn" aria-label="Diminuir consultas por turno" onClick={() => putPolicy.mutate({ agents: { maxDelegationsPerTurn: Math.max(1, (pol.agents.maxDelegationsPerTurn ?? 2) - 1) } })}>−</button><b>{pol.agents.maxDelegationsPerTurn}</b><button className="icon-btn" aria-label="Aumentar consultas por turno" onClick={() => putPolicy.mutate({ agents: { maxDelegationsPerTurn: Math.min(50, (pol.agents.maxDelegationsPerTurn ?? 2) + 1) } })}>+</button></div></div>}
              <div className="kv"><span>Profundidade (consultas em cadeia)</span><div className="stepper"><button className="icon-btn" aria-label="Diminuir profundidade" onClick={() => putPolicy.mutate({ agents: { maxDepth: Math.max(1, pol.agents.maxDepth - 1) } })}>−</button><b>{pol.agents.maxDepth}</b><button className="icon-btn" aria-label="Aumentar profundidade" onClick={() => putPolicy.mutate({ agents: { maxDepth: Math.min(4, pol.agents.maxDepth + 1) } })}>+</button></div></div>
              <p className="hint">Sem limite por padrão: quem manda são os limites reais dos planos. A consulta aparece em Chats como conversa própria. A IA consultada só lê, a menos que a conversa de origem esteja em Liberar tudo.</p>
            </>
          )}
        </section>

        <AccountsSection />

        <section className="card"><h2>Provedores</h2>
          {providers.isPending ? <Spinner /> : providers.isError ? <ErrorNote error={providers.error} /> : (
            <ul className="rows flat">{providers.data.map((p) => (
              <li key={p.provider} className={`prov p-${p.provider}`}><ProviderMark provider={p.provider} /><div className="row-main"><span className="row-title">{PROVIDER_LABEL[p.provider]}</span><div className="row-sub">{p.installed ? `Versão ${p.version ?? 'desconhecida'}` : 'Não instalado'}{p.note ? ` · ${p.note}` : ''}</div>
                {p.installed && p.loggedIn !== true && <div className="row-sub">{p.loggedIn === false ? 'Faça login no PC para usar.' : 'Login não verificável.'}</div>}</div>
                <Chip tone={!p.installed ? 'bad' : p.loggedIn === true ? 'ok' : p.loggedIn === false ? 'warn' : 'neutral'}>{!p.installed ? 'Ausente' : p.loggedIn === true ? 'Conectado' : p.loggedIn === false ? 'Sem login' : 'Login desconhecido'}</Chip></li>
            ))}</ul>
          )}
        </section>

        <section className="card"><h2>Aparelhos pareados</h2>
          {devices.isPending ? <Spinner /> : devices.isError ? <ErrorNote error={devices.error} /> : devices.data.length === 0 ? <Empty title="Nenhum aparelho" /> : (
            <ul className="rows flat">{devices.data.filter((d: DeviceInfo) => !d.revoked).map((d: DeviceInfo) => {
              const mine = d.current || d.id === me.data?.deviceId;
              return <li key={d.id} className="dev"><div className="row-main"><span className="row-title">{d.name}{mine && <Chip tone="info">Este aparelho</Chip>}</span><div className="row-sub">{d.lastSeenAt ? `Visto ${timeAgo(d.lastSeenAt)}` : d.createdAt ? `Pareado ${timeAgo(d.createdAt)}` : ''}</div></div>
                <button className="btn sm danger" disabled={revoke.isPending} onClick={() => { if (confirm(mine ? 'Revogar ESTE aparelho? Você precisará parear de novo.' : `Revogar ${d.name}?`)) revoke.mutate(d.id, { onSuccess: () => mine && location.reload() }); }}>Revogar</button></li>;
            })}</ul>
          )}
        </section>

        <section className="card danger-zone"><h2>Kill switch</h2>
          <p className="hint">Bloqueia novos turnos e cancela tudo que está rodando em todas as IAs, imediatamente.</p>
          <button className="btn danger block" onClick={() => setKillOpen(true)}><Icon name="stop" size={18} />Parar tudo agora</button>
        </section>

        <section className="card"><h2>Sobre</h2>
          <div className="kv"><span>Host</span><span>{health.data ? `v${health.data.version}` : '—'}</span></div>
          <div className="kv"><span>App</span><span>Nexus PWA {typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.1'}</span></div>
          <div className="kv"><span>Segurança</span><span>Dispositivo pareado, cookie HttpOnly</span></div>
        </section>
      </div>
      {cf?.kind === 'all' && <ConfirmAll scope={cf.scope} hardStops={pol?.approval.hardStops ?? true} busy={putPolicy.isPending} onCancel={() => setConfirm(null)} onConfirm={() => putPolicy.mutate(cf.patch)} />}
      {cf?.kind === 'hardstops' && (
        <Sheet title="Desligar proteções?" onClose={() => setConfirm(null)} footer={<div className="approval-actions"><button className="btn" onClick={() => setConfirm(null)}>Voltar</button><button className="btn danger" disabled={putPolicy.isPending} onClick={() => putPolicy.mutate(cf.patch)}>Sim, desligar</button></div>}>
          <p>Sem as proteções, até ações catastróficas (formatar disco, apagar pastas raiz, push forçado) passam automaticamente nas conversas em Liberar tudo.</p>
        </Sheet>
      )}
      {killOpen && (
        <Sheet title="Parar tudo?" onClose={() => setKillOpen(false)} footer={<div className="approval-actions"><button className="btn" onClick={() => setKillOpen(false)}>Voltar</button><button className="btn danger" disabled={kill.isPending} onClick={() => kill.mutate()}>{kill.isPending ? 'Parando…' : 'Sim, parar tudo'}</button></div>}>
          <p>Todos os turnos ativos serão cancelados e novos turnos ficam bloqueados. Trabalho em andamento pode ficar incompleto.</p>
        </Sheet>
      )}
    </div>
  );
}
