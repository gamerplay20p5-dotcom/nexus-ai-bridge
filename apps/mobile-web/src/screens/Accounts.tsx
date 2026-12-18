import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountLoginState, AccountProfile, ProviderId, QuotaSnapshot } from '@nexus/contracts';
import { PROVIDERS } from '@nexus/contracts';
import { api, ApiError } from '../api';
import { accountLogin, toast } from '../hub';
import { Chip, Icon, Meter, ProviderMark, PROVIDER_LABEL, Sheet, Spinner, timeAgo, useNow } from '../ui';

export const useAccounts = () => useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 20_000 });
export const useQuotas = () => useQuery({ queryKey: ['quotas'], queryFn: () => api.quotas(), refetchInterval: 60_000 });

export const quotaFor = (qs: QuotaSnapshot[] | undefined, a: { provider: ProviderId; id: string; isDefault?: boolean }) =>
  qs?.find((q) => q.provider === a.provider && (q.profileId ? q.profileId === a.id : !!a.isDefault || a.id === 'default'));
export const accountName = (a: AccountProfile) => (a.isDefault ? `${a.label} (padrão)` : a.label);

/** Seletor de conta; só aparece quando o provedor tem mais de uma. */
export function AccountSelect({ provider, value, onChange }: { provider: ProviderId; value: string | null | undefined; onChange: (id: string | null) => void }) {
  const accs = useAccounts().data?.filter((a) => a.provider === provider) ?? [];
  if (accs.length < 2) return null;
  const def = accs.find((a) => a.isDefault);
  return (
    <label className="optsel"><span>Conta</span>
      <select aria-label={`Conta do ${PROVIDER_LABEL[provider]}`} value={value ?? def?.id ?? ''} onChange={(e) => onChange(e.target.value === def?.id ? null : e.target.value)}>
        {accs.map((a) => <option key={a.id} value={a.id} disabled={a.loggedIn === false}>{accountName(a)}{a.plan ? ` · ${a.plan}` : ''}{a.loggedIn === false ? ' (sem login)' : ''}</option>)}
      </select>
    </label>
  );
}

// ---------- login por dispositivo ----------
function LoginSheet({ account, onClose }: { account: AccountProfile; onClose: () => void }) {
  const qc = useQueryClient();
  const live = accountLogin.use((s) => s[account.id]);
  const [local, setLocal] = useState<AccountLoginState | null>(null);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const now = useNow(1000);
  const st = live ?? local;
  const start = async () => {
    setErr(''); setLocal({ state: 'idle' });
    try { setLocal(await api.loginStart(account.id)); } catch (e) { setErr((e as Error).message); setLocal(null); }
  };
  useEffect(() => { void start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // plano B: consulta o estado se o evento do WebSocket não chegar
  useEffect(() => {
    if (st?.state !== 'pending') return;
    const t = setInterval(async () => { try { const s = await api.loginGet(account.id); setLocal(s); if (s.state === 'completed') qc.invalidateQueries({ queryKey: ['accounts'] }); } catch { /* segue */ } }, 3000);
    return () => clearInterval(t);
  }, [st?.state, account.id, qc]);
  const cancel = async () => { try { await api.loginCancel(account.id); } catch { /* ignora */ } onClose(); };
  const copy = async () => { try { await navigator.clipboard.writeText((st as { userCode: string }).userCode); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* sem permissão */ } };
  const left = st?.state === 'pending' ? Math.max(0, Math.round((st.expiresAt - now) / 1000)) : 0;
  return (
    <Sheet title={`Entrar: ${account.label}`} onClose={st?.state === 'pending' ? cancel : onClose} footer={st?.state === 'pending' ? <button className="btn block" onClick={cancel}>Cancelar login</button> : st?.state === 'completed' ? <button className="btn primary block" onClick={onClose}>Concluir</button> : undefined}>
      <div className="form">
        {!st && !err && <Spinner label="Iniciando login" />}
        {err && <><p className="form-err" role="alert">{err}</p><button className="btn" onClick={start}>Tentar de novo</button></>}
        {st?.state === 'idle' && <Spinner label="Pedindo o código ao provedor" />}
        {st?.state === 'pending' && (
          <>
            <ol className="steps">
              <li>Abra o link do provedor neste ou em outro aparelho.</li>
              <li>Entre com a conta paga que você quer usar como <b>{account.label}</b>.</li>
              <li>Digite o código abaixo.</li>
            </ol>
            <div className="usercode" aria-label="Código de login">{st.userCode}</div>
            <div className="approval-actions">
              <button className="btn" onClick={copy}><Icon name={copied ? 'check' : 'copy'} size={18} />{copied ? 'Copiado' : 'Copiar código'}</button>
              <a className="btn primary" href={st.verificationUrl} target="_blank" rel="noopener noreferrer"><Icon name="link" size={18} />Abrir link</a>
            </div>
            <p className="hint" role="status"><span className="spin sm" /> Aguardando você concluir no navegador. O código expira em {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}. O Nexus não vê a sua senha nem o token.</p>
          </>
        )}
        {st?.state === 'completed' && <p role="status"><Chip tone="ok">Conta conectada</Chip> {account.label} já pode ser escolhida em novas conversas.</p>}
        {st?.state === 'failed' && <><p className="form-err" role="alert">{st.error}</p><button className="btn primary" onClick={start}>Tentar de novo</button></>}
        {st?.state === 'canceled' && <><p className="hint">Login cancelado.</p><button className="btn primary" onClick={start}>Gerar novo código</button></>}
      </div>
    </Sheet>
  );
}

// ---------- seção em Ajustes ----------
export function AccountsSection() {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const quotas = useQuotas();
  const now = useNow(30_000);
  const [login, setLogin] = useState<AccountProfile | null>(null);
  const [adding, setAdding] = useState<ProviderId | null>(null);
  const [label, setLabel] = useState('');
  const [unsupported, setUnsupported] = useState<Partial<Record<ProviderId, string>>>({});
  const refresh = () => qc.invalidateQueries({ queryKey: ['accounts'] });
  const create = useMutation({
    mutationFn: (b: { provider: ProviderId; label: string }) => api.createAccount(b),
    onSuccess: (a) => { setAdding(null); setLabel(''); refresh(); setLogin(a); },
    onError: (e, v) => {
      if (e instanceof ApiError && (e.status === 400 || e.status === 501 || e.status === 409 || e.code === 'unsupported')) setUnsupported((u) => ({ ...u, [v.provider]: e.message }));
      else toast((e as Error).message, 'error');
      setAdding(null);
    },
  });
  const act = (fn: () => Promise<unknown>, ok: string) => async () => { try { await fn(); toast(ok, 'ok'); refresh(); qc.invalidateQueries({ queryKey: ['quotas'] }); } catch (e) { toast((e as Error).message, 'error'); } };

  return (
    <section className="card"><h2>Contas</h2>
      <p className="hint">Cada conta tem login, histórico e cota próprios. A troca de conta é sempre uma escolha sua, por conversa. O Nexus nunca alterna sozinho para driblar limite.</p>
      {accounts.isPending ? <Spinner /> : accounts.isError ? <p className="form-err">{(accounts.error as Error).message}</p> : PROVIDERS.map((p) => {
        const list = accounts.data.filter((a) => a.provider === p);
        return (
          <div key={p} className={`acc-group p-${p}`}>
            <div className="acc-h"><ProviderMark provider={p} size={26} /><b>{PROVIDER_LABEL[p]}</b>
              {!unsupported[p] && <button className="btn sm" onClick={() => { setAdding(p); setLabel(''); }}><Icon name="plus" size={16} />Adicionar conta</button>}</div>
            {unsupported[p] && <p className="hint">{unsupported[p]}</p>}
            {list.length === 0 && <p className="hint">Nenhuma conta listada.</p>}
            {list.map((a) => {
              const q = quotaFor(quotas.data, a);
              return (
                <div key={a.id} className="acc">
                  <div className="acc-top">
                    <div className="row-main"><span className="row-title">{a.label}{a.isDefault && <Chip>Padrão</Chip>}</span><span className="row-sub">{[a.plan, a.email].filter(Boolean).join(' · ') || 'Plano não informado'}</span>{a.duplicateOf && <span className="form-err" role="alert">Mesmo login que “{a.duplicateOf}”: os limites aparecem iguais. Entre com a outra conta aqui (Entrar de novo).</span>}</div>
                    <Chip tone={a.loggedIn === true ? 'ok' : a.loggedIn === false ? 'warn' : 'neutral'}>{a.loggedIn === true ? 'Conectada' : a.loggedIn === false ? 'Sem login' : 'Desconhecido'}</Chip>
                  </div>
                  {q && q.source !== 'unknown' && q.windows.length > 0
                    ? <>{q.windows.map((w) => <Meter key={w.label} label={w.label} value={w.usedPercent} />)}<p className="hint">{q.source === 'provider' ? 'Confirmada pelo provedor' : 'Estimativa local'} · medido {timeAgo(q.measuredAt, now)}</p></>
                    : <p className="hint">Cota desconhecida{q?.note ? `: ${q.note}` : ''}. Nenhum número é estimado.</p>}
                  <div className="acc-actions">
                    <button className="btn sm" onClick={() => setLogin(a)}>{a.loggedIn === true ? 'Entrar de novo' : 'Entrar'}</button>
                    {a.loggedIn === true && <button className="btn sm" onClick={() => { if (confirm(`Sair da conta ${a.label}? O histórico local fica guardado.`)) void act(() => api.logout(a.id), 'Saiu da conta.')(); }}>Sair</button>}
                    <button className="btn sm" onClick={() => { const t = prompt('Novo nome da conta', a.label); if (t?.trim()) void act(() => api.patchAccount(a.id, { label: t.trim() }), 'Conta renomeada.')(); }}>Renomear</button>
                    {!a.isDefault && <button className="btn sm danger" onClick={() => { if (confirm(`Remover ${a.label} do Nexus? A conta no provedor não é apagada.`)) void act(() => api.delAccount(a.id), 'Conta removida do Nexus.')(); }}>Remover</button>}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
      {adding && (
        <Sheet title={`Adicionar conta do ${PROVIDER_LABEL[adding]}`} onClose={() => setAdding(null)} footer={<button className="btn primary block" disabled={!label.trim() || create.isPending} onClick={() => create.mutate({ provider: adding, label: label.trim() })}>{create.isPending ? 'Criando…' : 'Criar e entrar'}</button>}>
          <label className="field"><span>Rótulo da conta</span><input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} placeholder="Ex.: Codex trabalho" autoFocus /></label>
          <p className="hint">Em seguida você recebe um código e um link para entrar nessa conta pelo fluxo oficial do provedor.</p>
        </Sheet>
      )}
      {login && <LoginSheet account={login} onClose={() => { setLogin(null); refresh(); }} />}
    </section>
  );
}

/** Quando bate o limite de uso: mostra as outras contas e oferece continuar manualmente numa delas. */
export function RateLimitCard({ provider, currentProfileId, onContinue }: { provider: ProviderId; currentProfileId?: string; onContinue: (a: AccountProfile) => void }) {
  const accounts = useAccounts();
  const quotas = useQuotas();
  const now = useNow(60_000);
  const others = (accounts.data ?? []).filter((a) => a.provider === provider && a.id !== (currentProfileId ?? accounts.data?.find((x) => x.provider === provider && x.isDefault)?.id));
  return (
    <div className="gate warn ratelimit" role="alert">
      <strong>Limite de uso atingido nesta conta</strong>
      <p>O provedor recusou novas mensagens. Você escolhe o que fazer: esperar a janela renovar ou continuar em outra conta. O Nexus nunca troca de conta sozinho.</p>
      {others.length === 0 ? <p className="hint">Não há outra conta do {PROVIDER_LABEL[provider]} cadastrada. Adicione uma em Ajustes, Contas.</p> : others.map((a) => {
        const q = quotaFor(quotas.data, a);
        const used = q?.windows.map((w) => w.usedPercent).filter((x): x is number => x != null) ?? [];
        return (
          <div key={a.id} className="acc">
            <div className="acc-top"><div className="row-main"><span className="row-title">{accountName(a)}</span><span className="row-sub">{q && q.source !== 'unknown' && used.length ? `${Math.round(Math.max(...used))}% usado · ${q.source === 'provider' ? 'confirmada pelo provedor' : 'estimativa local'} · ${timeAgo(q.measuredAt, now)}` : 'cota desconhecida'}</span></div>
              <button className="btn sm primary" disabled={a.loggedIn === false} onClick={() => onContinue(a)}>Continuar com {a.label}</button></div>
          </div>
        );
      })}
      <p className="hint">Continuar cria uma conversa nova na outra conta, com um resumo curto do contexto. Não é a mesma conversa.</p>
    </div>
  );
}
