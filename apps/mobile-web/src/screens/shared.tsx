import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ApprovalLevel, ConfigOption, Decision, PendingApproval } from '@nexus/contracts';
import { api, ApiError } from '../api';
import { toast } from '../hub';
import { Chip, Icon, ProviderMark, PROVIDER_LABEL, Sheet, sessionHref, useNow } from '../ui';

export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: api.projects, staleTime: 30_000 });
export const useProviders = () => useQuery({ queryKey: ['providers'], queryFn: api.providers, staleTime: 30_000 });
export const useApprovals = () => useQuery({ queryKey: ['approvals'], queryFn: api.approvals, refetchInterval: 15_000 });

export function OptionSelect({ opt, value, onChange, compact }: { opt: ConfigOption; value?: string | null; onChange: (v: string) => void; compact?: boolean }) {
  const cur = value ?? opt.currentValue ?? '';
  return (
    <label className={'optsel' + (compact ? ' compact' : '')}>
      <span>{opt.name}</span>
      <select value={cur} onChange={(e) => onChange(e.target.value)} aria-label={opt.name}>
        {!opt.options.some((o) => o.value === cur) && <option value={cur}>{cur || 'Padrão'}</option>}
        {opt.options.map((o) => <option key={o.value} value={o.value}>{o.name}</option>)}
      </select>
    </label>
  );
}

const RISK: Record<string, [string, 'ok' | 'warn' | 'bad']> = { low: ['Risco baixo', 'ok'], medium: ['Risco médio', 'warn'], high: ['Risco alto', 'bad'] };
const KIND: Record<string, string> = { command: 'Comando', edit: 'Edição de arquivo', network: 'Acesso à rede', other: 'Ação' };

export function useDecide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: Decision }) => api.decide(id, decision),
    onSuccess: (_d, v) => { qc.setQueryData<PendingApproval[]>(['approvals'], (l) => l?.filter((a) => a.approvalId !== v.id)); },
    onError: (e, v) => {
      if (e instanceof ApiError && e.status === 409) { toast('Este pedido já expirou ou foi resolvido.', 'warn'); qc.setQueryData<PendingApproval[]>(['approvals'], (l) => l?.filter((a) => a.approvalId !== v.id)); }
      else toast((e as Error).message, 'error');
    },
  });
}

export function ApprovalCard({ a, showSession, participant }: { a: PendingApproval; showSession?: boolean; participant?: boolean }) {
  const now = useNow(1000);
  const decide = useDecide();
  const left = Math.max(0, Math.round((a.expiresAt - now) / 1000));
  const [riskLabel, riskTone] = RISK[a.risk ?? 'medium'] ?? RISK.medium;
  const mm = Math.floor(left / 60), ss = String(left % 60).padStart(2, '0');
  const expired = left <= 0;
  const act = (decision: Decision) => decide.mutate({ id: a.approvalId, decision });
  return (
    <section className={`approval r-${a.risk ?? 'medium'}`} aria-label="Pedido de aprovação" role="group">
      <header>
        <Icon name="warn" size={18} />
        <strong>{participant && a.participantName ? `${a.participantName}: ` : ""}{a.title || KIND[a.kind]}</strong>
        <Chip tone={riskTone}>{riskLabel}</Chip>
        <span className={'timer' + (left < 60 ? ' low' : '')} aria-label={`Expira em ${mm} min ${ss} s`}>{expired ? 'Expirado' : `${mm}:${ss}`}</span>
      </header>
      {showSession && a.roomId && <a className="approval-from" href={`#/rooms/${encodeURIComponent(a.roomId)}`}><ProviderMark provider={a.provider} size={20} />{a.participantName ?? PROVIDER_LABEL[a.provider]} · abrir sala<Icon name="chev" size={16} /></a>}
      {showSession && !a.roomId && <a className="approval-from" href={sessionHref(a.sessionId)}><ProviderMark provider={a.provider} size={20} />{PROVIDER_LABEL[a.provider]} · abrir conversa<Icon name="chev" size={16} /></a>}
      <pre className="approval-detail" tabIndex={0}>{a.detail}</pre>
      {a.cwd && <p className="approval-cwd"><Icon name="folder" size={14} />{a.cwd}</p>}
      <div className="approval-actions">
        <button className="btn primary" disabled={decide.isPending || expired} onClick={() => act('allow')}>Permitir</button>
        {a.allowSessionScope && <button className="btn" disabled={decide.isPending || expired} onClick={() => act('allow_session')}>Permitir nesta sessão</button>}
        <button className="btn danger" disabled={decide.isPending} onClick={() => act('deny')}>Negar</button>
      </div>
      <p className="approval-note">Sem resposta até o fim do tempo, o pedido é negado.</p>
    </section>
  );
}

// ---------- política de aprovação ----------
export const usePolicy = () => useQuery({ queryKey: ['policy'], queryFn: api.policy, staleTime: 15_000 });
export const LEVELS: { value: ApprovalLevel; label: string; desc: string }[] = [
  { value: 'ask', label: 'Perguntar', desc: 'A IA pede sua decisão para cada edição e comando.' },
  { value: 'edits', label: 'Aceitar edições', desc: 'Edições de arquivo dentro do projeto passam sozinhas. Comandos continuam perguntando.' },
  { value: 'all', label: 'Liberar tudo', desc: 'Edições e comandos passam sem perguntar.' },
];
export const levelLabel = (l: ApprovalLevel) => LEVELS.find((x) => x.value === l)?.label ?? l;

export function ConfirmAll({ scope, hardStops, onCancel, onConfirm, busy }: { scope: string; hardStops: boolean; onCancel: () => void; onConfirm: () => void; busy?: boolean }) {
  return (
    <Sheet title="Liberar tudo?" onClose={onCancel} footer={<div className="approval-actions"><button className="btn" onClick={onCancel}>Voltar</button><button className="btn danger" disabled={busy} onClick={onConfirm}>{busy ? 'Aplicando…' : 'Sim, liberar tudo'}</button></div>}>
      <div className="form">
        <p><strong>{scope}</strong>: a IA poderá editar arquivos e rodar comandos sem perguntar.</p>
        {hardStops ? <p className="hint">Ações catastróficas (formatar disco, apagar pastas raiz, push forçado e similares) ainda pedem a sua decisão.</p>
          : <p className="form-err">As proteções contra ações catastróficas estão desligadas: nada será perguntado, nem apagar pastas inteiras.</p>}
        <p className="hint">Você pode voltar para Perguntar a qualquer momento.</p>
      </div>
    </Sheet>
  );
}

/** Folha para escolher o nível de uma sessão. */
export function SessionLevelSheet({ sessionId, current, override, hardStops, onClose }: { sessionId: string; current: ApprovalLevel; override: ApprovalLevel | null; hardStops: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [pendingAll, setPendingAll] = useState(false);
  const m = useMutation({
    mutationFn: (b: { approval: ApprovalLevel | null; confirmAll?: boolean }) => api.patchSession(sessionId, b),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['session', sessionId] }); qc.invalidateQueries({ queryKey: ['sessions'] }); onClose(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const pick = (v: ApprovalLevel | null) => (v === 'all' ? setPendingAll(true) : m.mutate({ approval: v }));
  if (pendingAll) return <ConfirmAll scope="Nesta conversa" hardStops={hardStops} busy={m.isPending} onCancel={() => setPendingAll(false)} onConfirm={() => m.mutate({ approval: 'all', confirmAll: true })} />;
  return (
    <Sheet title="Aprovação nesta conversa" onClose={onClose}>
      <div className="form">
        <p className="hint">Vale só para esta conversa. Agora: {levelLabel(current)}{override ? ' (definido aqui)' : ' (herdado dos Ajustes)'}.</p>
        <div className="levels">
          {LEVELS.map((l) => <button key={l.value} className={'level' + (override === l.value ? ' on' : '')} onClick={() => pick(l.value)} disabled={m.isPending}><b>{l.label}</b><span>{l.desc}</span></button>)}
          {override && <button className="level" onClick={() => pick(null)} disabled={m.isPending}><b>Usar o padrão dos Ajustes</b><span>Remove a escolha desta conversa.</span></button>}
        </div>
      </div>
    </Sheet>
  );
}
