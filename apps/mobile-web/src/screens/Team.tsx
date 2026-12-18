import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProviderId, RunLimits, RunSummary, TaskSummary, TeamRole } from '@nexus/contracts';
import { DEFAULT_RUN_LIMITS, PROVIDERS } from '@nexus/contracts';
import { api } from '../api';
import { toast } from '../hub';
import { Chip, Empty, ErrorNote, Icon, nav, ProviderMark, PROVIDER_LABEL, Seg, Sheet, Spinner, StateChip, sessionHref, timeAgo } from '../ui';
import { OptionSelect, useProjects } from './shared';

const RUN_STATE: Record<string, string> = { running: 'running', completed: 'completed', failed: 'failed', canceled: 'canceled', waiting_approval: 'waiting_approval' };

export function TeamScreen() {
  const qc = useQueryClient();
  const runs = useQuery({ queryKey: ['runs'], queryFn: api.runs, refetchInterval: 20_000 });
  const roles = useQuery({ queryKey: ['roles'], queryFn: api.roles });
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TeamRole | null>(null);
  const saveRoles = useMutation({
    mutationFn: (r: TeamRole[]) => api.putRoles(r),
    onSuccess: (r) => { qc.setQueryData(['roles'], r); toast('Papéis salvos.', 'ok'); setEditing(null); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  return (
    <div className="pane page">
      <header className="bar"><h1>Equipe</h1><div className="bar-actions"><button className="btn primary sm" onClick={() => setCreating(true)}><Icon name="plus" size={18} />Nova execução</button></div></header>
      <div className="scroll pad">
        <section><h2 className="group-h">Execuções</h2>
          {runs.isPending ? <Spinner /> : runs.isError ? <ErrorNote error={runs.error} retry={() => runs.refetch()} /> : runs.data.length === 0 ? <Empty title="Nenhuma execução">Comparar duas IAs na mesma tarefa, ou montar uma equipe com papéis, pesquisa, implementação e revisão.</Empty> : (
            <ul className="rows cards">{runs.data.map((r) => (
              <li key={r.id}><a className="row" href={`#/team/${encodeURIComponent(r.id)}`}>
                <div className="row-main"><div className="row-top"><span className="row-title">{r.title}</span><time>{timeAgo(r.createdAt)}</time></div>
                  <div className="row-meta"><Chip>{r.mode === 'team' ? 'Equipe' : 'Comparar'}</Chip><StateChip state={RUN_STATE[r.state] ?? r.state} /><span className="meta-proj">{r.tasks.filter((t) => t.state === 'completed').length}/{r.tasks.length} tarefas</span></div>
                  <div className="dots-row" aria-hidden="true">{r.tasks.map((t) => <i key={t.id} className={`p-${t.provider} st-${t.state}`} />)}</div>
                </div><Icon name="chev" size={18} /></a></li>
            ))}</ul>
          )}
        </section>
        <section><h2 className="group-h">Papéis da equipe</h2>
          {roles.isPending ? <Spinner /> : roles.isError ? <ErrorNote error={roles.error} /> : (
            <ul className="rows cards">{roles.data.map((r) => (
              <li key={r.id}><button className={`row p-${r.provider}`} onClick={() => setEditing(r)}><ProviderMark provider={r.provider} />
                <div className="row-main"><span className="row-title">{r.name}</span><div className="row-sub">{PROVIDER_LABEL[r.provider]}{r.model ? ` · ${r.model}` : ''}{r.effort ? ` · ${r.effort}` : ''}</div></div>
                <Chip tone={r.permissions === 'write' ? 'warn' : 'neutral'}>{r.permissions === 'write' ? 'Pode escrever' : 'Só leitura'}</Chip></button></li>
            ))}</ul>
          )}
        </section>
      </div>
      {creating && <NewRun roles={roles.data ?? []} onClose={() => setCreating(false)} />}
      {editing && <RoleEditor role={editing} onClose={() => setEditing(null)} saving={saveRoles.isPending} onSave={(r) => saveRoles.mutate((roles.data ?? []).map((x) => (x.id === r.id ? r : x)))} />}
    </div>
  );
}

function RoleEditor({ role, onClose, onSave, saving }: { role: TeamRole; onClose: () => void; onSave: (r: TeamRole) => void; saving: boolean }) {
  const [r, setR] = useState(role);
  const models = useQuery({ queryKey: ['models', r.provider], queryFn: () => api.models(r.provider), staleTime: 60_000 });
  const opts = useQuery({ queryKey: ['options', r.provider], queryFn: () => api.options(r.provider), staleTime: 60_000 });
  const eff = opts.data?.find((o) => o.category === 'effort');
  const mode = opts.data?.find((o) => o.category === 'mode');
  return (
    <Sheet title={`Papel: ${role.name}`} onClose={onClose} footer={<button className="btn primary block" disabled={saving} onClick={() => onSave(r)}>{saving ? 'Salvando…' : 'Salvar papel'}</button>}>
      <div className="form">
        <label className="field"><span>Nome</span><input value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} maxLength={40} /></label>
        <div className="field"><span>Inteligência</span><Seg<ProviderId> label="Provedor" value={r.provider} onChange={(p) => setR({ ...r, provider: p, model: undefined, effort: undefined, mode: undefined })} options={PROVIDERS.map((p) => ({ value: p, label: PROVIDER_LABEL[p] }))} /></div>
        <label className="field"><span>Modelo</span><select value={r.model ?? ''} onChange={(e) => setR({ ...r, model: e.target.value || undefined })}><option value="">Padrão do provedor</option>{models.data?.filter((m) => !m.hidden).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        {eff && <OptionSelect opt={{ ...eff, options: [{ value: '', name: 'Padrão' }, ...eff.options] }} value={r.effort ?? ''} onChange={(v) => setR({ ...r, effort: v || undefined })} />}
        {mode && <OptionSelect opt={{ ...mode, options: [{ value: '', name: 'Padrão' }, ...mode.options] }} value={r.mode ?? ''} onChange={(v) => setR({ ...r, mode: v || undefined })} />}
        <div className="field"><span>Permissão</span><Seg<'read' | 'write'> label="Permissão" value={r.permissions} onChange={(v) => setR({ ...r, permissions: v })} options={[{ value: 'read', label: 'Só leitura' }, { value: 'write', label: 'Pode escrever' }]} /></div>
        <label className="field"><span>Instrução do papel</span><textarea rows={3} value={r.systemHint ?? ''} onChange={(e) => setR({ ...r, systemHint: e.target.value || undefined })} /></label>
      </div>
    </Sheet>
  );
}

function NewRun({ roles, onClose }: { roles: TeamRole[]; onClose: () => void }) {
  const qc = useQueryClient();
  const projects = useProjects();
  const [mode, setMode] = useState<'compare' | 'team'>('team');
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [picked, setPicked] = useState<string[]>(roles.map((r) => r.id));
  const [lim, setLim] = useState<RunLimits>(DEFAULT_RUN_LIMITS);
  useEffect(() => { if (!projectId && projects.data?.[0]) setProjectId(projects.data[0].id); }, [projects.data, projectId]);
  const create = useMutation({
    mutationFn: () => api.createRun({ projectId, title: title.trim(), goal: goal.trim(), mode, roles: picked, limits: lim }),
    onSuccess: (r: RunSummary) => { qc.invalidateQueries({ queryKey: ['runs'] }); onClose(); nav(`/team/${encodeURIComponent(r.id)}`); },
  });
  const num = (k: keyof RunLimits, label: string, step = 1, scale = 1) => (
    <label className="field num"><span>{label}</span><input type="number" min={1} step={step} value={Math.round(lim[k] / scale)} onChange={(e) => setLim({ ...lim, [k]: Math.max(1, Number(e.target.value) || 1) * scale })} inputMode="numeric" /></label>
  );
  return (
    <Sheet title="Nova execução" onClose={onClose} footer={<button className="btn primary block" disabled={!projectId || !title.trim() || !goal.trim() || picked.length === 0 || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Criando…' : 'Criar execução'}</button>}>
      <div className="form">
        <div className="field"><span>Tipo</span><Seg<'compare' | 'team'> label="Tipo" value={mode} onChange={setMode} options={[{ value: 'team', label: 'Equipe' }, { value: 'compare', label: 'Comparar' }]} /></div>
        <p className="hint">{mode === 'team' ? 'Cada IA assume um papel. O plano espera a sua aprovação antes de qualquer escrita.' : 'As IAs escolhidas recebem a mesma tarefa e você compara os resultados.'}</p>
        <label className="field"><span>Projeto</span><select value={projectId} onChange={(e) => setProjectId(e.target.value)}>{projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className="field"><span>Título</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} /></label>
        <label className="field"><span>Objetivo</span><textarea rows={4} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Descreva o que a equipe deve entregar" /></label>
        <fieldset className="field"><legend>Papéis participantes</legend>
          {roles.map((r) => <label key={r.id} className="check"><input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} /><ProviderMark provider={r.provider} size={22} />{r.name}<small>{r.permissions === 'write' ? 'escreve' : 'leitura'}</small></label>)}
        </fieldset>
        <details className="limits"><summary>Limites</summary>
          <div className="grid2">{num('maxConcurrentTasks', 'Tarefas em paralelo')}{num('maxReviewCycles', 'Ciclos de revisão')}{num('maxTasks', 'Máximo de tarefas')}{num('taskTimeoutMs', 'Tempo por tarefa (min)', 5, 60_000)}</div>
        </details>
        {create.isError && <p className="form-err" role="alert">{(create.error as Error).message}</p>}
      </div>
    </Sheet>
  );
}

export function RunDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const run = useQuery({ queryKey: ['run', id], queryFn: () => api.run(id), refetchInterval: 15_000 });
  const roles = useQuery({ queryKey: ['roles'], queryFn: api.roles });
  const act = (fn: () => Promise<unknown>, ok: string) => async () => { try { await fn(); toast(ok, 'ok'); qc.invalidateQueries({ queryKey: ['run', id] }); qc.invalidateQueries({ queryKey: ['runs'] }); } catch (e) { toast((e as Error).message, 'error'); } };
  const r = run.data;
  const byId = new Map((r?.tasks ?? []).map((t) => [t.id, t]));
  const roleOf = (t: TaskSummary) => roles.data?.find((x) => x.id === t.roleId);
  const isReview = (t: TaskSummary) => /revis|review/i.test(roleOf(t)?.name ?? '') || /revis|review/i.test(t.title);
  const active = r && (r.state === 'running' || r.state === 'waiting_approval');
  return (
    <div className="pane page">
      <header className="bar"><button className="icon-btn" onClick={() => nav('/team')} aria-label="Voltar para equipe"><Icon name="back" /></button><div className="bar-title"><h1>{r?.title ?? 'Execução'}</h1>{r && <div className="bar-sub"><span>{r.mode === 'team' ? 'Equipe' : 'Comparar'}</span></div>}</div>{r && <div className="bar-actions"><StateChip state={RUN_STATE[r.state] ?? r.state} /></div>}</header>
      <div className="scroll pad">
        {run.isPending ? <Spinner /> : run.isError ? <ErrorNote error={run.error} retry={() => run.refetch()} /> : r && (
          <>
            {r.state === 'waiting_approval' && (
              <section className="gate" role="group" aria-label="Aprovação do plano">
                <strong>O plano está pronto e aguarda você</strong>
                <p>Nenhuma IA escreve no projeto antes da sua aprovação. Revise as tarefas abaixo.</p>
                <div className="approval-actions"><button className="btn primary" onClick={act(() => api.approvePlan(id), 'Plano aprovado.')}>Aprovar plano</button><button className="btn danger" onClick={act(() => api.cancelRun(id), 'Execução cancelada.')}>Cancelar execução</button></div>
              </section>
            )}
            <p className="hint">Limites: {r.limits.maxConcurrentTasks} em paralelo, {r.limits.maxReviewCycles} ciclos de revisão, até {r.limits.maxTasks} tarefas, {Math.round(r.limits.taskTimeoutMs / 60000)} min por tarefa.</p>
            <ul className="tasks">
              {r.tasks.map((t) => (
                <li key={t.id} className={`task p-${t.provider}`}>
                  <div className="task-h"><ProviderMark provider={t.provider} size={26} /><div className="row-main"><span className="row-title">{t.title}</span><div className="row-sub">{roleOf(t)?.name ?? t.roleId}{t.attempt > 1 ? ` · tentativa ${t.attempt}` : ''}</div></div><StateChip state={t.state} /></div>
                  {(isReview(t) || t.dependsOn.length > 0) && <p className="task-dep">{isReview(t) && <Chip tone="info">Revisão cruzada</Chip>}{t.dependsOn.length > 0 && <span>Depende de: {t.dependsOn.map((d) => byId.get(d)?.title ?? d).join(', ')}</span>}</p>}
                  {t.resultPreview && <p className="task-result">{t.resultPreview}</p>}
                  <div className="task-actions">
                    {t.sessionId && <a className="btn sm" href={sessionHref(t.sessionId)}>Abrir conversa</a>}
                    {['queued', 'running', 'waiting_approval', 'rate_limited', 'paused'].includes(t.state) && <button className="btn sm danger" onClick={act(() => api.cancelTask(t.id), 'Tarefa cancelada.')}>Cancelar tarefa</button>}
                  </div>
                </li>
              ))}
            </ul>
            {active && r.state !== 'waiting_approval' && <button className="btn danger block" onClick={() => { if (confirm('Cancelar toda a execução?')) void act(() => api.cancelRun(id), 'Execução cancelada.')(); }}>Cancelar execução</button>}
          </>
        )}
      </div>
    </div>
  );
}
