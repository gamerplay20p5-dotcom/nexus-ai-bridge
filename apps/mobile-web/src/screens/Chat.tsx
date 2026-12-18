import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountProfile, CommandInfo, ConfigOption, ProviderId } from '@nexus/contracts';
import { api } from '../api';
import { clearLiveSynced, getLive, guestShared, hub, live, patchLive, sendMessage, toast } from '../hub';
import { uuid } from '../store';
import { Empty, ErrorNote, Icon, nav, ProviderMark, PROVIDER_LABEL, Sheet, StateChip, baseName } from '../ui';
import { ApprovalCard, SessionLevelSheet, levelLabel, useApprovals, usePolicy, useProjects, useProviders } from './shared';
import { RateLimitCard, useAccounts } from './Accounts';
import { AiMessage, MsgMenu, UserMessage, WorkCard, buildTimeline, type TLItem } from '../chat/blocks';
import { Composer, composerBus } from '../chat/Composer';
import { AssistSheet } from '../chat/AssistSheet';
import { contactById } from '@nexus/contracts';
import { ContactAvatar, FAMILY } from '../contacts';

const WINDOW = 120; // itens renderizados no fim; o resto vem sob demanda

export function Chat({ id, onBack }: { id: string; onBack?: () => void }) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['session', id], queryFn: () => api.session(id) });
  const hist = useInfiniteQuery({
    queryKey: ['messages', id],
    queryFn: ({ pageParam }) => api.messages(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (l) => l.nextCursor,
  });
  const l = live.use((s) => s[id]);
  const approvals = useApprovals();
  const projects = useProjects();
  const providers = useProviders();
  const accounts = useAccounts();
  const policy = usePolicy();
  const [menu, setMenu] = useState(false);
  const [lvl, setLvl] = useState(false);
  const [assist, setAssist] = useState<{ provider?: ProviderId; prompt?: string } | null>(null);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const [hit, setHit] = useState(0);
  const [win, setWin] = useState(WINDOW);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { hub.subscribe(id); return () => hub.unsubscribe(id); }, [id]);
  useEffect(() => { if (detail.data && getLive(id).turn === null) patchLive(id, (x) => ({ ...x, turn: detail.data.state })); }, [detail.data, id]);

  const turn = l?.turn ?? detail.data?.state ?? 'idle';
  const running = turn === 'running' || turn === 'waiting_approval' || turn === 'queued';

  const prevTurn = useRef(turn);
  useEffect(() => {
    if (prevTurn.current !== turn && !running) { void hist.refetch(); void detail.refetch(); }
    prevTurn.current = turn;
  }, [turn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!running && hist.dataUpdatedAt) clearLiveSynced(id); }, [hist.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // resposta de IA convidada concluída: o host a grava no histórico; recarrega e solta o item ao vivo
  const guestDone = (l?.items ?? []).filter((x) => x.k === 'guest' && x.done && !x.error).length;
  useEffect(() => { if (guestDone > 0) void hist.refetch(); }, [guestDone]); // eslint-disable-line react-hooks/exhaustive-deps

  const shared = guestShared.use((s) => s);
  const all: TLItem[] = useMemo(() => {
    const older = [...(hist.data?.pages ?? [])].reverse().flatMap((p) => p.messages);
    return buildTimeline(older, l?.items ?? [], shared);
  }, [hist.data, l?.items, shared]);
  const hidden = Math.max(0, all.length - win);
  const items = hidden ? all.slice(hidden) : all;

  const s = detail.data;
  const owner: ProviderId = s?.provider ?? 'codex';
  const contact = contactById(s?.contactId);
  const myApprovals = (approvals.data ?? []).filter((a) => a.sessionId === id);
  const options: ConfigOption[] = l?.options ?? s?.options ?? [];
  const commands: CommandInfo[] = l?.commands ?? s?.commands ?? [];
  const projName = s ? (s.projectId ? projects.data?.find((p) => p.id === s.projectId)?.name : undefined) ?? baseName(s.cwd) : '';
  const modelOpt = options.find((o) => o.category === 'model');
  const modelName = modelOpt?.options.find((o) => o.value === modelOpt.currentValue)?.name ?? modelOpt?.currentValue;
  const steerOk = providers.data?.find((p) => p.provider === owner)?.capabilities.steer;
  const accList = (accounts.data ?? []).filter((a) => a.provider === owner);
  const defAcc = accList.find((a) => a.isDefault);
  const accLabel = s?.accountLabel ?? (s?.profileId ? accList.find((a) => a.id === s.profileId)?.label : undefined);
  const showAcc = !!accLabel && (accList.length > 1 || (!!s?.profileId && s.profileId !== defAcc?.id));
  const guests = useMemo(() => { const m = new Map<string, string>(); for (const it of all) if (it.kind === 'assistant' && it.guest) m.set(it.guest.provider + ':' + it.guest.name, it.guest.name); return [...m.values()]; }, [all]);

  const cancel = useMutation({ mutationFn: () => api.cancel(id), onError: (e) => toast((e as Error).message, 'error') });
  const setOpt = useMutation({
    mutationFn: (b: { model?: string; effort?: string; mode?: string }) => api.putOptions(id, b),
    onSuccess: (o) => { patchLive(id, (x) => ({ ...x, options: o })); toast('Vale a partir da próxima mensagem.', 'ok', { ttl: 2500 }); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const patch = useMutation({ mutationFn: (b: { pinned?: boolean; archived?: boolean; title?: string }) => api.patchSession(id, b), onSuccess: () => { qc.invalidateQueries({ queryKey: ['session', id] }); qc.invalidateQueries({ queryKey: ['sessions'] }); } });

  // ----- rolagem estável -----
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const [unread, setUnread] = useState(0);
  const lastCount = useRef(all.length);
  const onScroll = () => { const el = scroller.current!; const near = el.scrollHeight - el.scrollTop - el.clientHeight < 140; stick.current = near; setAway(!near); if (near) setUnread(0); };
  useLayoutEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [items, myApprovals.length, turn, l?.error]);
  useEffect(() => {
    if (all.length > lastCount.current && !stick.current) setUnread((n) => n + (all.length - lastCount.current));
    lastCount.current = all.length;
  }, [all.length]);
  useEffect(() => { stick.current = true; setUnread(0); setWin(WINDOW); setSearching(false); setQ(''); }, [id]);
  const toEnd = () => { const el = scroller.current!; el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); setUnread(0); };
  // ----- puxar para atualizar -----
  const ptr = useRef<{ y: number; on: boolean } | null>(null);
  const [pull, setPull] = useState(0);
  const onTS = (e: React.TouchEvent) => { const el = scroller.current!; ptr.current = el.scrollTop <= 0 ? { y: e.touches[0].clientY, on: true } : null; };
  const onTM = (e: React.TouchEvent) => { if (!ptr.current?.on) return; const d = e.touches[0].clientY - ptr.current.y; setPull(d > 0 ? Math.min(d * 0.5, 70) : 0); };
  const onTE = async () => {
    const d = pull; ptr.current = null; setPull(0);
    if (d >= 56) { setRefreshing(true); try { await Promise.all([hist.refetch(), detail.refetch()]); } finally { setRefreshing(false); } }
  };

  // ----- busca na conversa -----
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [] as string[];
    return all.filter((it) => (it.kind === 'user' || it.kind === 'assistant' || it.kind === 'system') && it.text.toLowerCase().includes(t)).map((it) => it.key);
  }, [q, all]);
  useEffect(() => { setHit(matches.length ? matches.length - 1 : 0); }, [matches.length, q]);
  const goHit = useCallback((n: number) => {
    if (!matches.length) return;
    const i = (n + matches.length) % matches.length; setHit(i);
    const key = matches[i];
    const pos = all.findIndex((x) => x.key === key);
    if (all.length - pos > win) setWin(all.length - pos + 20);
    stick.current = false;
    setTimeout(() => document.getElementById('m-' + key)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 40);
  }, [matches, all, win]);
  useEffect(() => { if (matches.length && q.trim()) goHit(matches.length - 1); }, [matches.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const hl = searching && q.trim() ? q.trim() : undefined;

  const copy = (t: string) => { void navigator.clipboard?.writeText(t).then(() => toast('Texto copiado.', 'ok', { ttl: 1500 }), () => toast('Não foi possível copiar.', 'warn')); };
  const quote = (t: string) => composerBus.set((c) => ({ id, text: t.split('\n').map((x) => '> ' + x).join('\n'), n: c.n + 1 }));
  const menuFor = (text: string, label: string) => <MsgMenu label={label} onCopy={() => copy(text)} onQuote={() => quote(text)} onAsk={() => setAssist({ prompt: 'Sobre esta mensagem:\n' + text.split('\n').map((x) => '> ' + x).join('\n') + '\n\n' })} />;

  // ----- limite de uso: continuar manualmente em outra conta -----
  const rateLimited = l?.errorCode === 'rate_limit' || (!!l?.error && /rate.?limit|limite de uso|cota|quota/i.test(l.error));
  const [continuing, setContinuing] = useState(false);
  const continueWith = async (a: AccountProfile) => {
    if (!s || continuing) return;
    if (!confirm(`Criar uma conversa nova na conta "${a.label}" com um resumo curto desta? A conta atual não é trocada e nada é enviado sem este toque.`)) return;
    setContinuing(true);
    try {
      const recent = all.filter((x) => x.kind === 'user' || x.kind === 'assistant').slice(-6).map((x) => `${x.kind === 'user' ? 'Usuário' : 'IA'}: ${(x as { text: string }).text.slice(0, 400)}`).join('\n');
      const created = await api.createSession({ provider: s.provider, projectId: s.projectId ?? undefined, cwd: s.cwd, title: 'Continuação: ' + (s.title || 'conversa'), profileId: a.isDefault ? null : a.id } as Parameters<typeof api.createSession>[0]);
      void sendMessage(created.id, { clientMessageId: uuid(), text: `Continuação de uma conversa que parou no limite de uso da outra conta. Resumo do que aconteceu por último:\n\n${recent}\n\nRetome de onde parou e confirme em uma linha o que entendeu.` }).catch(() => {});
      nav('/chats/' + encodeURIComponent(created.id));
    } catch (e) { toast((e as Error).message, 'error'); } finally { setContinuing(false); }
  };

  if (detail.isError) return <div className="pane chat-pane"><ChatBar onBack={onBack} title="Conversa" /><ErrorNote error={detail.error} retry={() => detail.refetch()} /></div>;

  return (
    <div className="pane chat-pane">
      <ChatBar onBack={onBack} title={contact?.name ?? (s?.title || 'Conversa')} provider={s?.provider} mark={contact ? <ContactAvatar c={contact} size={40} /> : undefined}
        sub={s && contact ? <>
          {running ? <span className="typing">{turn === 'waiting_approval' ? 'aguarda sua aprovação' : 'digitando…'}</span> : <span>{contact.title} · {FAMILY[contact.provider]}</span>}
          {s.approval !== 'all' && <button className={`lvl-chip ${s.approval ?? 'ask'}`} onClick={() => setLvl(true)} aria-label={`Aprovação: ${levelLabel(s.approval ?? 'ask')}. Alterar`}><Icon name="bolt" size={12} />{levelLabel(s.approval ?? 'ask')}</button>}
        </> : s && <>
          <StateChip state={turn} />
          {showAcc && <span className="acc-chip"><Icon name="user" size={12} />{accLabel}</span>}
          <button className={`lvl-chip ${s.approval ?? 'ask'}`} onClick={() => setLvl(true)} aria-label={`Aprovação: ${levelLabel(s.approval ?? 'ask')}. Alterar`}><Icon name="bolt" size={12} />{levelLabel(s.approval ?? 'ask')}</button>
          {modelName && <span>{modelName}</span>}
          <span><Icon name="folder" size={12} />{projName}</span>
          {s.gitBranch && <span><Icon name="branch" size={12} />{s.gitBranch}</span>}
          {guests.map((g) => <span key={g} className="guest-chip"><Icon name="team" size={12} />{g}</span>)}
        </>}
        right={<>
          <button className="icon-btn" aria-label="Buscar na conversa" aria-pressed={searching} onClick={() => { setSearching(!searching); if (searching) setQ(''); }}><Icon name="search" /></button>
          <button className="icon-btn" aria-label="Opções da conversa" onClick={() => setMenu(true)}><Icon name="menu" /></button>
        </>} />
      {searching && (
        <div className="searchbar" role="search">
          <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar nesta conversa" aria-label="Buscar nesta conversa"
            onKeyDown={(e) => { if (e.key === 'Enter') goHit(hit + (e.shiftKey ? -1 : 1)); if (e.key === 'Escape') { setSearching(false); setQ(''); } }} />
          <span className="count" aria-live="polite">{q.trim() ? (matches.length ? `${hit + 1} de ${matches.length}` : 'Nada') : ''}</span>
          <button className="icon-btn" aria-label="Resultado anterior" onClick={() => goHit(hit - 1)} disabled={!matches.length}><Icon name="down" className="up" /></button>
          <button className="icon-btn" aria-label="Próximo resultado" onClick={() => goHit(hit + 1)} disabled={!matches.length}><Icon name="down" /></button>
        </div>
      )}
      <div className="tl-wrap">
        <div className="ptr" style={{ height: refreshing ? 40 : pull }} aria-hidden={!pull && !refreshing}>{(pull > 0 || refreshing) && <span className={'spin sm' + (refreshing ? '' : ' idle')} />}</div>
        <div className="timeline scroll" ref={scroller} onScroll={onScroll} onTouchStart={onTS} onTouchMove={onTM} onTouchEnd={() => void onTE()} role="log" aria-live="polite" aria-label="Mensagens">
          <div className="tl-in">
            {(hist.hasNextPage || hidden > 0) && (
              <button className="btn block more" onClick={() => { if (hidden > 0) setWin(win + WINDOW); else void hist.fetchNextPage(); }} disabled={hist.isFetchingNextPage}>
                {hist.isFetchingNextPage ? 'Carregando…' : hidden > 0 ? `Mostrar anteriores (${hidden})` : 'Carregar mensagens anteriores'}
              </button>
            )}
            {hist.isPending ? <Skeleton /> : hist.isError ? <ErrorNote error={hist.error} retry={() => hist.refetch()} />
              : all.length === 0 ? <Empty title={contact ? `Fale com ${contact.name}` : 'Conversa vazia'}>{contact ? `${contact.title}. Escreva como numa conversa de chat; ele trabalha no projeto ${projName || 'escolhido'} com acesso total. Use o ícone de equipe para chamar os outros contatos.` : 'Escreva abaixo. Digite / para comandos ou @ para chamar outra IA para ajudar.'}</Empty> : null}
            {items.map((it) => {
              switch (it.kind) {
                case 'day': return <div key={it.key} className="day" role="separator"><span>{it.label}</span></div>;
                case 'user': return <UserMessage key={it.key} it={it} hl={hl} onRetry={() => it.live?.k === 'user' && it.live.payload && void sendMessage(id, it.live.payload).catch(() => {})} onMenu={menuFor(it.text, 'você')} />;
                case 'assistant': return <AiMessage key={it.key} it={it} owner={owner} ownerName={contact?.name ?? PROVIDER_LABEL[owner]} hl={hl} onMenu={menuFor(it.text, it.guest?.name ?? PROVIDER_LABEL[owner])} />;
                case 'work': return <WorkCard key={it.key} w={it} provider={owner} running={running} levelLabel={(x) => levelLabel(x as 'ask')} />;
                default: return <p key={it.key} className="sysnote" id={'m-' + it.key}>{it.text}</p>;
              }
            })}
            {myApprovals.map((a) => <ApprovalCard key={a.approvalId} a={a} />)}
            {running && turn !== 'waiting_approval' && !items.some((i) => i.kind === 'assistant' && i.streaming) && <div className="working" role="status"><span className="dots" aria-hidden="true"><i /><i /><i /></span>{PROVIDER_LABEL[owner]} está trabalhando</div>}
            {rateLimited && s && <RateLimitCard provider={owner} currentProfileId={s.profileId ?? undefined} onContinue={(a) => void continueWith(a)} />}
            {l?.error && !rateLimited && <div className="inline-err" role="alert"><Icon name="warn" size={16} />{l.errorCode === 'auth' || /sign in again|access token/i.test(l.error) ? 'O login desta conta expirou. Entre de novo (Ajustes → Contas → Adicionar conta) ou rode o login da CLI no PC; depois reenvie.' : l.error}</div>}
            {turn === 'failed' && !l?.error && <div className="inline-err" role="alert"><Icon name="warn" size={16} />O último turno falhou. Você pode enviar a mensagem de novo.</div>}
          </div>
        </div>
        {away && <button className="jump" onClick={toEnd}><Icon name="down" size={18} />{unread > 0 ? `${unread} ${unread === 1 ? 'nova' : 'novas'}` : 'Ir para o fim'}</button>}
      </div>
      <Composer id={id} owner={owner} accountLabel={showAcc ? accLabel : undefined} options={options} commands={commands} running={running} steerOk={!!steerOk}
        onStop={() => cancel.mutate()} stopping={cancel.isPending} onOption={(o, v) => setOpt.mutate({ [o.category]: v })} onAssist={(provider, prompt) => setAssist({ provider, prompt })} />
      {assist && <AssistSheet sessionId={id} owner={owner} initialProvider={assist.provider} initialPrompt={assist.prompt} onClose={() => setAssist(null)} />}
      {lvl && s && <SessionLevelSheet sessionId={id} current={s.approval ?? 'ask'} override={s.approvalOverride ?? null} hardStops={policy.data?.approval.hardStops ?? true} onClose={() => setLvl(false)} />}
      {menu && s && (
        <Sheet title="Opções da conversa" onClose={() => setMenu(false)}>
          <div className="form">
            <button className="btn block" onClick={() => { setMenu(false); setAssist({}); }}><Icon name="team" size={18} />Chamar outra IA para ajudar</button>
            <button className="btn block" onClick={() => { patch.mutate({ pinned: !s.pinned }); setMenu(false); }}><Icon name="pin" size={18} />{s.pinned ? 'Desafixar' : 'Fixar no topo'}</button>
            <button className="btn block" onClick={() => { const t = prompt('Novo título', s.title); if (t?.trim()) patch.mutate({ title: t.trim() }); setMenu(false); }}>Renomear</button>
            <button className="btn block" onClick={() => { patch.mutate({ archived: !s.archived }); setMenu(false); if (!s.archived) nav('/chats'); }}>{s.archived ? 'Desarquivar' : 'Arquivar no Nexus'}</button>
            <p className="hint">Arquivar esconde a conversa só no Nexus. Nada é apagado no provedor.</p>
            <div className="kv"><span>Pasta</span><code>{s.cwd}</code></div>
            {accLabel && <div className="kv"><span>Conta</span><span>{accLabel}</span></div>}
            <div className="kv"><span>Origem</span><span>{s.origin === 'imported' ? 'Importada do provedor' : 'Criada no Nexus'}</span></div>
            {l?.usage?.totalTokens != null && <div className="kv"><span>Tokens</span><span>{l.usage.totalTokens.toLocaleString('pt-BR')}</span></div>}
          </div>
        </Sheet>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="skel" aria-busy="true" aria-label="Carregando histórico">
      <div className="sk u"><i style={{ width: '55%' }} /><i style={{ width: '35%' }} /></div>
      <div className="sk a"><b /><div><i style={{ width: '30%' }} /><i style={{ width: '92%' }} /><i style={{ width: '84%' }} /><i style={{ width: '60%' }} /></div></div>
      <div className="sk u"><i style={{ width: '70%' }} /></div>
      <div className="sk a"><b /><div><i style={{ width: '28%' }} /><i style={{ width: '88%' }} /><i style={{ width: '45%' }} /></div></div>
    </div>
  );
}

function ChatBar({ onBack, title, provider, sub, right, mark }: { onBack?: () => void; title: string; provider?: ProviderId; sub?: React.ReactNode; right?: React.ReactNode; mark?: React.ReactNode }) {
  return (
    <header className={'bar chat-bar' + (provider ? ` p-${provider}` : '')}>
      {onBack && <button className="icon-btn" onClick={onBack} aria-label="Voltar para conversas"><Icon name="back" /></button>}
      {mark ?? (provider && <ProviderMark provider={provider} size={32} />)}
      <div className="bar-title"><h1>{title}</h1>{sub && <div className="bar-sub">{sub}</div>}</div>
      <div className="bar-actions">{right}</div>
    </header>
  );
}
