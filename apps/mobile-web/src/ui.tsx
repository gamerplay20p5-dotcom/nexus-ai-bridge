import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ProviderId } from '@nexus/contracts';

// ---------- roteamento por hash ----------
export const nav = (to: string) => { if (location.hash !== '#' + to) location.hash = to; };
export function useRoute(): string[] {
  const h = useSyncExternalStore(
    (cb) => { window.addEventListener('hashchange', cb); return () => window.removeEventListener('hashchange', cb); },
    () => location.hash,
  );
  const clean = h.replace(/^#\/?/, '');
  return clean.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
}
export const sessionHref = (id: string) => `#/chats/${encodeURIComponent(id)}`;

export function useMedia(q: string): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(q); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => window.matchMedia(q).matches,
  );
}

// ---------- ícones ----------
const P: Record<string, string> = {
  chats: 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  team: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8 1a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 19c0-3 2.7-5 6-5s6 2 6 5M15 15.2c.6-.2 1.3-.2 2-.2 2.2 0 4 1.4 4 4',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2-1.2L14.5 3h-4l-.4 2.6a7.6 7.6 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7.6 7.6 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  back: 'M15 5l-7 7 7 7',
  plus: 'M12 5v14M5 12h14',
  send: 'M4 12l16-8-6 17-3-7z',
  stop: 'M7 7h10v10H7z',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16l-4-4',
  sync: 'M20 11a8 8 0 0 0-14-4l-2 2m0-5v5h5M4 13a8 8 0 0 0 14 4l2-2m0 5v-5h-5',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  chev: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9.5a1 1 0 1 0 0-.01',
  check: 'M5 12.5l4.5 4.5L19 7',
  x: 'M6 6l12 12M18 6L6 18',
  warn: 'M12 4l9 16H3zM12 10v5M12 17.5v.5',
  tool: 'M14 6a4 4 0 0 0 5 5l-9 9a2 2 0 0 1-3-3l9-9a4 4 0 0 0-2-2z',
  bolt: 'M13 3L5 13h6l-1 8 8-10h-6z',
  game: 'M7 9h10a4 4 0 0 1 4 4v1a3 3 0 0 1-5 2l-1-1H9l-1 1a3 3 0 0 1-5-2v-1a4 4 0 0 1 4-4zM8 11v3M6.5 12.5h3',
  menu: 'M4 7h16M4 12h16M4 17h16',
  link: 'M10 14a4 4 0 0 0 5.6 0l3-3a4 4 0 0 0-5.6-5.6l-1 1M14 10a4 4 0 0 0-5.6 0l-3 3A4 4 0 0 0 11 18.600l1-1',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  quote: 'M7 7h4v4H7zM13 7h4v4h-4zM7 11c0 3-1 4-2 5M13 11c0 3-1 4-2 5',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c0-3.5 3.6-6 8-6s8 2.5 8 6',
  search2: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16l-4-4',
  branch: 'M7 4v12m0 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0-4a6 6 0 0 0 6-6V4m0 0a2 2 0 1 0 0 0',
};
export function Icon({ name, size = 20, className }: { name: keyof typeof P | string; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name] ?? ''} />
    </svg>
  );
}

// ---------- identidade dos provedores (formas geométricas próprias) ----------
export const PROVIDER_LABEL: Record<ProviderId, string> = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' };
export function ProviderMark({ provider, size = 28 }: { provider: ProviderId; size?: number }) {
  const s = size;
  return (
    <span className={`pmark p-${provider}`} style={{ width: s, height: s }} aria-hidden="true">
      <svg width={s * 0.62} height={s * 0.62} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round">
        {provider === 'codex' && <path d="M12 3l7.5 4.3v9.4L12 21l-7.5-4.3V7.3z" />}
        {provider === 'claude' && <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9" />}
        {provider === 'antigravity' && <path d="M12 4l9 15H3z" />}
      </svg>
    </span>
  );
}
export function ProviderName({ provider }: { provider: ProviderId }) {
  return <span className={`pname p-${provider}`}>{PROVIDER_LABEL[provider]}</span>;
}

// ---------- pequenos componentes ----------
export type Tone = 'ok' | 'warn' | 'bad' | 'neutral' | 'info';
export function Chip({ tone = 'neutral', children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return <span className={`chip t-${tone}`}>{dot && <i className="dot" />}{children}</span>;
}
export const STATE_LABEL: Record<string, [string, Tone]> = {
  idle: ['Parada', 'neutral'], running: ['Em execução', 'ok'], queued: ['Na fila', 'info'], waiting_approval: ['Aguarda aprovação', 'warn'],
  interrupted: ['Interrompida', 'neutral'], failed: ['Falhou', 'bad'],
  draft: ['Rascunho', 'neutral'], rate_limited: ['Limite de uso', 'warn'], paused: ['Pausada', 'neutral'], completed: ['Concluída', 'ok'], canceled: ['Cancelada', 'neutral'], unknown: ['Desconhecido', 'neutral'],
};
export function StateChip({ state }: { state: string }) {
  const [label, tone] = STATE_LABEL[state] ?? [state, 'neutral'];
  return <Chip tone={tone} dot={state === 'running'}>{label}</Chip>;
}

export function Spinner({ label }: { label?: string }) {
  return <div className="center-note" role="status"><span className="spin" />{label ?? 'Carregando'}</div>;
}
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}{action}</div>;
}
export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof Error ? error.message : 'Algo deu errado.';
  return <div className="empty err" role="alert"><strong>Não foi possível carregar</strong><p>{msg}</p>{retry && <button className="btn" onClick={retry}>Tentar de novo</button>}</div>;
}

export function Sheet({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="sheet-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header className="sheet-h"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Fechar"><Icon name="x" /></button></header>
        <div className="sheet-b">{children}</div>
        {footer && <footer className="sheet-f">{footer}</footer>}
      </div>
    </div>
  );
}

export function Seg<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)} type="button">{o.label}</button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={'switch' + (checked ? ' on' : '')} onClick={() => onChange(!checked)}><i /></button>
  );
}

// ---------- formatação ----------
export function timeAgo(ts: number | undefined, now = Date.now()): string {
  if (!ts) return '—';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'agora';
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  if (d < 7) return `há ${d} d`;
  return new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
}
export const clock = (ts: number) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
export function dur(sec: number): string {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
export function useNow(intervalMs = 1000): number {
  const [n, setN] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setN(Date.now()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return n;
}
export function baseName(p: string) { return p.split(/[\\/]/).filter(Boolean).pop() ?? p; }

export function Meter({ label, value, tone }: { label: string; value: number | null; tone?: 'ok' | 'warn' | 'bad' }) {
  const t = tone ?? (value == null ? 'ok' : value >= 90 ? 'bad' : value >= 70 ? 'warn' : 'ok');
  return (
    <div className="meter">
      <div className="meter-h"><span>{label}</span><b>{value == null ? 'sem dado' : `${Math.round(value)}%`}</b></div>
      <div className={'meter-bar t-' + t} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? undefined}><i style={{ width: `${value ?? 0}%` }} /></div>
    </div>
  );
}

