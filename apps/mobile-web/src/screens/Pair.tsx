import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

function guessDeviceName() {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : 'Dispositivo';
  return `${kind} (Nexus)`;
}
const codeFromHash = () =>
  /[#&]pair=([^&]+)/.exec(location.hash)?.[1] ?? new URLSearchParams(location.search).get('pair') ?? '';

export function PairScreen() {
  const qc = useQueryClient();
  const [code, setCode] = useState(() => decodeURIComponent(codeFromHash()));
  const [name, setName] = useState(guessDeviceName);
  const [phase, setPhase] = useState<'form' | 'waiting' | 'denied' | 'expired'>('form');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const poll = (rid: string, started = Date.now()) => {
    timer.current = window.setTimeout(async () => {
      try {
        const s = await api.pairStatus(rid);
        if (s.state === 'approved') { history.replaceState(null, '', location.pathname); await qc.invalidateQueries({ queryKey: ['me'] }); return; }
        if (s.state === 'denied') return setPhase('denied');
        if (s.state === 'expired' || Date.now() - started > 6 * 60_000) return setPhase('expired');
      } catch { /* rede instável: continua tentando */ }
      poll(rid, started);
    }, 1500);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      const r = await api.pairRedeem(code.trim(), name.trim() || guessDeviceName());
      setPhase('waiting'); poll(r.requestId);
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };

  return (
    <main className="pair">
      <div className="pair-card">
        <svg className="pair-logo" viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <circle cx="32" cy="20" r="9" fill="none" stroke="var(--codex)" strokeWidth="4" />
          <circle cx="20" cy="40" r="9" fill="none" stroke="var(--claude)" strokeWidth="4" />
          <circle cx="44" cy="40" r="9" fill="none" stroke="var(--agy)" strokeWidth="4" />
          <circle cx="32" cy="33" r="3.5" fill="var(--text)" />
        </svg>
        <h1>Nexus</h1>
        {phase === 'form' && (
          <form onSubmit={submit}>
            <p className="lead">Conecte este aparelho ao seu PC. No computador, abra a página de pareamento do Nexus e leia o QR ou digite o código.</p>
            <label className="field"><span>Código de pareamento</span>
              <input value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoCorrect="off" spellCheck={false} inputMode="text" autoComplete="off" required placeholder="Cole o código" />
            </label>
            <label className="field"><span>Nome deste aparelho</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
            </label>
            {err && <p className="form-err" role="alert">{err}</p>}
            <button className="btn primary block" disabled={busy || !code.trim()}>{busy ? 'Conectando…' : 'Conectar ao PC'}</button>
          </form>
        )}
        {phase === 'waiting' && (
          <div role="status">
            <p className="lead">Pedido enviado. Aprove <strong>{name}</strong> na tela de pareamento do PC para entrar.</p>
            <div className="center-note"><span className="spin" />Aguardando aprovação no PC</div>
          </div>
        )}
        {(phase === 'denied' || phase === 'expired') && (
          <div role="alert">
            <p className="lead">{phase === 'denied' ? 'O pedido foi recusado no PC.' : 'O código expirou. Gere um novo código no PC.'}</p>
            <button className="btn primary block" onClick={() => { setPhase('form'); setCode(''); }}>Tentar com outro código</button>
          </div>
        )}
      </div>
    </main>
  );
}
