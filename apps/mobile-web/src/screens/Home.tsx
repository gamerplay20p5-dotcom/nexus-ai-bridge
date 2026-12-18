import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RoomSummary, SessionSummary } from '@nexus/contracts';
import { CONTACTS, contactById } from '@nexus/contracts';
import { api } from '../api';
import { Empty, ErrorNote, Icon, nav, Sheet, Spinner, timeAgo, useNow } from '../ui';
import { ChatsList } from './Chats';
import { useApprovals, useProjects } from './shared';
import { ContactAvatar, GroupAvatar, TIER_LABEL, contactOf, useContactSessions } from '../contacts';
import { NewGroup, usePickedProject } from './Contacts';

type Filter = 'all' | 'groups' | 'contacts' | 'history';
const FILTERS: { v: Filter; label: string }[] = [{ v: 'all', label: 'Todas' }, { v: 'groups', label: 'Grupos' }, { v: 'contacts', label: 'Contatos' }, { v: 'history', label: 'Histórico' }];

type Item = { key: string; href: string; ts: number; kind: 'group' | 'dm'; title: string; preview: string; running: boolean; waiting: boolean; room?: RoomSummary; s?: SessionSummary };

export function Home({ activeId, activeRoom }: { activeId?: string; activeRoom?: string }) {
  const [filter, setFilter] = useState<Filter>(() => (localStorage.getItem('nexus.home.filter') as Filter) || 'all');
  const [q, setQ] = useState('');
  const [fab, setFab] = useState(false);
  const [grouping, setGrouping] = useState(false);
  const { project, projects } = usePickedProject();
  const rooms = useQuery({ queryKey: ['rooms'], queryFn: api.rooms, refetchInterval: 15_000 });
  const dms = useContactSessions();
  const approvals = useApprovals();
  const projs = useProjects();
  const now = useNow(30_000);
  const setF = (v: Filter) => { setFilter(v); localStorage.setItem('nexus.home.filter', v); };
  const waiting = new Set((approvals.data ?? []).map((a) => a.sessionId));

  if (filter === 'history') {
    return (
      <div className="pane list-pane"><FilterBar filter={filter} setF={setF} />
        <ChatsList activeId={activeId} /></div>
    );
  }

  const items: Item[] = [];
  for (const r of rooms.data ?? []) {
    items.push({ key: 'r' + r.id, href: `#/rooms/${encodeURIComponent(r.id)}`, ts: r.updatedAt, kind: 'group', title: r.title, preview: r.lastMessagePreview || 'Sem falas ainda', running: r.state === 'running', waiting: r.state === 'waiting_approval', room: r });
  }
  for (const s of dms.data?.items ?? []) {
    const c = contactById(s.contactId);
    items.push({ key: 's' + s.id, href: `#/chats/${encodeURIComponent(s.id)}`, ts: s.updatedAt, kind: 'dm', title: c ? `${c.name} · ${c.title}` : s.title, preview: s.lastMessagePreview || 'Sem mensagens ainda', running: s.state === 'running', waiting: s.state === 'waiting_approval' || waiting.has(s.id), s });
  }
  const term = q.trim().toLowerCase();
  const shown = items
    .filter((i) => (filter === 'all' ? true : filter === 'groups' ? i.kind === 'group' : i.kind === 'dm'))
    .filter((i) => !term || i.title.toLowerCase().includes(term) || i.preview.toLowerCase().includes(term))
    .sort((a, b) => b.ts - a.ts);
  const loading = rooms.isPending || dms.isPending;
  const pname = (id?: string | null) => (id ? projs.data?.find((p) => p.id === id)?.name : undefined);

  return (
    <div className="pane list-pane">
      <div className="pane inner">
        <header className="bar"><h1>Nexus</h1></header>
        <FilterBar filter={filter} setF={setF} q={q} setQ={setQ} />
        <div className="scroll">
          {loading ? <Spinner /> : rooms.isError ? <ErrorNote error={rooms.error} retry={() => rooms.refetch()} /> : shown.length === 0 ? (
            <Empty title={term ? 'Nada encontrado' : 'Nenhuma conversa ainda'} action={!term && <button className="btn primary" onClick={() => nav('/contacts')}>Abrir contatos</button>}>
              {term ? undefined : 'Comece falando com um contato (Haiku, Sonnet, Opus, Hydrogen, Carbon, Neon, Luna, Sol, Astra) ou crie um grupo com vários.'}
            </Empty>
          ) : (
            <ul className="rows">
              {shown.map((i) => {
                const active = i.kind === 'group' ? i.room!.id === activeRoom : i.s!.id === activeId;
                const c = i.s ? contactById(i.s.contactId) : undefined;
                const members = i.room?.participants.filter((p) => p.enabled).map((p) => ({ provider: p.provider, name: p.name })) ?? [];
                return (
                  <li key={i.key}><a href={i.href} className={'row wa' + (active ? ' active' : '')} aria-current={active ? 'page' : undefined}>
                    {i.kind === 'group' ? <GroupAvatar members={members} /> : c ? <ContactAvatar c={c} /> : null}
                    <div className="row-main">
                      <div className="row-top"><span className="row-title">{i.title}</span><time className={i.running || i.waiting ? 'hot' : ''}>{timeAgo(i.ts, now)}</time></div>
                      <div className="row-sub one">
                        {i.waiting ? <span className="typing warn">aguarda sua aprovação</span> : i.running ? <span className="typing">{i.kind === 'group' ? 'a equipe está trabalhando…' : 'digitando…'}</span> : i.preview}
                      </div>
                      <div className="row-meta">{i.kind === 'group' && <span className="meta-proj">{members.length} {members.length === 1 ? 'IA' : 'IAs'}</span>}{pname(i.room?.projectId ?? i.s?.projectId) && <span className="meta-proj"><Icon name="folder" size={12} />{pname(i.room?.projectId ?? i.s?.projectId)}</span>}</div>
                    </div>
                  </a></li>
                );
              })}
            </ul>
          )}
        </div>
        <button className="fab" onClick={() => setFab(true)} aria-label="Nova conversa"><Icon name="plus" size={26} /></button>
      </div>
      {fab && (
        <Sheet title="Nova conversa" onClose={() => setFab(false)}>
          <div className="form">
            <button className="btn block" onClick={() => { setFab(false); setGrouping(true); }}><Icon name="team" size={18} />Novo grupo com várias IAs</button>
            <button className="btn block" onClick={() => { setFab(false); nav('/contacts'); }}><Icon name="user" size={18} />Conversar com um contato</button>
            <p className="hint">Contatos por cargo: {Object.values(TIER_LABEL).map((t) => t.plural).join(', ')}. ({CONTACTS.length} contatos)</p>
          </div>
        </Sheet>
      )}
      {grouping && <NewGroup projectId={project?.id ?? ''} projects={projects} onClose={() => setGrouping(false)} />}
    </div>
  );
}

function FilterBar({ filter, setF, q, setQ }: { filter: Filter; setF: (f: Filter) => void; q?: string; setQ?: (s: string) => void }) {
  return (
    <div className="filters">
      {setQ && <label className="search"><Icon name="search" size={18} /><input type="search" value={q ?? ''} onChange={(e) => setQ(e.target.value)} placeholder="Pesquisar conversas" aria-label="Pesquisar conversas" /></label>}
      <div className="chips-scroll" role="group" aria-label="Filtrar">
        {FILTERS.map((f) => <button key={f.v} className={'fchip' + (filter === f.v ? ' on' : '')} onClick={() => setF(f.v)}>{f.label}</button>)}
      </div>
    </div>
  );
}

export { contactOf };
