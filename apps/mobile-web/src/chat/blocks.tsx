import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { HistoryMessage, MessageSpeaker, ProviderId } from '@nexus/contracts';
import type { LiveItem } from '../hub';
import { Chip, Icon, ProviderMark, PROVIDER_LABEL, clock } from '../ui';
import { Clamp, Markdown } from '../markdown';
import { DiffFiles } from '../diff';

// ---------- modelo da linha do tempo ----------
export type ToolEntry = { id: string; name: string; text?: string; status: 'running' | 'ok' | 'error' };
export type DiffEntry = { files: { path: string; added?: number; removed?: number }[]; unifiedDiff?: string };
export type Guest = MessageSpeaker & { sharedBack?: boolean; error?: string; asking?: boolean };
export type TLItem =
  | { key: string; kind: 'day'; label: string }
  | { key: string; kind: 'user'; text: string; ts?: number; status?: 'pending' | 'sent' | 'failed'; queued?: boolean; imageCount?: number; live?: LiveItem }
  | { key: string; kind: 'assistant'; text: string; ts?: number; streaming?: boolean; guest?: Guest; cont?: boolean }
  | { key: string; kind: 'work'; tools: ToolEntry[]; diffs: DiffEntry[]; autos: { title: string; detail: string; level: string }[]; cont?: boolean }
  | { key: string; kind: 'system'; text: string };

export const dayLabel = (ts: number): string => {
  const d = new Date(ts), n = new Date();
  const dd = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
  if (dd === 0) return 'Hoje';
  if (dd === 1) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== n.getFullYear() ? { year: 'numeric' } : {}) });
};

type Raw =
  | { t: 'msg'; item: TLItem }
  | { t: 'tool'; e: ToolEntry }
  | { t: 'diff'; e: DiffEntry }
  | { t: 'auto'; e: { title: string; detail: string; level: string } };

const fromHist = (m: HistoryMessage, shared: Record<string, boolean> = {}): Raw =>
  m.role === 'tool' ? { t: 'tool', e: { id: 'h' + m.id, name: m.tool?.name ?? 'ferramenta', text: [m.tool?.summary, m.text].filter(Boolean).join('\n') || undefined, status: m.tool?.status ?? 'ok' } }
  : m.role === 'user' ? { t: 'msg', item: { key: 'h' + m.id, kind: 'user', text: m.text, ts: m.ts, status: 'sent' } }
  : m.role === 'assistant' ? { t: 'msg', item: { key: 'h' + m.id, kind: 'assistant', text: m.text, ts: m.ts, guest: m.speaker ? { ...m.speaker, sharedBack: !!shared[m.id] } : undefined } }
  : { t: 'msg', item: { key: 'h' + m.id, kind: 'system', text: m.text } };

const fromLive = (i: LiveItem): Raw =>
  i.k === 'user' ? { t: 'msg', item: { key: 'l' + i.id, kind: 'user', text: i.text, ts: i.ts, status: i.status, queued: i.queued, imageCount: i.imageCount, live: i } }
  : i.k === 'assistant' ? { t: 'msg', item: { key: 'l' + i.id, kind: 'assistant', text: i.text, ts: i.ts, streaming: !i.done } }
  : i.k === 'guest' ? { t: 'msg', item: { key: 'g' + i.id, kind: 'assistant', text: i.error ? '' : i.text, ts: i.ts, streaming: !i.done, guest: { ...i.guest, sharedBack: i.sharedBack, error: i.error, asking: !i.text && !i.done } } }
  : i.k === 'tool' ? { t: 'tool', e: { id: 'l' + i.id, name: i.name, text: i.summary, status: i.status } }
  : i.k === 'auto' ? { t: 'auto', e: { title: i.title, detail: i.detail, level: i.level } }
  : { t: 'diff', e: { files: i.files, unifiedDiff: i.unifiedDiff } };

/** Agrupa ferramentas/diffs/auto-aprovações consecutivos em um cartão de trabalho e insere separadores de dia. */
export function buildTimeline(hist: HistoryMessage[], live: LiveItem[], shared: Record<string, boolean> = {}): TLItem[] {
  const raws: Raw[] = [...hist.map((m) => fromHist(m, shared)), ...live.map(fromLive)];
  const out: TLItem[] = [];
  let work: Extract<TLItem, { kind: 'work' }> | null = null;
  let lastDay = '';
  let n = 0;
  const flush = () => { if (work) { out.push(work); work = null; } };
  for (const r of raws) {
    if (r.t === 'msg') {
      flush();
      const it = r.item;
      const ts = 'ts' in it ? it.ts : undefined;
      if (ts && (it.kind === 'user' || it.kind === 'assistant')) {
        const lbl = dayLabel(ts);
        if (lbl !== lastDay) { out.push({ key: 'day' + n++ + lbl, kind: 'day', label: lbl }); lastDay = lbl; }
      }
      out.push(it);
    } else {
      work ??= { key: 'w' + n++, kind: 'work', tools: [], diffs: [], autos: [] };
      if (r.t === 'tool') work.tools.push(r.e); else if (r.t === 'diff') work.diffs.push(r.e); else work.autos.push(r.e);
    }
  }
  flush();
  // continuações: IA seguida de mais IA (ou trabalho) do mesmo falante, sem fala do usuário no meio
  const sk = (i: TLItem) => (i.kind === 'assistant' ? i.guest?.provider ?? 'owner' : i.kind === 'work' ? 'owner' : '');
  let prev: TLItem | null = null;
  for (const it of out) {
    if ((it.kind === 'assistant' || it.kind === 'work') && prev && prev.kind === 'assistant' && sk(prev) === sk(it)) it.cont = true;
    prev = it.kind === 'day' ? null : it;
  }
  return out;
}

// ---------- cartão de trabalho ----------
const cls = (n: string) => {
  const s = n.replace(/^mcp__\w+?__/, '').toLowerCase();
  if (/edit|write|patch|apply|replace|create|multiedit|notebook/.test(s)) return 'edit';
  if (/bash|shell|exec|command|run|terminal|powershell/.test(s)) return 'shell';
  if (/read|grep|glob|search|list|find|ls|cat|fetch|web/.test(s)) return 'read';
  return 'other';
};
export function toolLabel(name: string, summary?: string): { label: string; icon: string; deleg?: boolean; sessionId?: string } | null {
  const n = name.replace(/^mcp__\w+?__/, '').toLowerCase();
  const sum = (summary ?? '').split('\n')[0];
  if (n === 'consultar_ia') {
    const who = /codex|claude|antigravity/i.exec(sum)?.[0];
    return { label: who ? `Consultou ${PROVIDER_LABEL[who.toLowerCase() as ProviderId] ?? who}` : 'Consultou outra IA', icon: 'team', deleg: true, sessionId: /\b(?:codex|claude|antigravity):[\w.-]+/.exec(summary ?? '')?.[0] };
  }
  if (n === 'listar_ias') return { label: 'Listou as IAs disponíveis', icon: 'team', deleg: true };
  const mem = /memoria[_-]ia/i.test(name) || ['buscar', 'buscar_neuronios', 'ler', 'ler_neuronio', 'ler_evidencia', 'redes', 'registrar', 'registrar_neuronio'].includes(n);
  if (!mem) return null;
  const q = sum ? ` '${sum.slice(0, 50)}'` : '';
  const verb = n === 'registrar_neuronio' ? 'registrou neurônio' : n === 'registrar' ? 'registrou nota' : n.startsWith('ler') ? 'leu' : n === 'redes' ? 'consultou redes' : 'buscou';
  return { label: `Memória: ${verb}${n === 'registrar_neuronio' || n === 'registrar' ? '' : q}`, icon: 'link' };
}
const plural = (n: number, s: string, p: string) => `${n} ${n === 1 ? s : p}`;
export function summarize(tools: ToolEntry[], diffs: DiffEntry[]): string {
  const c = { edit: 0, shell: 0, read: 0, other: 0 };
  for (const t of tools) c[cls(t.name)]++;
  const files = new Set(diffs.flatMap((d) => d.files.map((f) => f.path))).size;
  const parts: string[] = [];
  const edits = Math.max(files, c.edit);
  if (edits) parts.push(`editou ${plural(edits, 'arquivo', 'arquivos')}`);
  if (c.shell) parts.push(`rodou ${plural(c.shell, 'comando', 'comandos')}`);
  if (c.read) parts.push(`consultou ${plural(c.read, 'arquivo ou busca', 'arquivos e buscas')}`);
  if (c.other) parts.push(`usou ${plural(c.other, 'ferramenta', 'ferramentas')}`);
  const s = parts.join(', ');
  return s ? s[0].toUpperCase() + s.slice(1) : 'Sem ferramentas';
}

function ToolRow({ t, provider }: { t: ToolEntry; provider?: ProviderId }) {
  const [open, setOpen] = useState(false);
  const info = toolLabel(t.name, t.text);
  const first = (t.text ?? '').split('\n')[0];
  return (
    <div className={`trow s-${t.status}` + (info?.deleg ? ` deleg p-${provider ?? 'codex'}` : '')}>
      <button type="button" className="trow-h" aria-expanded={open} onClick={() => setOpen(!open)} disabled={!t.text}>
        <span className="tool-ic"><Icon name={info ? info.icon : t.status === 'ok' ? 'check' : t.status === 'error' ? 'x' : 'tool'} size={15} /></span>
        <span className="tname">{info ? info.label : t.name}</span>
        {!info && <span className="tsum">{first}</span>}
        {t.status === 'running' && <span className="spin sm" />}
      </button>
      {open && t.text && <pre className="tool-out" tabIndex={0}>{t.text}</pre>}
      {info?.sessionId && <a className="tool-link" href={`#/chats/${encodeURIComponent(info.sessionId)}`}>Abrir a conversa consultada</a>}
    </div>
  );
}

export function WorkCard({ w, provider, running, levelLabel }: { w: Extract<TLItem, { kind: 'work' }>; provider?: ProviderId; running: boolean; levelLabel: (l: string) => string }) {
  const [open, setOpen] = useState(false);
  const busy = running && w.tools.some((t) => t.status === 'running');
  const last = [...w.tools].reverse().find((t) => t.status === 'running');
  const err = w.tools.filter((t) => t.status === 'error').length;
  const title = busy ? 'Trabalhando…' : w.tools.length === 0 && w.diffs.length === 0 && w.autos.length ? 'Aprovado automaticamente' : summarize(w.tools, w.diffs);
  const totalAdd = w.diffs.reduce((a, d) => a + d.files.reduce((x, f) => x + (f.added ?? 0), 0), 0);
  const totalDel = w.diffs.reduce((a, d) => a + d.files.reduce((x, f) => x + (f.removed ?? 0), 0), 0);
  return (
    <div className={'work' + (busy ? ' busy' : '')}>
      <button type="button" className="work-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        {busy ? <span className="spin sm" /> : <Icon name={err ? 'warn' : 'check'} size={15} />}
        <span className="work-t">{title}</span>
        {(totalAdd > 0 || totalDel > 0) && <span className="work-d"><b className="add">+{totalAdd}</b><b className="del">−{totalDel}</b></span>}
        {err > 0 && <Chip tone="bad">{err} com erro</Chip>}
        {w.autos.length > 0 && <Chip tone="warn">{w.autos.length} auto-aprovada{w.autos.length > 1 ? 's' : ''}</Chip>}
        <Icon name="down" size={16} className={'chev' + (open ? ' open' : '')} />
      </button>
      {busy && last && !open && <div className="work-now">{toolLabel(last.name, last.text)?.label ?? last.name}{last.text ? ` · ${last.text.split('\n')[0]}` : ''}</div>}
      {open && (
        <div className="work-b">
          {w.tools.map((t) => <ToolRow key={t.id} t={t} provider={provider} />)}
          {w.autos.map((a, i) => <div key={i} className="trow auto"><div className="trow-h static"><span className="tool-ic"><Icon name="bolt" size={15} /></span><span className="tname">Auto-aprovado</span><span className="tsum">{a.title}{a.detail ? ` — ${a.detail}` : ''}</span></div><p className="hint ind">Nível: {levelLabel(a.level)}</p></div>)}
          {w.diffs.map((d, i) => (
            <div key={i} className="wdiff">
              {d.unifiedDiff ? <DiffFiles diff={d.unifiedDiff} />
                : <ul className="files">{d.files.map((f) => <li key={f.path}><code>{f.path}</code>{f.added != null && <b className="add">+{f.added}</b>}{f.removed != null && <b className="del">−{f.removed}</b>}</li>)}</ul>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- menu por mensagem ----------
export function MsgMenu({ onCopy, onQuote, onAsk, label }: { onCopy: () => void; onQuote: () => void; onAsk: () => void; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent | TouchEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', h); document.addEventListener('touchstart', h); window.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('touchstart', h); window.removeEventListener('keydown', k); };
  }, [open]);
  const item = (txt: string, icon: string, fn: () => void) => <button role="menuitem" onClick={() => { setOpen(false); fn(); }}><Icon name={icon} size={18} />{txt}</button>;
  return (
    <div className="mmenu" ref={ref}>
      <button className="mm-btn" aria-label={`Ações da mensagem de ${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="more" size={18} /></button>
      {open && <div className="mm-pop" role="menu">{item('Copiar texto', 'copy', onCopy)}{item('Citar na resposta', 'quote', onQuote)}{item('Pedir a outra IA', 'team', onAsk)}</div>}
    </div>
  );
}

// ---------- mensagens ----------
export function UserMessage({ it, hl, onRetry, onMenu }: { it: Extract<TLItem, { kind: 'user' }>; hl?: string; onRetry: () => void; onMenu: ReactNode }) {
  return (
    <div className={'u' + (it.status === 'failed' ? ' failed' : '')} id={'m-' + it.key}>
      <div className="u-in">
        <div className="u-meta"><span>Você</span>{it.ts ? <time>{clock(it.ts)}</time> : null}{it.status === 'pending' && <span>enviando…</span>}{it.queued && <Chip tone="info">Na fila</Chip>}{onMenu}</div>
        <div className="u-body"><Markdown text={it.text} hl={hl} />{it.imageCount ? <p className="img-note"><Icon name="image" size={14} />{it.imageCount} imagem(ns) anexada(s)</p> : null}</div>
        {it.status === 'failed' && <button className="link-btn" onClick={onRetry}>Não enviada. Tocar para reenviar</button>}
      </div>
    </div>
  );
}

export function AiMessage({ it, owner, hl, onMenu, ownerName }: { it: Extract<TLItem, { kind: 'assistant' }>; owner?: ProviderId; ownerName?: string; hl?: string; onMenu: ReactNode }) {
  const provider = it.guest?.provider ?? owner ?? 'codex';
  const name = it.guest?.name ?? PROVIDER_LABEL[provider];
  return (
    <div className={`ai p-${provider}` + (it.cont ? ' cont' : '')} id={'m-' + it.key}>
      <div className="ai-av">{!it.cont && <ProviderMark provider={provider} size={30} />}</div>
      <div className="ai-main">
        {!it.cont && (
          <div className="ai-h"><b>{name}</b>
            {it.guest && <Chip tone="info">convidada</Chip>}
            {it.ts ? <time>{clock(it.ts)}</time> : null}
            {it.guest?.sharedBack && <Chip tone="ok">enviado ao {ownerName ?? 'chat'}</Chip>}
          </div>
        )}
        <div className="ai-menu">{onMenu}</div>
        {it.guest?.error ? <p className="inline-err"><Icon name="warn" size={16} />{it.guest.error}</p>
          : it.guest?.asking ? <p className="ai-wait"><span className="dots" aria-hidden="true"><i /><i /><i /></span>{name} está lendo o contexto…</p>
          : <Clamp active={!it.streaming}><Markdown text={it.text || (it.streaming ? '' : '(sem texto)')} hl={hl} />{it.streaming && <span className="caret" aria-hidden="true" />}</Clamp>}
      </div>
    </div>
  );
}
