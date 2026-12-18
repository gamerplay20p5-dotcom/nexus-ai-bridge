import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Contact, ContactTier } from '@nexus/contracts';
import { CONTACTS, DEFAULT_ROOM_SETTINGS } from '@nexus/contracts';
import { api } from '../api';
import { Icon, nav, Sheet, Spinner } from '../ui';
import { useProjects } from './shared';
import { ContactAvatar, FAMILY, TIER_LABEL, getPrefs, participantFor, pickedProject, setPickedProject, setPrefs, useContactSessions, useOpenContact } from '../contacts';

const TIERS: ContactTier[] = ['leve', 'medio', 'pesado'];

export function usePickedProject() {
  const projects = useProjects();
  const id = pickedProject.use((s) => s);
  const list = projects.data ?? [];
  const valid = list.find((p) => p.id === id) ?? list[0];
  useEffect(() => { if (valid && valid.id !== id) setPickedProject(valid.id); }, [valid, id]);
  return { project: valid, projects: list, set: setPickedProject };
}

export function ProjectPicker({ project, projects, onPick }: { project?: { id: string; name: string }; projects: { id: string; name: string }[]; onPick: (id: string) => void }) {
  return (
    <label className="proj-pick">
      <span><small>Projeto</small><b>{project?.name ?? 'Nenhum projeto'}</b></span>
      <select value={project?.id ?? ''} onChange={(e) => onPick(e.target.value)} aria-label="Projeto das conversas">
        {projects.length === 0 && <option value="">Adicione um projeto na aba Projetos</option>}
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <em>trocar ▾</em>
    </label>
  );
}

export function ContactsScreen() {
  const { project, projects, set } = usePickedProject();
  const sessions = useContactSessions();
  const { open, busy } = useOpenContact();
  const [grouping, setGrouping] = useState(false);
  const [edit, setEdit] = useState<Contact | null>(null);
  const live = new Map((sessions.data?.items ?? []).filter((s) => s.projectId === project?.id).map((s) => [s.contactId!, s]));
  return (
    <div className="pane inner">
      <header className="bar"><h1>Contatos</h1></header>
      <ProjectPicker project={project} projects={projects} onPick={set} />
      <div className="scroll">
        <button className="row new-group" onClick={() => setGrouping(true)}>
          <span className="av new"><Icon name="team" size={22} /></span>
          <div className="row-main"><b>Novo grupo</b><span className="row-sub">Junte vários contatos na mesma conversa</span></div>
        </button>
        {TIERS.map((t) => (
          <section key={t} aria-label={TIER_LABEL[t].plural}>
            <h2 className="sec-h">{TIER_LABEL[t].plural} <span>· {TIER_LABEL[t].hint}</span></h2>
            <ul className="rows">
              {CONTACTS.filter((c) => c.tier === t).map((c) => {
                const s = live.get(c.id); const p = getPrefs(c.id);
                return (
                  <li key={c.id} className="crow">
                    <button className="row" onClick={() => void open(c, project?.id ?? '')} disabled={busy === c.id} aria-label={`Conversar com ${c.name}, ${c.title}`}>
                      <ContactAvatar c={c} />
                      <div className="row-main">
                        <div className="row-top"><span className="row-title">{c.name}</span><span className="pill">{FAMILY[c.provider]}</span></div>
                        <div className="row-sub one">{busy === c.id ? 'Abrindo…' : s?.state === 'running' ? <span className="typing">digitando…</span> : s?.lastMessagePreview || `${c.title} · ${p.effort ?? c.effort ?? 'sem esforço'}`}</div>
                      </div>
                    </button>
                    <button className="icon-btn crow-cfg" onClick={() => setEdit(c)} aria-label={`Ajustar ${c.name}`}><Icon name="settings" size={18} /></button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <p className="hint pad">Todos começam no esforço médio, com acesso total ao PC (ações perigosas ainda pedem a sua confirmação). Toque na engrenagem para trocar modelo ou esforço.</p>
      </div>
      {grouping && <NewGroup projectId={project?.id ?? ''} projects={projects} onClose={() => setGrouping(false)} />}
      {edit && <ContactSheet c={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function ContactSheet({ c, onClose }: { c: Contact; onClose: () => void }) {
  const opts = useQuery({ queryKey: ['options', c.provider], queryFn: () => api.options(c.provider), staleTime: 60_000 });
  const p = getPrefs(c.id);
  const [model, setModel] = useState(p.model ?? c.model);
  const [effort, setEffort] = useState(p.effort ?? c.effort ?? '');
  const modelOpt = opts.data?.find((o) => o.category === 'model');
  const effortOpt = opts.data?.find((o) => o.category === 'effort');
  const save = async () => {
    setPrefs(c.id, { model: model !== c.model ? model : undefined, effort: effort && effort !== c.effort ? effort : undefined });
    try { // se a conversa já existe, vale a partir da próxima mensagem
      const found = await api.sessions({ contact: c.id, limit: 20 });
      await Promise.all(found.items.map((s) => api.putOptions(s.id, { model, ...(effort ? { effort } : {}) })));
    } catch { /* fica salvo para a próxima conversa */ }
    onClose();
  };
  return (
    <Sheet title={`${c.name} · ${c.title}`} onClose={onClose} footer={<button className="btn primary block" onClick={() => void save()}>Salvar</button>}>
      <div className="form">
        <p className="hint">{c.persona}</p>
        {opts.isPending ? <Spinner label="Carregando opções" /> : <>
          <label className="field"><span>Modelo</span><select value={model} onChange={(e) => setModel(e.target.value)}>
            {[...new Map([[c.model, { value: c.model, name: c.model }], ...(modelOpt?.options ?? []).map((o) => [o.value, o] as const)]).values()].map((o) => <option key={o.value} value={o.value}>{o.name}</option>)}
          </select></label>
          {(effortOpt?.options.length ?? 0) > 0 || c.effort ? <label className="field"><span>Esforço de raciocínio</span><select value={effort} onChange={(e) => setEffort(e.target.value)}>
            <option value="">Padrão do modelo</option>
            {(effortOpt?.options ?? [{ value: 'medium', name: 'medium' }]).map((o) => <option key={o.value} value={o.value}>{o.name}{o.value === c.effort ? ' (médio, recomendado)' : ''}</option>)}
          </select></label> : <p className="hint">Este modelo não tem ajuste de esforço.</p>}
        </>}
      </div>
    </Sheet>
  );
}

export function NewGroup({ projectId, projects, onClose }: { projectId: string; projects: { id: string; name: string }[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [pid, setPid] = useState(projectId);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => { if (!pid && projectId) setPid(projectId); }, [projectId, pid]);
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : l.length >= 6 ? l : [...l, id]));
  const create = useMutation({
    mutationFn: () => api.createRoom({
      title: title.trim() || 'Novo grupo', projectId: pid,
      participants: picked.map((id) => participantFor(CONTACTS.find((c) => c.id === id)!)),
      settings: { ...DEFAULT_ROOM_SETTINGS, style: 'debate', approval: 'all' }, confirmAll: true,
    }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['rooms'] }); onClose(); nav(`/rooms/${encodeURIComponent(r.id)}`); },
  });
  return (
    <Sheet title="Novo grupo" onClose={onClose} footer={<button className="btn primary block" disabled={!pid || picked.length === 0 || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Criando…' : `Criar grupo${picked.length ? ` com ${picked.length}` : ''}`}</button>}>
      <div className="form">
        <label className="field"><span>Nome do grupo</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Ex.: Loja — carrinho" /></label>
        <label className="field"><span>Projeto</span><select value={pid} onChange={(e) => setPid(e.target.value)}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <div className="field"><span>Quem participa ({picked.length}/6)</span>
          <ul className="rows pick">
            {CONTACTS.map((c) => (
              <li key={c.id}><button type="button" className={'row' + (picked.includes(c.id) ? ' sel' : '')} onClick={() => toggle(c.id)} aria-pressed={picked.includes(c.id)}>
                <ContactAvatar c={c} size={40} />
                <div className="row-main"><span className="row-title">{c.name}</span><span className="row-sub one">{c.title} · {FAMILY[c.provider]}</span></div>
                <span className={'tick' + (picked.includes(c.id) ? ' on' : '')} aria-hidden="true">{picked.includes(c.id) ? '✓' : ''}</span>
              </button></li>
            ))}
          </ul>
        </div>
        <p className="hint">No grupo as IAs conversam entre si e com você. Dica: um arquiteto + um programador + um pesquisador. Você pode adicionar mais gente depois.</p>
        {create.isError && <p className="form-err" role="alert">{(create.error as Error).message}</p>}
      </div>
    </Sheet>
  );
}
