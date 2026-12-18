import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApprovalLevel, ProviderId, QuotaSnapshot, RoomParticipant, RoomSettings, RoomState, RoomStyle, RoomSummary, RoomUsage } from '@nexus/contracts';
import { CONTACTS, DEFAULT_ROOM_SETTINGS, PROVIDERS } from '@nexus/contracts';
import { participantFor } from '../contacts';
import { api } from '../api';
import { hub, roomsLive, sendRoomMessage, toast } from '../hub';
import { uuid } from '../store';
import { Chip, Empty, ErrorNote, Icon, nav, ProviderMark, PROVIDER_LABEL, Seg, Sheet, Spinner, Switch, timeAgo, useNow, type Tone } from '../ui';
import { Markdown } from '../markdown';
import { ApprovalCard, ConfirmAll, LEVELS, useApprovals, usePolicy, useProjects } from './shared';
import { AccountSelect, accountName, quotaFor, useAccounts, useQuotas } from './Accounts';

export const ROOM_STATE: Record<RoomState, [string, Tone]> = {
  idle: ['Aguardando', 'neutral'], running: ['Em andamento', 'ok'], paused: ['Pausada', 'info'],
  waiting_approval: ['Aguarda aprovação', 'warn'], stopped: ['Parada', 'neutral'], limit_reached: ['Limite atingido', 'warn'],
};
const STYLES: { value: RoomStyle; label: string; desc: string }[] = [
  { value: 'debate', label: 'Debate', desc: 'Todos respondem em ordem e depois replicam, vendo o que os outros disseram.' },
  { value: 'parallel', label: 'Paralelo', desc: 'Todos respondem ao mesmo tempo, sem réplicas. Só leitura.' },
  { value: 'roundrobin', label: 'Um por vez', desc: 'Cada IA responde uma vez, na ordem.' },
  { value: 'free', label: 'Livre', desc: 'Quem foi citado com @ fala em seguida; sem citação, fala quem falou menos.' },
];
type Draft = Partial<RoomParticipant> & { key: string; provider: ProviderId };
const SHORT: Record<ProviderId, string> = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity' }; // o host exige nomes sem espaços
const cleanName = (n: string) => n.replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_.-]/gu, '').slice(0, 30);
const dp = (provider: ProviderId, o: Partial<Draft> = {}): Draft => ({ key: uuid(), provider, name: SHORT[provider], canWrite: false, enabled: true, ...o });
const PRESETS: { label: string; build: () => { participants: Draft[]; settings: Partial<RoomSettings> } }[] = [
  { label: 'Debate com 3 IAs', build: () => ({ participants: [dp('codex', { role: 'pragmático' }), dp('claude', { role: 'crítico' }), dp('antigravity', { role: 'pesquisador' })], settings: { style: 'debate' } }) },
  { label: 'Arquiteto + Implementador + Revisor', build: () => ({ participants: [dp('claude', { name: 'Arquiteto', role: 'desenha a solução' }), dp('codex', { name: 'Implementador', role: 'escreve o código', canWrite: true }), dp('antigravity', { name: 'Revisor', role: 'revisa e aponta riscos' })], settings: { style: 'roundrobin' } }) },
  { label: 'Segunda opinião (2 IAs)', build: () => ({ participants: [dp('codex'), dp('claude')], settings: { style: 'debate' } }) },
];

export function quotaLine(q?: QuotaSnapshot): string {
  if (!q || q.source === 'unknown' || q.windows.length === 0) return 'cota desconhecida';
  const used = q.windows.map((w) => w.usedPercent).filter((x): x is number => x != null);
  if (!used.length) return 'sem percentual informado';
  return `${Math.round(Math.max(...used))}% usado, ${q.source === 'provider' ? 'confirmada pelo provedor' : 'estimativa local'}, ${timeAgo(q.measuredAt)}`;
}
const fmtElapsed = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const mentionName = (n: string) => n;
// o host envia o motivo técnico (ex.: "maxTotalTurns (2)"); mostramos em português
export function friendlyLimit(reason: string): string {
  const n = /\((\d+)\)/.exec(reason)?.[1];
  if (/maxTotalTurns/i.test(reason)) return `Máximo de ${n ?? ''} turnos por mensagem atingido`.replace('  ', ' ');
  if (/maxRounds/i.test(reason)) return `Máximo de ${n ?? ''} rodadas atingido`.replace('  ', ' ');
  if (/maxTurns/i.test(reason)) return `Limite de turnos de um participante atingido${n ? ` (${n})` : ''}`;
  if (/timeout/i.test(reason)) return 'O tempo máximo de um turno acabou';
  return reason;
}

export function PChip({ p, on, onClick }: { p: { provider: ProviderId; name: string }; on?: boolean; onClick?: () => void }) {
  const c = <><i className="pdot" />{p.name}</>;
  return onClick
    ? <button type="button" aria-pressed={on} className={`pchip p-${p.provider}` + (on ? ' on' : '')} onClick={onClick}>{c}</button>
    : <span className={`pchip p-${p.provider}`}>{c}</span>;
}

// ---------- lista ----------
export function RoomsList({ activeId }: { activeId?: string }) {
  const rooms = useQuery({ queryKey: ['rooms'], queryFn: api.rooms, refetchInterval: 20_000 });
  const [creating, setCreating] = useState(false);
  const now = useNow(30_000);
  return (
    <div className="pane inner">
      <div className="filters"><button className="btn primary block" onClick={() => setCreating(true)}><Icon name="plus" size={18} />Nova sala</button></div>
      <div className="scroll">
        {rooms.isPending ? <Spinner /> : rooms.isError ? <ErrorNote error={rooms.error} retry={() => rooms.refetch()} /> : rooms.data.length === 0 ? (
          <Empty title="Nenhuma sala ainda" action={<button className="btn primary" onClick={() => setCreating(true)}>Criar uma sala</button>}>Uma sala junta Codex, Claude Code e Antigravity na mesma conversa para debater com você.</Empty>
        ) : (
          <ul className="rows">{[...rooms.data].sort((a, b) => b.updatedAt - a.updatedAt).map((r) => {
            const [label, tone] = ROOM_STATE[r.state] ?? ['', 'neutral'];
            return (
              <li key={r.id}><a href={`#/rooms/${encodeURIComponent(r.id)}`} className={'row room-row' + (r.id === activeId ? ' active' : '')} aria-current={r.id === activeId ? 'page' : undefined}>
                <div className="row-main">
                  <div className="row-top"><span className="row-title">{r.title}</span><time>{timeAgo(r.updatedAt, now)}</time></div>
                  <div className="pchips">{r.participants.filter((p) => p.enabled).map((p) => <PChip key={p.id} p={p} />)}</div>
                  <div className="row-sub">{r.lastMessagePreview || 'Sem falas ainda'}</div>
                  <div className="row-meta"><Chip tone={tone} dot={r.state === 'running'}>{label}</Chip><span className="meta-proj">{r.usage.turns} {r.usage.turns === 1 ? 'turno' : 'turnos'}{r.settings.maxTotalTurns != null ? ` de ${r.settings.maxTotalTurns}` : ''}</span>{r.settings.approval === 'all' && <Chip tone="warn">Liberar tudo</Chip>}</div>
                </div></a></li>
            );
          })}</ul>
        )}
      </div>
      {creating && <NewRoom onClose={() => setCreating(false)} />}
    </div>
  );
}

// ---------- formulário (Nova sala e Participantes e limites) ----------
function NumField({ label, value, onChange, min = 1, max, step = 1, suffix }: { label: string; value: number; onChange: (n: number) => void; min?: number; max?: number; step?: number; suffix?: string }) {
  return <label className="field num"><span>{label}{suffix ? ` (${suffix})` : ''}</span><input type="number" inputMode="numeric" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Math.min(max ?? Infinity, Math.max(min, Number(e.target.value) || min)))} /></label>;
}

/** Campo de limite opcional: desligado = "Sem limite" (null). Só mostra o número quando o usuário decide limitar. */
function LimitField({ label, value, onChange, def, min = 1, max, step = 1, suffix }: { label: string; value: number | null | undefined; onChange: (n: number | null) => void; def: number; min?: number; max?: number; step?: number; suffix?: string }) {
  const on = value != null;
  return (
    <div className="limit">
      <div className="kv"><span>{label}</span><span className="limit-r"><span className="hint">{on ? 'Limitado' : 'Sem limite'}</span><Switch label={`Limitar: ${label}`} checked={on} onChange={(v) => onChange(v ? def : null)} /></span></div>
      {on && <NumField label={label} value={value} min={min} max={max} step={step} suffix={suffix} onChange={(n) => onChange(n)} />}
    </div>
  );
}

function ParticipantCard({ d, onChange, onRemove, usage, settings, defaultOpen }: { d: Draft; onChange: (d: Draft) => void; onRemove?: () => void; usage?: RoomUsage; settings: RoomSettings; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const opts = useQuery({ queryKey: ['options', d.provider], queryFn: () => api.options(d.provider), staleTime: 60_000 });
  const sel = (cat: 'model' | 'effort' | 'mode') => {
    const o = opts.data?.find((x) => x.category === cat);
    if (!o) return null;
    return <label className="optsel"><span>{o.name}</span><select aria-label={`${o.name} de ${d.name}`} value={d[cat] ?? ''} onChange={(e) => onChange({ ...d, [cat]: e.target.value || undefined })}><option value="">Padrão do provedor</option>{o.options.map((x) => <option key={x.value} value={x.value}>{x.name}</option>)}</select></label>;
  };
  const turns = d.id && usage ? usage.turnsByParticipant[d.id] ?? 0 : null;
  const cap: number | null = d.maxTurns ?? settings.maxTotalTurns ?? null;
  return (
    <div className={`pcard p-${d.provider}` + (d.enabled === false ? ' off' : '')}>
      <div className="pcard-h">
        <button type="button" className="pcard-t" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ProviderMark provider={d.provider} size={30} />
          <span className="row-main"><span className="row-title">{d.name || PROVIDER_LABEL[d.provider]}</span><span className="row-sub">{PROVIDER_LABEL[d.provider]}{d.role ? ` · ${d.role}` : ''}{d.canWrite ? ' · pode escrever' : ''}</span></span>
          <Icon name="down" size={16} className={'chev' + (open ? ' open' : '')} />
        </button>
        {onRemove && <button type="button" className="icon-btn" aria-label={`Remover ${d.name}`} onClick={onRemove}><Icon name="trash" size={18} /></button>}
      </div>
      {turns !== null && cap === null && <p className="pturns">{turns} {turns === 1 ? 'turno' : 'turnos'} nesta mensagem</p>}
      {turns !== null && cap !== null && <div className="meter pu"><div className="meter-h"><span>Turnos</span><b>{turns}/{cap}</b></div><div className={'meter-bar t-' + (turns >= cap ? 'bad' : turns >= cap - 1 ? 'warn' : 'ok')}><i style={{ width: `${Math.min(100, (turns / Math.max(1, cap)) * 100)}%` }} /></div></div>}
      {open && (
        <div className="form pcard-b">
          <div className="field"><span>Inteligência</span><Seg<ProviderId> label="Provedor" value={d.provider} onChange={(p) => onChange({ ...d, provider: p, model: undefined, effort: undefined, mode: undefined, name: d.name === SHORT[d.provider] ? SHORT[p] : d.name })} options={PROVIDERS.map((p) => ({ value: p, label: PROVIDER_LABEL[p] }))} /></div>
          <label className="field"><span>Nome na sala</span><input value={d.name ?? ''} maxLength={30} autoCapitalize="off" onChange={(e) => onChange({ ...d, name: cleanName(e.target.value) })} /><small className="hint">Sem espaços. É assim que a IA é citada com @.</small></label>
          {sel('model')}{sel('effort')}{sel('mode')}
          <label className="field"><span>Papel ou persona (curto)</span><input value={d.role ?? ''} maxLength={80} placeholder="Ex.: crítico de segurança" onChange={(e) => onChange({ ...d, role: e.target.value || undefined })} /></label>
          <div className="kv"><span>Pode escrever no projeto</span><Switch label={`${d.name} pode escrever`} checked={!!d.canWrite} onChange={(v) => onChange({ ...d, canWrite: v })} /></div>
          {d.canWrite && <p className="hint warn-t">Só um participante escreve por vez, e cada escrita passa pelo nível de aprovação da sala.</p>}
          {d.id && <div className="kv"><span>Participando</span><Switch label={`${d.name} participa`} checked={d.enabled !== false} onChange={(v) => onChange({ ...d, enabled: v })} /></div>}
          <AccountSelect provider={d.provider} value={d.profileId} onChange={(v) => onChange({ ...d, profileId: v })} />
          <LimitField label="Limite de turnos desta IA" value={d.maxTurns} def={6} max={200} onChange={(n) => onChange({ ...d, maxTurns: n })} />
        </div>
      )}
    </div>
  );
}

function RoomConfigForm({ participants, setParticipants, settings, setSettings, usage }: { participants: Draft[]; setParticipants: (p: Draft[]) => void; settings: RoomSettings; setSettings: (s: RoomSettings) => void; usage?: RoomUsage }) {
  const quotas = useQuotas();
  const accounts = useAccounts();
  const [confirmAll, setConfirmAll] = useState(false);
  const set = <K extends keyof RoomSettings>(k: K, v: RoomSettings[K]) => setSettings({ ...settings, [k]: v });
    return (
    <div className="form">
      <section className="field"><span>Participantes ({participants.length}/6)</span>
        {participants.map((p, i) => <ParticipantCard key={p.key} d={p} usage={usage} settings={settings} defaultOpen={!p.id && participants.length === 1} onChange={(n) => setParticipants(participants.map((x, j) => (j === i ? n : x)))} onRemove={participants.length > 1 ? () => setParticipants(participants.filter((_, j) => j !== i)) : undefined} />)}
        {participants.length < 6 && <div className="add-ia">{CONTACTS.map((c) => <button key={c.id} type="button" className={`btn sm p-${c.provider}`} onClick={() => { const base = participantFor(c); setParticipants([...participants, dp(c.provider, { ...base, name: participants.some((x) => x.name === c.name) ? `${c.name}-${participants.length + 1}` : c.name })]); }}><Icon name="plus" size={16} />{c.name}<small> {c.title}</small></button>)}</div>}
      </section>
      <section className="field"><span>Estilo da conversa</span>
        <div className="levels">{STYLES.map((s) => <button type="button" key={s.value} className={'level' + (settings.style === s.value ? ' on' : '')} aria-pressed={settings.style === s.value} onClick={() => set('style', s.value)}><b>{s.label}</b><span>{s.desc}</span></button>)}</div>
      </section>
      <section className="field"><span>Duração da conversa</span>
        <p className="hint">Por padrão a sala não tem limite de rodadas, turnos nem tamanho. Os limites reais são os dos seus planos: a sala pausa sozinha perto do fim da cota (veja abaixo). Defina um limite só se quiser.</p>
        <LimitField label="Rodadas por mensagem sua" value={settings.maxRounds} def={3} max={50} onChange={(n) => set('maxRounds', n)} />
        <LimitField label="Turnos no total" value={settings.maxTotalTurns} def={9} max={500} onChange={(n) => set('maxTotalTurns', n)} />
        <LimitField label="Tamanho de cada fala" value={settings.maxCharsPerTurn} def={4000} min={200} max={100000} step={100} suffix="caracteres" onChange={(n) => set('maxCharsPerTurn', n)} />
        <NumField label="Vigia de travamento: pausa se um turno ficar sem progresso por" value={Math.round(settings.turnTimeoutMs / 60000)} max={240} onChange={(n) => set('turnTimeoutMs', n * 60000)} suffix="min" />
        <div className="kv"><span>Parar no consenso</span><Switch label="Parar no consenso" checked={settings.stopOnConsensus} onChange={(v) => set('stopOnConsensus', v)} /></div>
        <div className="kv"><span>Pausar entre rodadas</span><Switch label="Pausar entre rodadas" checked={settings.pauseBetweenRounds} onChange={(v) => set('pauseBetweenRounds', v)} /></div>
      </section>
      <section className="field"><span>Proteção de cota</span>
        <NumField label="Pausar a sala quando uma conta chegar a" value={settings.pauseAtQuotaPercent} min={1} max={100} onChange={(n) => set('pauseAtQuotaPercent', n)} suffix="% da cota" />
        <ul className="quota-lines">{participants.filter((p, i, arr) => arr.findIndex((x) => x.provider === p.provider && (x.profileId ?? null) === (p.profileId ?? null)) === i).map((p) => {
          const acc = (accounts.data ?? []).find((a) => a.provider === p.provider && (p.profileId ? a.id === p.profileId : a.isDefault));
          const q = acc ? quotaFor(quotas.data, acc) : quotas.data?.find((x) => x.provider === p.provider);
          return <li key={p.provider + (p.profileId ?? '')} className={`p-${p.provider}`}><b>{acc ? `${PROVIDER_LABEL[p.provider]}, ${accountName(acc)}` : PROVIDER_LABEL[p.provider]}</b>: {quotas.isPending ? 'consultando…' : quotaLine(q)}</li>;
        })}</ul>
        <p className="hint">Conta sem cota confiável não é bloqueada, só avisada. Nenhum número é inventado.</p>
      </section>
      <label className="field"><span>Quem escreve a síntese final (opcional)</span>
        <select value={settings.synthesizerId ?? ''} onChange={(e) => set('synthesizerId', e.target.value || null)} disabled={participants.some((p) => !p.id)}>
          <option value="">Ninguém</option>{participants.filter((p) => p.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {participants.some((p) => !p.id) && <small className="hint">Disponível depois que a sala for criada.</small>}
      </label>
      <label className="field"><span>Aprovações nesta sala</span>
        <select value={settings.approval ?? ''} onChange={(e) => (e.target.value === 'all' ? setConfirmAll(true) : set('approval', (e.target.value || null) as ApprovalLevel | null))}>
          <option value="">Herdar dos Ajustes</option>{LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
        </select>
        {settings.approval === 'all' && <small className="hint warn-t">Liberar tudo: as IAs editam e rodam comandos sem perguntar. Ações catastróficas ainda pedem decisão.</small>}
      </label>
      {confirmAll && <ConfirmAll scope="Nesta sala" hardStops={true} onCancel={() => setConfirmAll(false)} onConfirm={() => { set('approval', 'all'); setConfirmAll(false); }} />}
    </div>
  );
}

const toBody = (d: Draft) => { const { key: _k, ...rest } = d; return rest; };

function NewRoom({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const projects = useProjects();
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState('');
  const [participants, setParticipants] = useState<Draft[]>(() => PRESETS[0].build().participants);
  const [settings, setSettings] = useState<RoomSettings>({ ...DEFAULT_ROOM_SETTINGS, ...PRESETS[0].build().settings });
  useEffect(() => { if (!projectId && projects.data?.[0]) setProjectId(projects.data[0].id); }, [projects.data, projectId]);
  const create = useMutation({
    mutationFn: () => api.createRoom({ title: title.trim() || 'Nova sala', projectId, participants: participants.map(toBody), settings, confirmAll: settings.approval === 'all' ? true : undefined }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['rooms'] }); onClose(); nav(`/rooms/${encodeURIComponent(r.id)}`); },
  });
  const preset = (i: number) => { const p = PRESETS[i].build(); setParticipants(p.participants); setSettings({ ...DEFAULT_ROOM_SETTINGS, ...p.settings }); };
  return (
    <Sheet title="Nova sala" onClose={onClose} footer={<button className="btn primary block" disabled={!projectId || participants.length === 0 || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Criando…' : 'Criar sala'}</button>}>
      <div className="form">
        <div className="field"><span>Começar por uma predefinição</span><div className="preset-row">{PRESETS.map((p, i) => <button type="button" key={p.label} className="fchip" onClick={() => preset(i)}>{p.label}</button>)}</div></div>
        <label className="field"><span>Título</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Ex.: Arquitetura do carrinho" /></label>
        <label className="field"><span>Projeto</span><select value={projectId} onChange={(e) => setProjectId(e.target.value)}>{projects.data?.length === 0 && <option value="">Adicione um projeto primeiro</option>}{projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <RoomConfigForm participants={participants} setParticipants={setParticipants} settings={settings} setSettings={setSettings} />
        {create.isError && <p className="form-err" role="alert">{(create.error as Error).message}</p>}
      </div>
    </Sheet>
  );
}

// ---------- folha: participantes e limites ----------
function ParticipantsSheet({ room, onClose }: { room: RoomSummary; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(room.title);
  const [participants, setParticipants] = useState<Draft[]>(() => room.participants.map((p) => ({ ...p, key: p.id })));
  const [settings, setSettings] = useState<RoomSettings>(room.settings);
  const save = useMutation({
    mutationFn: () => api.patchRoom(room.id, { title, participants: participants.map(toBody), settings, confirmAll: settings.approval === 'all' ? true : undefined }),
    onSuccess: (r) => { qc.setQueryData(['room', room.id], (o: unknown) => (o ? { ...(o as object), ...r } : o)); qc.invalidateQueries({ queryKey: ['rooms'] }); toast('Vale a partir do próximo turno.', 'ok'); onClose(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  return (
    <Sheet title="Participantes e limites" onClose={onClose} footer={<button className="btn primary block" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Salvando…' : 'Salvar alterações'}</button>}>
      <div className="form">
        <div className="card">
          {room.settings.maxTotalTurns != null && <div className="meter"><div className="meter-h"><span>Turnos desta mensagem</span><b>{room.usage.turns}/{room.settings.maxTotalTurns}</b></div><div className={'meter-bar t-' + (room.usage.turns >= room.settings.maxTotalTurns ? 'bad' : 'ok')}><i style={{ width: `${Math.min(100, (room.usage.turns / Math.max(1, room.settings.maxTotalTurns)) * 100)}%` }} /></div></div>}
          <p className="hint">Rodada {room.usage.rounds}{room.settings.maxRounds != null ? `/${room.settings.maxRounds}` : ''} · {room.usage.turns} {room.usage.turns === 1 ? 'turno' : 'turnos'} · {fmtElapsed(room.usage.elapsedMs)} de conversa</p>
        </div>
        <label className="field"><span>Título</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} /></label>
        <RoomConfigForm participants={participants} setParticipants={setParticipants} settings={settings} setSettings={setSettings} usage={room.usage} />
      </div>
    </Sheet>
  );
}

// ---------- tela da sala ----------
export function RoomView({ id, onBack }: { id: string; onBack?: () => void }) {
  const qc = useQueryClient();
  const room = useQuery({ queryKey: ['room', id], queryFn: () => api.room(id) });
  const live = roomsLive.use((s) => s[id]);
  const approvals = useApprovals();
  const policy = usePolicy();
  const [sheet, setSheet] = useState(false);
  useEffect(() => { hub.subscribeRoom(id); return () => hub.unsubscribeRoom(id); }, [id]);
  const r = room.data;
  const running = r?.state === 'running' || r?.state === 'waiting_approval';
  const now = useNow(1000);
  const ctl = useMutation({ mutationFn: (a: 'pause' | 'resume' | 'stop' | 'next') => api.roomCtl(id, a), onError: (e) => toast((e as Error).message, 'error') });
  const extend = useMutation({
    mutationFn: () => api.patchRoom(id, { settings: { ...(r?.settings.maxTotalTurns != null ? { maxTotalTurns: r.settings.maxTotalTurns + 6 } : {}), ...(r?.settings.maxRounds != null ? { maxRounds: r.settings.maxRounds + 2 } : {}) } }),
    onSuccess: (x) => { qc.setQueryData(['room', id], (o: unknown) => (o ? { ...(o as object), ...x } : o)); toast('Limites que você definiu foram ampliados.', 'ok'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const byId = new Map((r?.participants ?? []).map((p) => [p.id, p]));
  const msgs = useMemo(() => {
    const map = new Map((r?.messages ?? []).map((m) => [m.id, m]));
    for (const i of live?.items ?? []) if (i.k === 'msg') map.set(i.id, i.message);
    return [...map.values()].sort((a, b) => a.seq - b.seq);
  }, [r?.messages, live?.items]);
  const tail = (live?.items ?? []).filter((i) => i.k !== 'msg');

  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [msgs, live?.items, approvals.data?.length, room.data?.state]);
  useEffect(() => { stick.current = true; }, [id]);

  const myApprovals = (approvals.data ?? []).filter((a) => a.roomId === id);
  // O contrato ainda não define o estado de estagnação: heurística (sala pausada + aviso do host citando repetição/estagnação)
  const stagnated = r?.state === 'paused' && [...msgs].reverse().slice(0, 6).some((m) => m.speaker.kind === 'system' && /estagn|stagn|repetit|sem progresso/i.test(m.text));
  const effAll = r && (r.settings.approval === 'all' || (!r.settings.approval && policy.data?.approval.default === 'all'));
  const speaker = r?.currentSpeakerId ? byId.get(r.currentSpeakerId) : live?.speakerId ? byId.get(live.speakerId) : undefined;
  const [label, tone] = r ? ROOM_STATE[r.state] ?? ['', 'neutral'] : ['', 'neutral' as Tone];
  const elapsed = r ? r.usage.elapsedMs + (r.state === 'running' ? Math.max(0, now - r.updatedAt) : 0) : 0;

  if (room.isError) return <div className="pane chat-pane"><header className="bar">{onBack && <button className="icon-btn" onClick={onBack} aria-label="Voltar"><Icon name="back" /></button>}<h1>Sala</h1></header><ErrorNote error={room.error} retry={() => room.refetch()} /></div>;

  return (
    <div className="pane chat-pane room">
      <header className="bar chat-bar">
        {onBack && <button className="icon-btn" onClick={onBack} aria-label="Voltar para salas"><Icon name="back" /></button>}
        <div className="bar-title"><h1>{r?.title ?? 'Sala'}</h1>
          {r && <div className="bar-sub">{running && speaker ? <span className={`typing p-${speaker.provider}`}>{speaker.name} está digitando…</span> : <Chip tone={tone} dot={r.state === 'running'}>{label}</Chip>}
            <span>{r.participants.filter((p) => p.enabled).length} IAs</span>{running && <span>{fmtElapsed(elapsed)}</span>}</div>}
        </div>
        <div className="bar-actions"><button className="icon-btn" onClick={() => setSheet(true)} aria-label="Participantes e limites" disabled={!r}><Icon name="team" /></button></div>
      </header>
      {r && <div className="pchips room-pchips">{r.participants.map((p) => <span key={p.id} className={p.enabled ? '' : 'dim'}><PChip p={p} /></span>)}<button className="fchip add" onClick={() => setSheet(true)}>＋ Adicionar IA</button></div>}
      <div className="timeline scroll" ref={scroller} onScroll={() => { const el = scroller.current!; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }} role="log" aria-live="polite" aria-label="Mensagens da sala">
        {room.isPending ? <Spinner label="Carregando sala" /> : msgs.length === 0 && tail.length === 0 && <Empty title="Sala pronta">Escreva uma pergunta. Use @Nome para falar só com uma IA.</Empty>}
        {msgs.map((m) => {
          if (m.speaker.kind === 'user') return <div key={m.id} className="msg user"><div className="bubble"><Markdown rich text={m.text} /></div></div>;
          if (m.speaker.kind === 'system') return <p key={m.id} className="msg system">{m.text}</p>;
          const p = m.speaker.participantId ? byId.get(m.speaker.participantId) : undefined;
          const prov = m.speaker.provider ?? p?.provider ?? 'codex';
          return (
            <div key={m.id} className={`msg assistant rmsg p-${prov}`}><div className="spine" />
              <div className="body"><div className="rhead"><b>{m.speaker.name ?? p?.name}</b>{p?.role && <span>{p.role}</span>}<span>rodada {m.round}</span>{m.consensus && <span className="consensus-badge">CONSENSO</span>}</div><Markdown rich text={m.text} /></div></div>
          );
        })}
        {tail.map((i) => {
          if (i.k === 'pending') return <div key={i.id} className={'msg user' + (i.status === 'failed' ? ' failed' : '')}><div className="bubble">{i.text}</div><div className="msg-meta">{i.status === 'pending' ? 'Enviando…' : <button className="link-btn" onClick={() => void sendRoomMessage(id, { clientMessageId: i.id, text: i.text, to: i.to }).catch(() => {})}>Não enviada. Tocar para reenviar</button>}</div></div>;
          if (i.k === 'stream') { const p = byId.get(i.participantId); return <div key={i.id} className={`msg assistant rmsg p-${p?.provider ?? 'codex'}`}><div className="spine" /><div className="body"><div className="rhead"><b>{p?.name ?? 'IA'}</b><span>falando…</span></div><Markdown rich text={i.text} /><span className="caret" aria-hidden="true" /></div></div>; }
          if (i.k === 'sys') return <p key={i.id} className="msg system">{i.text}</p>;
          return <p key={i.id} className="msg system auto-line">Auto-aprovado: {i.title}{i.detail ? ` — ${i.detail}` : ''}</p>;
        })}
        {myApprovals.map((a) => <ApprovalCard key={a.approvalId} a={a} participant />)}
        {r?.state === 'limit_reached' && (
          <div className="gate warn" role="status"><strong>Limite da sala atingido</strong>
            <p>{friendlyLimit(live?.limit ?? 'Um dos limites configurados foi alcançado').replace(/\.$/, '')}. A sala parou e nada foi trocado em silêncio. Esse limite foi definido por você: remova-o ou aumente-o para continuar.</p>
            <div className="approval-actions"><button className="btn primary" onClick={() => setSheet(true)}>Ajustar limites</button>{(r.settings.maxTotalTurns != null || r.settings.maxRounds != null) && <button className="btn sm" onClick={() => extend.mutate()} disabled={extend.isPending}>Aumentar um pouco</button>}</div></div>
        )}
        {stagnated && (
          <div className="gate info" role="status"><strong>Conversa estagnada</strong>
            <p>As IAs começaram a repetir o que já foi dito, então a sala pausou sozinha para não gastar a cota à toa. Você decide: retomar ou encerrar.</p>
            <div className="approval-actions"><button className="btn primary" onClick={() => ctl.mutate('resume')} disabled={ctl.isPending}>Retomar</button><button className="btn" onClick={() => ctl.mutate('stop')} disabled={ctl.isPending}>Encerrar</button></div></div>
        )}
        {false && (
          <></>
        )}
      </div>
      {r && <RoomComposer room={r} running={!!running} ctl={(a) => ctl.mutate(a)} busy={ctl.isPending} />}
      {sheet && r && <ParticipantsSheet room={r} onClose={() => setSheet(false)} />}
    </div>
  );
}

const draftKey = (id: string) => 'nexus.rdraft.' + id;
function RoomComposer({ room, running, ctl, busy }: { room: RoomSummary; running: boolean; ctl: (a: 'pause' | 'resume' | 'stop' | 'next') => void; busy: boolean }) {
  const [text, setText] = useState(() => localStorage.getItem(draftKey(room.id)) ?? '');
  const [to, setTo] = useState<string[]>([]);
  const [cur, setCur] = useState(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const t = setTimeout(() => { text ? localStorage.setItem(draftKey(room.id), text) : localStorage.removeItem(draftKey(room.id)); }, 300); return () => clearTimeout(t); }, [text, room.id]);
  useLayoutEffect(() => { const el = ta.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 140) + 'px'; } }, [text]);
  const active = room.participants.filter((p) => p.enabled);
  const mq = /(?:^|\s)@([\p{L}\d_-]*)$/u.exec(text)?.[1];
  const matches = mq === undefined ? [] : active.filter((p) => mentionName(p.name).toLowerCase().startsWith(mq.toLowerCase()));
  useEffect(() => setCur(0), [mq]);
  const pick = (p: RoomParticipant) => { setText(text.replace(/@([\p{L}\d_-]*)$/u, '@' + mentionName(p.name) + ' ')); ta.current?.focus(); };
  const send = () => {
    const t = text.trim(); if (!t) return;
    const p = { clientMessageId: uuid(), text: t, to: to.length ? to : undefined };
    setText(''); localStorage.removeItem(draftKey(room.id));
    void sendRoomMessage(room.id, p).catch(() => {});
  };
  const paused = room.state === 'paused';
  return (
    <div className="composer">
      {matches.length > 0 && <ul className="slash" role="listbox" aria-label="Participantes">{matches.map((p, i) => <li key={p.id} role="option" aria-selected={i === cur}><button className={i === cur ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}><code>@{mentionName(p.name)}</code><span>{PROVIDER_LABEL[p.provider]}{p.role ? ` · ${p.role}` : ''}</span></button></li>)}</ul>}
      {(running || paused) && (
        <div className="ctlbar" role="group" aria-label="Controle da sala">
          {running && <button className="btn sm" disabled={busy} onClick={() => ctl('pause')}>Pausar</button>}
          {paused && <button className="btn sm primary" disabled={busy} onClick={() => ctl('resume')}>Retomar</button>}
          {paused && <button className="btn sm" disabled={busy} onClick={() => ctl('next')}>Próximo turno</button>}
          <button className="btn sm danger" disabled={busy} onClick={() => ctl('stop')}>Parar</button>
        </div>
      )}
      <div className="pchips to-row" role="group" aria-label="Destinatários">
        <span className="hint">{to.length ? 'Só para:' : 'Para a sala toda:'}</span>
        {active.map((p) => <PChip key={p.id} p={p} on={to.includes(p.id)} onClick={() => setTo(to.includes(p.id) ? to.filter((x) => x !== p.id) : [...to, p.id])} />)}
      </div>
      <div className="comp-row">
        <textarea ref={ta} rows={1} value={text} onChange={(e) => setText(e.target.value)} aria-label="Mensagem para a sala" placeholder="Pergunte à sala ou use @Nome"
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setCur((c) => (c + 1) % matches.length); return; }
              if (e.key === 'ArrowUp') { e.preventDefault(); setCur((c) => (c - 1 + matches.length) % matches.length); return; }
              if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); pick(matches[cur]); return; }
            }
            if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); }
          }} />
        <button className="icon-btn send" aria-label="Enviar para a sala" onClick={send} disabled={!text.trim()}><Icon name="send" /></button>
      </div>
    </div>
  );
}
