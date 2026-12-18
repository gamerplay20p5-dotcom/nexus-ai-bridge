import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api, onUnauthorized } from './api';
import { conn, dismissToast, hub, toasts } from './hub';
import { Icon, Spinner, nav, useMedia, useRoute } from './ui';
import { PairScreen } from './screens/Pair';
import { RoomView } from './screens/Rooms';
import { Home } from './screens/Home';
import { ContactsScreen } from './screens/Contacts';
import { Chat } from './screens/Chat';
import { ProjectDetail, ProjectsScreen } from './screens/Projects';
import { RunDetail, TeamScreen } from './screens/Team';
import { ActivityScreen } from './screens/Activity';
import { SettingsScreen } from './screens/Settings';
import { useApprovals, usePolicy } from './screens/shared';

const TABS = [
  { id: 'chats', label: 'Conversas', icon: 'chats' },
  { id: 'contacts', label: 'Contatos', icon: 'team' },
  { id: 'projects', label: 'Projetos', icon: 'folder' },
  { id: 'activity', label: 'Atividade', icon: 'activity' },
  { id: 'settings', label: 'Ajustes', icon: 'settings' },
] as const;

export function App() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 2, staleTime: Infinity });
  useEffect(() => onUnauthorized(() => { hub.stop(); void qc.invalidateQueries({ queryKey: ['me'] }); }), [qc]);
  useEffect(() => {
    if (me.data) { hub.start(qc); return () => hub.stop(); }
  }, [me.data, qc]);

  if (me.isPending) return <div className="boot"><Spinner label="Conectando ao seu PC" /></div>;
  if (me.error instanceof ApiError && me.error.status === 401) return <PairScreen />;
  if (me.isError) {
    return (
      <div className="boot"><div className="empty err" role="alert"><strong>Não foi possível falar com o PC</strong><p>{me.error.message} Confira se o PC está ligado, o host do Nexus em execução e o Tailscale conectado.</p><button className="btn primary" onClick={() => me.refetch()}>Tentar de novo</button></div></div>
    );
  }
  return <Shell />;
}

function Shell() {
  const route = useRoute();
  const wide = useMedia('(min-width: 900px)');
  const isRoom = route[0] === 'rooms';
  const isTeam = route[0] === 'team';
  const tab = isRoom ? 'chats' : isTeam ? 'projects' : TABS.find((t) => t.id === route[0])?.id ?? 'chats';
  const inChat = tab === 'chats' && !!route[1]; // salas também (rota rooms/:id)
  const approvals = useApprovals();
  const pending = approvals.data?.length ?? 0;
  useEffect(() => { if (!route[0]) history.replaceState(null, '', '#/chats'); }, [route]);

  let content;
  if (isTeam) content = route[1] ? <RunDetail id={route[1]} /> : <TeamScreen />;
  else if (isRoom) {
    content = wide ? (
      <div className="split"><Home activeRoom={route[1]} />{route[1] ? <RoomView key={route[1]} id={route[1]} /> : <div className="pane placeholder" />}</div>
    ) : route[1] ? <RoomView key={route[1]} id={route[1]} onBack={() => nav('/chats')} /> : <Home />;
  } else if (tab === 'chats') {
    content = wide ? (
      <div className="split">
        <Home activeId={route[1]} />
        {route[1] ? <Chat key={route[1]} id={route[1]} /> : <div className="pane placeholder"><div className="empty"><strong>Escolha uma conversa</strong><p>Ou comece uma nova com o botão Nova.</p></div></div>}
      </div>
    ) : route[1] ? <Chat key={route[1]} id={route[1]} onBack={() => nav('/chats')} /> : <Home />;
  } else if (tab === 'contacts') content = <ContactsScreen />;
  else if (tab === 'projects') content = route[1] ? <ProjectDetail id={route[1]} /> : <ProjectsScreen />;
  else if (tab === 'activity') content = <ActivityScreen />;
  else content = <SettingsScreen />;

  return (
    <div className={'shell' + (inChat && !wide ? ' no-nav' : '')}>
      <div className="top"><ConnBanner /><AllBar /></div>
      <nav className="nav" aria-label="Navegação principal">
        {TABS.map((t) => (
          <a key={t.id} href={`#/${t.id}`} className={t.id === tab ? 'on' : ''} aria-current={t.id === tab ? 'page' : undefined}>
            <span className="nav-ic"><Icon name={t.icon} size={22} />{t.id === 'activity' && pending > 0 && <b className="badge" aria-label={`${pending} pendentes`}>{pending}</b>}</span>
            <span>{t.label}</span>
          </a>
        ))}
      </nav>
      <main className="main">{content}</main>
      <Toasts />
    </div>
  );
}

function AllBar() {
  const p = usePolicy().data;
  const on = p && (p.approval.default === 'all' || Object.values(p.approval.perProvider).includes('all'));
  if (!on) return null;
  return <div className="allbar" role="status"><Icon name="warn" size={16} /><span>Liberar tudo ativo{p.approval.default === 'all' ? '' : ' em alguns provedores'}: as IAs não pedem aprovação.</span><a href="#/settings">Ajustar</a></div>;
}

function ConnBanner() {
  const c = conn.use((s) => s);
  if (c.state === 'open' || (c.state === 'connecting' && !c.everOpen && c.attempt === 0)) return null;
  return (
    <div className="banner" role="status">
      <Icon name="warn" size={16} />
      <span>{c.state === 'connecting' ? 'Reconectando ao PC…' : 'Desconectado do PC. Reconectando…'}</span>
      <button className="link-btn" onClick={() => hub.reconnect()}>Tentar agora</button>
    </div>
  );
}

function Toasts() {
  const list = toasts.use((s) => s);
  return (
    <div className="toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={'toast k-' + t.kind} role="status">
          <span>{t.text}</span>
          {t.href && <a className="link-btn" href={t.href} onClick={() => dismissToast(t.id)}>{t.actionLabel ?? 'Abrir'}</a>}
          <button className="icon-btn sm" aria-label="Dispensar" onClick={() => dismissToast(t.id)}><Icon name="x" size={16} /></button>
        </div>
      ))}
    </div>
  );
}
