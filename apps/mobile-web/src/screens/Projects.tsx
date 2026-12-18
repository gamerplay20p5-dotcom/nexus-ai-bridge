import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, toFsEntries } from '../api';
import { toast } from '../hub';
import { Chip, Empty, ErrorNote, Icon, nav, ProviderMark, Sheet, Spinner, StateChip, baseName, sessionHref, timeAgo } from '../ui';
import { DiffView } from '../diff';
import { useProjects } from './shared';
import { NewChat } from './Chats';

export function ProjectsScreen() {
  const projects = useProjects();
  const [adding, setAdding] = useState(false);
  return (
    <div className="pane page">
      <header className="bar"><h1>Projetos</h1><div className="bar-actions"><button className="btn primary sm" onClick={() => setAdding(true)}><Icon name="plus" size={18} />Adicionar pasta</button></div></header>
      <div className="scroll">
        {projects.isPending ? <Spinner /> : projects.isError ? <ErrorNote error={projects.error} retry={() => projects.refetch()} />
          : projects.data.length === 0 ? <Empty title="Nenhum projeto" action={<button className="btn primary" onClick={() => setAdding(true)}>Adicionar pasta do PC</button>}>Projetos são pastas do seu PC onde as IAs podem trabalhar. Só pastas dentro das raízes permitidas aparecem.</Empty>
          : <ul className="rows cards">{projects.data.map((p) => (
            <li key={p.id}><a className="row" href={`#/projects/${encodeURIComponent(p.id)}`}>
              <span className="pmark folder"><Icon name="folder" size={18} /></span>
              <div className="row-main"><div className="row-top"><span className="row-title">{p.name}</span></div>
                <div className="row-sub mono">{p.path}</div>
                <div className="row-meta">{p.gitBranch ? <span className="meta-proj"><Icon name="branch" size={13} />{p.gitBranch}</span> : <span className="meta-proj">Sem git</span>}{p.gitDirty && <Chip tone="warn">Alterações locais</Chip>}</div>
              </div><Icon name="chev" size={18} /></a></li>
          ))}</ul>}
      </div>
      {adding && <AddProject onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddProject({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState('');
  const roots = useQuery({ queryKey: ['fs-roots'], queryFn: async () => toFsEntries(await api.fsRoots()) });
  const list = useQuery({ queryKey: ['fs-list', path], queryFn: async () => toFsEntries(await api.fsList(path!)), enabled: !!path });
  const add = useMutation({
    mutationFn: () => api.addProject(path!, name.trim() || undefined),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['projects'] }); toast('Projeto adicionado.', 'ok'); onClose(); },
  });
  const isRoot = !!path && !!roots.data?.some((r) => r.path === path);
  const up = () => {
    if (!path || isRoot) return setPath(null);
    const parent = path.replace(/[\\/][^\\/]+[\\/]?$/, '');
    setPath(parent && parent !== path ? parent : null);
  };
  const entries = path ? list.data : roots.data;
  const loading = path ? list.isPending : roots.isPending;
  return (
    <Sheet title="Adicionar pasta" onClose={onClose} footer={<button className="btn primary block" disabled={!path || add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Adicionando…' : path ? `Usar ${baseName(path)}` : 'Escolha uma pasta'}</button>}>
      <div className="form">
        <div className="crumb"><button className="icon-btn" onClick={up} disabled={!path} aria-label="Subir um nível"><Icon name="back" /></button><code>{path ?? 'Raízes permitidas'}</code></div>
        {loading ? <Spinner /> : (path ? list.isError : roots.isError) ? <ErrorNote error={path ? list.error : roots.error} /> : (
          <ul className="rows flat">
            {entries?.length === 0 && <li className="hint">Nenhuma subpasta aqui.</li>}
            {entries?.map((e) => <li key={e.path}><button className="row" onClick={() => { setPath(e.path); setName(''); }}><span className="pmark folder"><Icon name="folder" size={16} /></span><div className="row-main"><span className="row-title">{e.name}</span></div><Icon name="chev" size={16} /></button></li>)}
          </ul>
        )}
        {path && <label className="field"><span>Nome do projeto (opcional)</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={baseName(path)} maxLength={60} /></label>}
        {add.isError && <p className="form-err" role="alert">{(add.error as Error).message}</p>}
      </div>
    </Sheet>
  );
}

export function ProjectDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const project = useProjects();
  const p = project.data?.find((x) => x.id === id);
  const status = useQuery({ queryKey: ['project-status', id], queryFn: () => api.projectStatus(id), refetchInterval: 20_000 });
  const sessions = useQuery({ queryKey: ['sessions', { projectId: id, scope: 'project' }], queryFn: () => api.sessions({ projectId: id, limit: 20 }) });
  const [diffPath, setDiffPath] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const diff = useQuery({ queryKey: ['project-diff', id, diffPath], queryFn: () => api.projectDiff(id, diffPath!), enabled: !!diffPath });
  const del = useMutation({ mutationFn: () => api.delProject(id), onSuccess: () => { qc.invalidateQueries({ queryKey: ['projects'] }); nav('/projects'); } });
  return (
    <div className="pane page">
      <header className="bar"><button className="icon-btn" onClick={() => nav('/projects')} aria-label="Voltar para projetos"><Icon name="back" /></button><div className="bar-title"><h1>{p?.name ?? 'Projeto'}</h1><div className="bar-sub mono">{p?.path}</div></div>
        <div className="bar-actions"><button className="btn primary sm" onClick={() => setCreating(true)}><Icon name="plus" size={18} />Conversa</button></div></header>
      <div className="scroll pad">
        <section className="card"><h2>Git</h2>
          {status.isPending ? <Spinner /> : status.isError ? <ErrorNote error={status.error} retry={() => status.refetch()} /> : (
            <>
              <div className="row-meta">{status.data.gitBranch ? <span className="meta-proj"><Icon name="branch" size={13} />{status.data.gitBranch}</span> : <span className="meta-proj">Pasta sem git</span>}<Chip tone={status.data.dirty ? 'warn' : 'ok'}>{status.data.dirty ? `${status.data.changed.length} arquivo(s) alterado(s)` : 'Limpo'}</Chip></div>
              {status.data.changed.length > 0 && <ul className="files click">{status.data.changed.map((f) => <li key={f.path}><button onClick={() => setDiffPath(f.path)}><b className={'gs s-' + f.status.trim().charAt(0)}>{f.status.trim() || '?'}</b><code>{f.path}</code><Icon name="chev" size={14} /></button></li>)}</ul>}
            </>
          )}
        </section>
        <section className="card"><h2>Conversas do projeto</h2>
          {sessions.isPending ? <Spinner /> : sessions.data?.items.length === 0 ? <p className="hint">Nenhuma conversa neste projeto ainda.</p> : (
            <ul className="rows flat">{sessions.data?.items.map((s) => <li key={s.id}><a className={`row p-${s.provider}`} href={sessionHref(s.id)}><ProviderMark provider={s.provider} /><div className="row-main"><div className="row-top"><span className="row-title">{s.title}</span><time>{timeAgo(s.updatedAt)}</time></div><div className="row-sub">{s.lastMessagePreview}</div></div>{s.state !== 'idle' && <StateChip state={s.state} />}</a></li>)}</ul>
          )}
        </section>
        <button className="btn danger block" onClick={() => { if (confirm('Remover este projeto do Nexus? A pasta no PC não é apagada.')) del.mutate(); }}><Icon name="trash" size={18} />Remover projeto do Nexus</button>
      </div>
      {diffPath && <Sheet title={baseName(diffPath)} onClose={() => setDiffPath(null)}>{diff.isPending ? <Spinner /> : diff.isError ? <ErrorNote error={diff.error} /> : diff.data.unifiedDiff ? <DiffView diff={diff.data.unifiedDiff} /> : <Empty title="Sem diferenças em texto">Arquivo novo ou binário.</Empty>}</Sheet>}
      {creating && <NewChat onClose={() => setCreating(false)} defaultProject={id} />}
    </div>
  );
}
