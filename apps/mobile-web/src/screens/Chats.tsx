import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProviderId, SessionSummary } from '@nexus/contracts';
import { PROVIDERS } from '@nexus/contracts';
import { api, type NewSessionInput } from '../api';
import { conn, toast } from '../hub';
import { Chip, Empty, ErrorNote, Icon, nav, ProviderMark, PROVIDER_LABEL, Seg, Sheet, Spinner, StateChip, baseName, sessionHref, timeAgo, useNow } from '../ui';
import { createStore } from '../store';
import { RoomsList } from './Rooms';
import { OptionSelect, useApprovals, useProjects, useProviders } from './shared';
import { AccountSelect, useAccounts } from './Accounts';

function useDebounced<T>(v: T, ms = 250) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export const chatsMode = createStore<'chats' | 'rooms'>('chats');
export function ChatsHome({ activeId, activeRoom }: { activeId?: string; activeRoom?: string }) {
  const mode = chatsMode.use((s) => s);
  useEffect(() => { if (activeRoom) chatsMode.set('rooms'); else if (activeId) chatsMode.set('chats'); }, [activeId, activeRoom]);
  return (
    <div className="pane list-pane">
      <div className="modebar"><Seg<'chats' | 'rooms'> label="Tipo de conversa" value={mode} onChange={(v) => chatsMode.set(v)} options={[{ value: 'chats', label: 'Conversas' }, { value: 'rooms', label: 'Salas' }]} /></div>
      {mode === 'rooms' ? <RoomsList activeId={activeRoom} /> : <ChatsList activeId={activeId} />}
    </div>
  );
}

export function ChatsList({ activeId }: { activeId?: string }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [provider, setProvider] = useState<ProviderId | ''>('');
  const [projectId, setProjectId] = useState('');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [hideDeleg, setHideDeleg] = useState(false);
  const [profileId, setProfileId] = useState('');
  const [group, setGroup] = useState<'none' | 'date' | 'project'>(() => (localStorage.getItem('nexus.chats.group') as 'none' | 'date' | 'project') || 'date');
  const [actions, setActions] = useState<SessionSummary | null>(null);
  const accounts = useAccounts();
  const multi = (accounts.data ?? []).filter((a) => a.provider === 'codex' || a.provider === provider).length > 1 || (accounts.data ?? []).some((a, _, all) => all.filter((x) => x.provider === a.provider).length > 1);
  const [creating, setCreating] = useState(false);
  const [syncInfo, setSyncInfo] = useState<{ at: number; added: number; updated: number } | null>(null);
  const dq = useDebounced(q);
  const projects = useProjects();
  const approvals = useApprovals();
  const now = useNow(30_000);
  const connState = conn.use((c) => c.state);

  const list = useInfiniteQuery({
    queryKey: ['sessions', { provider, projectId, q: dq, pinnedOnly, profileId }],
    queryFn: ({ pageParam }) => api.sessions({ provider: provider || undefined, projectId: projectId || undefined, q: dq || undefined, pinned: pinnedOnly || undefined, profileId: profileId || undefined, limit: 40, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (l) => l.nextCursor,
  });
  const sync = useMutation({
    mutationFn: api.syncSessions,
    onSuccess: (r) => { setSyncInfo({ at: Date.now(), ...r }); qc.invalidateQueries({ queryKey: ['sessions'] }); },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const all = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const items = useMemo(() => (hideDeleg ? all.filter((s) => !s.delegatedFrom) : all), [all, hideDeleg]);
  const ids = new Set(items.map((s) => s.id));
  const childrenOf = (id: string) => items.filter((s) => s.delegatedFrom === id);
  const isNested = (s: SessionSummary) => !!s.delegatedFrom && ids.has(s.delegatedFrom);
  const waiting = new Set((approvals.data ?? []).map((a) => a.sessionId));
  const hot = items.filter((s) => !isNested(s)).filter((s) => s.state === 'running' || s.state === 'waiting_approval' || waiting.has(s.id));
  const hotIds = new Set(hot.map((s) => s.id));
  const pinned = items.filter((s) => s.pinned && !hotIds.has(s.id) && !isNested(s));
  const rest = items.filter((s) => !hotIds.has(s.id) && !s.pinned && !isNested(s));
  const groups = useMemo(() => {
    if (group === 'none') return [{ title: hot.length || pinned.length ? 'Recentes' : 'Todas as conversas', arr: rest }];
    const m = new Map<string, SessionSummary[]>();
    const nowD = new Date(); const sod = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate()).getTime();
    for (const s of rest) {
      const k = group === 'project' ? (s.projectId ? projects.data?.find((p) => p.id === s.projectId)?.name : undefined) ?? baseName(s.cwd)
        : s.updatedAt >= sod ? 'Hoje' : s.updatedAt >= sod - 86400000 ? 'Ontem' : s.updatedAt >= sod - 6 * 86400000 ? 'Esta semana' : s.updatedAt >= sod - 29 * 86400000 ? 'Este mês' : 'Antes';
      (m.get(k) ?? m.set(k, []).get(k)!).push(s);
    }
    return [...m].map(([title, arr]) => ({ title, arr }));
  }, [rest, group, projects.data, hot.length, pinned.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const projName = (id: string | null, cwd: string) => (id ? projects.data?.find((p) => p.id === id)?.name : undefined) ?? baseName(cwd);

  const syncLabel = sync.isPending ? 'Sincronizando com os provedores…'
    : connState !== 'open' ? 'Sem conexão com o PC. Mostrando o que já foi carregado.'
    : syncInfo ? `Sincronizado ${timeAgo(syncInfo.at, now)}: ${syncInfo.added} novas, ${syncInfo.updated} atualizadas`
    : list.dataUpdatedAt ? `Lista atualizada ${timeAgo(list.dataUpdatedAt, now)}` : 'Aguardando primeira leitura';

  // pressionar e segurar (ou botão direito) abre as ações da conversa
  const lp = useRef<{ t: ReturnType<typeof setTimeout> | null; fired: boolean }>({ t: null, fired: false });
  const press = (s: SessionSummary) => ({
    onTouchStart: () => { lp.current.fired = false; lp.current.t = setTimeout(() => { lp.current.fired = true; navigator.vibrate?.(10); setActions(s); }, 500); },
    onTouchEnd: () => { if (lp.current.t) clearTimeout(lp.current.t); },
    onTouchMove: () => { if (lp.current.t) clearTimeout(lp.current.t); },
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); setActions(s); },
    onClick: (e: React.MouseEvent) => { if (lp.current.fired) { e.preventDefault(); lp.current.fired = false; } },
  });
  const patchS = useMutation({ mutationFn: (v: { id: string; b: { pinned?: boolean; archived?: boolean } }) => api.patchSession(v.id, v.b), onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }) });
  const row = (s: SessionSummary, nested = false): React.ReactNode => (
    <li key={s.id}>
      <a href={sessionHref(s.id)} {...press(s)} className={`row p-${s.provider}` + (s.id === activeId ? ' active' : '') + (nested ? ' delegated' : '')} aria-current={s.id === activeId ? 'page' : undefined}>
        <ProviderMark provider={s.provider} />
        <div className="row-main">
          <div className="row-top"><span className="row-title">{s.pinned && <Icon name="pin" size={14} className="pin" />}{s.title || 'Sem título'}</span><time>{timeAgo(s.updatedAt, now)}</time></div>
          <div className="row-sub">{s.lastMessagePreview || 'Sem mensagens ainda'}</div>
          <div className="row-meta">
            <span className="meta-proj"><Icon name="folder" size={13} />{projName(s.projectId, s.cwd)}</span>
            {s.accountLabel && (multi || s.profileId) && <span className="meta-proj acc-chip"><Icon name="user" size={13} />{s.accountLabel}</span>}
            {s.gitBranch && <span className="meta-proj"><Icon name="branch" size={13} />{s.gitBranch}</span>}
            {s.origin === 'imported' && <Chip>Importada</Chip>}
            {s.delegatedFrom && <span className="tag-deleg">consulta de {PROVIDER_LABEL[s.delegatedFrom.split(':')[0] as ProviderId] ?? 'outra IA'}</span>}
            {s.approval === 'all' && <Chip tone="warn">Liberar tudo</Chip>}
            {(s.state !== 'idle' || waiting.has(s.id)) && <StateChip state={waiting.has(s.id) ? 'waiting_approval' : s.state} />}
          </div>
        </div>
      </a>
      {!nested && childrenOf(s.id).length > 0 && <ul className="rows">{childrenOf(s.id).map((c) => row(c, true))}</ul>}
    </li>
  );
  const section = (title: string, arr: SessionSummary[], cls = '') => arr.length > 0 && (
    <section className={'group ' + cls} aria-label={title}><h2 className="group-h">{title}<span>{arr.length}</span></h2><ul className="rows">{arr.map((x) => row(x))}</ul></section>
  );

  return (
    <div className="pane inner">
      <header className="bar">
        <h1>Conversas</h1>
        <div className="bar-actions">
          <button className="icon-btn" onClick={() => sync.mutate()} disabled={sync.isPending} aria-label="Sincronizar conversas"><Icon name="sync" className={sync.isPending ? 'spin-i' : ''} /></button>
          <button className="btn primary sm" onClick={() => setCreating(true)}><Icon name="plus" size={18} />Nova</button>
        </div>
      </header>
      <p className={'syncline' + (connState !== 'open' ? ' off' : '')} role="status">{syncLabel}</p>
      <div className="filters">
        <label className="search"><Icon name="search" size={18} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar em todas as conversas" aria-label="Buscar conversas" /></label>
        <div className="chips-scroll" role="group" aria-label="Filtros">
          <button className={'fchip' + (!provider ? ' on' : '')} onClick={() => setProvider('')}>Todas</button>
          {PROVIDERS.map((p) => <button key={p} className={`fchip p-${p}` + (provider === p ? ' on' : '')} onClick={() => setProvider(provider === p ? '' : p)}>{PROVIDER_LABEL[p]}</button>)}
          <button className={'fchip' + (pinnedOnly ? ' on' : '')} onClick={() => setPinnedOnly(!pinnedOnly)}>Fixadas</button>
          <button className={'fchip' + (hideDeleg ? ' on' : '')} aria-pressed={hideDeleg} onClick={() => setHideDeleg(!hideDeleg)}>Ocultar consultas entre IAs</button>
          {(accounts.data ?? []).some((a, _, all) => all.filter((x) => x.provider === a.provider).length > 1) && <select className="fchip sel" value={profileId} onChange={(e) => setProfileId(e.target.value)} aria-label="Filtrar por conta">
            <option value="">Todas as contas</option>
            {(accounts.data ?? []).filter((a) => !provider || a.provider === provider).map((a) => <option key={a.id} value={a.id}>{PROVIDER_LABEL[a.provider]}: {a.label}</option>)}
          </select>}
          <select className="fchip sel" value={group} onChange={(e) => { const v = e.target.value as 'none' | 'date' | 'project'; setGroup(v); localStorage.setItem('nexus.chats.group', v); }} aria-label="Agrupar conversas">
            <option value="date">Agrupar por data</option><option value="project">Agrupar por projeto</option><option value="none">Sem agrupar</option>
          </select>
          <select className="fchip sel" value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Filtrar por projeto">
            <option value="">Todos os projetos</option>
            {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      </div>
      <div className="scroll">
        {list.isPending ? <Spinner /> : list.isError ? <ErrorNote error={list.error} retry={() => list.refetch()} /> : items.length === 0 ? (
          <Empty title={dq || provider || projectId || pinnedOnly ? 'Nenhuma conversa com esses filtros' : 'Nenhuma conversa ainda'} action={<button className="btn primary" onClick={() => (dq || provider || projectId || pinnedOnly ? (setQ(''), setProvider(''), setProjectId(''), setPinnedOnly(false)) : setCreating(true))}>{dq || provider || projectId || pinnedOnly ? 'Limpar filtros' : 'Iniciar uma conversa'}</button>}>
            {!dq && !provider && !projectId ? 'Use Sincronizar para importar as conversas que já existem no PC.' : undefined}
          </Empty>
        ) : (
          <>
            {section('Em andamento', hot, 'hot')}
            {section('Fixadas', pinned)}
            {groups.map((g) => <span key={g.title} className="grp">{section(g.title, g.arr)}</span>)}
            {list.hasNextPage && <button className="btn block more" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? 'Carregando…' : 'Carregar mais'}</button>}
          </>
        )}
      </div>
      {creating && <NewChat onClose={() => setCreating(false)} defaultProject={projectId} />}
      {actions && (
        <Sheet title={actions.title || 'Conversa'} onClose={() => setActions(null)}>
          <div className="form">
            <button className="btn block" onClick={() => { nav('/chats/' + encodeURIComponent(actions.id)); setActions(null); }}>Abrir</button>
            <button className="btn block" onClick={() => { patchS.mutate({ id: actions.id, b: { pinned: !actions.pinned } }); setActions(null); }}><Icon name="pin" size={18} />{actions.pinned ? 'Desafixar' : 'Fixar no topo'}</button>
            <button className="btn block" onClick={() => { patchS.mutate({ id: actions.id, b: { archived: true } }); setActions(null); toast('Conversa arquivada no Nexus.', 'ok', { ttl: 2500 }); }}>Arquivar no Nexus</button>
            <p className="hint">Arquivar esconde só no Nexus. Nada é apagado no provedor.</p>
          </div>
        </Sheet>
      )}
    </div>
  );
}

export function NewChat({ onClose, defaultProject }: { onClose: () => void; defaultProject?: string }) {
  const qc = useQueryClient();
  const providers = useProviders();
  const projects = useProjects();
  const [provider, setProvider] = useState<ProviderId>('codex');
  const [projectId, setProjectId] = useState(defaultProject ?? '');
  const [title, setTitle] = useState('');
  const [profileId, setProfileId] = useState<string | null>(null);
  const [sel, setSel] = useState<Record<string, string>>({});
  const opts = useQuery({ queryKey: ['options', provider], queryFn: () => api.options(provider), staleTime: 60_000 });
  useEffect(() => { setSel({}); setProfileId(null); }, [provider]);
  useEffect(() => { if (!projectId && projects.data?.[0]) setProjectId(projects.data[0].id); }, [projects.data, projectId]);
  const status = providers.data?.find((p) => p.provider === provider);
  const create = useMutation({
    mutationFn: (i: NewSessionInput) => api.createSession(i),
    onSuccess: (s) => { qc.invalidateQueries({ queryKey: ['sessions'] }); onClose(); nav(`/chats/${encodeURIComponent(s.id)}`); },
  });
  const submit = () => {
    const get = (cat: string) => { const o = opts.data?.find((x) => x.category === cat); return o ? sel[o.id] ?? undefined : undefined; };
    create.mutate({ provider, projectId, profileId, title: title || undefined, model: get('model'), effort: get('effort'), mode: get('mode') });
  };
  const blocked = status && (!status.installed || status.loggedIn === false);
  return (
    <Sheet title="Nova conversa" onClose={onClose} footer={<button className="btn primary block" disabled={!projectId || create.isPending || !!blocked} onClick={submit}>{create.isPending ? 'Criando…' : 'Começar conversa'}</button>}>
      <div className="form">
        <div className="field"><span>Inteligência</span>
          <Seg<ProviderId> label="Provedor" value={provider} onChange={setProvider} options={PROVIDERS.map((p) => ({ value: p, label: PROVIDER_LABEL[p] }))} />
          {blocked && <p className="form-err" role="alert">{!status?.installed ? `${PROVIDER_LABEL[provider]} não está instalado no PC.` : `${PROVIDER_LABEL[provider]} precisa de login no PC.`}{status?.note ? ' ' + status.note : ''}</p>}
        </div>
        <label className="field"><span>Projeto</span>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.data?.length === 0 && <option value="">Nenhum projeto: adicione um na aba Projetos</option>}
            {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {opts.isPending ? <Spinner label="Carregando opções" /> : opts.data?.filter((o) => ['model', 'effort', 'mode'].includes(o.category)).map((o) => (
          <OptionSelect key={o.id} opt={o} value={sel[o.id]} onChange={(v) => setSel((s) => ({ ...s, [o.id]: v }))} />
        ))}
        <AccountSelect provider={provider} value={profileId} onChange={setProfileId} />
        <label className="field"><span>Título (opcional)</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Ex.: Corrigir login" /></label>
        {create.isError && <p className="form-err" role="alert">{(create.error as Error).message}</p>}
      </div>
    </Sheet>
  );
}
