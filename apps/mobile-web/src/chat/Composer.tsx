import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CommandInfo, ConfigOption, ProviderId } from '@nexus/contracts';
import { PROVIDERS } from '@nexus/contracts';
import { sendMessage, toast } from '../hub';
import { createStore, uuid } from '../store';
import { Chip, Icon, PROVIDER_LABEL, ProviderMark } from '../ui';

export const composerBus = createStore<{ id: string; text: string; n: number }>({ id: '', text: '', n: 0 });
const draftKey = (id: string) => 'nexus.draft.' + id;
const MAX_IMG = 4 * 1024 * 1024;
const teamKey = 'nexus.team';
const AI_RE = /^@(codex|claude|antigravity)\b[:,]?\s*([\s\S]*)$/i;

export function Composer({ id, owner, accountLabel, options, commands, running, steerOk, onStop, stopping, onOption, onAssist }: {
  id: string; owner: ProviderId; accountLabel?: string; options: ConfigOption[]; commands: CommandInfo[]; running: boolean; steerOk: boolean;
  onStop: () => void; stopping: boolean; onOption: (o: ConfigOption, v: string) => void; onAssist: (provider?: ProviderId, prompt?: string) => void;
}) {
  const [text, setText] = useState(() => localStorage.getItem(draftKey(id)) ?? '');
  const [images, setImages] = useState<{ mime: string; dataBase64: string; url: string }[]>([]);
  const [cur, setCur] = useState(0);
  const [panel, setPanel] = useState(false);
  const [team, setTeam] = useState(() => localStorage.getItem(teamKey) === '1');
  const toggleTeam = () => { const v = !team; setTeam(v); localStorage.setItem(teamKey, v ? '1' : '0'); toast(v ? 'Equipe ligada: este contato consulta os outros para planejar e revisar.' : 'Equipe desligada: só este contato responde.', 'ok', { ttl: 2500 }); };
  const ta = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const bus = composerBus.use((s) => s);

  useEffect(() => { setText(localStorage.getItem(draftKey(id)) ?? ''); setImages([]); }, [id]);
  useEffect(() => { const t = setTimeout(() => { text ? localStorage.setItem(draftKey(id), text) : localStorage.removeItem(draftKey(id)); }, 300); return () => clearTimeout(t); }, [text, id]);
  useLayoutEffect(() => { const el = ta.current; if (el && !CSS.supports('field-sizing','content')) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 168) + 'px'; } }, [text]);
  // "citar na resposta" vindo de uma mensagem
  useEffect(() => {
    if (bus.id === id && bus.n) { setText((t) => (t ? t + '\n\n' : '') + bus.text + '\n\n'); setTimeout(() => ta.current?.focus(), 30); }
  }, [bus.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const slashQuery = text.includes('\n') ? undefined : /^\/(\S*)$/.exec(text)?.[1];
  const slash = useMemo(() => {
    if (slashQuery === undefined) return [];
    const q = slashQuery.toLowerCase();
    return commands.filter((c) => c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q)).sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q))).slice(0, 40);
  }, [slashQuery, commands]);
  const atQuery = /(?:^|\s)@([\p{L}]*)$/u.exec(text)?.[1];
  const atList = atQuery === undefined ? [] : PROVIDERS.filter((p) => PROVIDER_LABEL[p].toLowerCase().startsWith(atQuery.toLowerCase()) || p.startsWith(atQuery.toLowerCase()));
  const menuLen = slash.length || atList.length;
  useEffect(() => { setCur(0); }, [slashQuery, atQuery]);

  const pickSlash = (c: CommandInfo) => { setText('/' + c.name + ' '); ta.current?.focus(); };
  const pickAt = (p: ProviderId) => { setText(text.replace(/@([\p{L}]*)$/u, '@' + PROVIDER_LABEL[p].split(' ')[0] + ' ')); ta.current?.focus(); };

  const addFiles = async (fl: FileList | null) => {
    if (!fl) return;
    for (const f of Array.from(fl).slice(0, 4 - images.length)) {
      if (!f.type.startsWith('image/')) { toast('Só imagens podem ser anexadas.', 'warn'); continue; }
      if (f.size > MAX_IMG) { toast(`${f.name} passa de 4 MB.`, 'warn'); continue; }
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      setImages((x) => [...x, { mime: f.type, dataBase64: btoa(bin), url: URL.createObjectURL(f) }]);
    }
    if (file.current) file.current.value = '';
  };

  const send = (steer = false) => {
    const t = text.trim();
    if (!t && images.length === 0) return;
    const ai = AI_RE.exec(t);
    if (ai && !steer) { // @Claude ... abre a folha de convite em vez de enviar ao dono do chat
      const p = PROVIDERS.find((x) => x === ai[1].toLowerCase())!;
      onAssist(p, ai[2].trim());
      setText(''); localStorage.removeItem(draftKey(id));
      return;
    }
    const payload = { clientMessageId: uuid(), text: t, images: images.length ? images.map(({ mime, dataBase64 }) => ({ mime, dataBase64 })) : undefined, team };
    images.forEach((i) => URL.revokeObjectURL(i.url));
    setText(''); setImages([]); localStorage.removeItem(draftKey(id));
    void sendMessage(id, payload, steer).catch(() => { /* fica como "não enviada" com reenvio */ });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (menuLen) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setCur((c) => (c + 1) % menuLen); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setCur((c) => (c - 1 + menuLen) % menuLen); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); slash.length ? pickSlash(slash[cur]) : pickAt(atList[cur]); return; }
      if (e.key === 'Escape') { setText(text + ' '); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); }
  };

  const cfg = options.filter((o) => ['model', 'effort', 'mode'].includes(o.category));
  const nameOf = (o: ConfigOption) => o.options.find((x) => x.value === o.currentValue)?.name ?? o.currentValue ?? '';
  const summary = cfg.map(nameOf).filter(Boolean).join(' · ');
  return (
    <div className="composer">
      {slash.length > 0 && (
        <ul className="slash" role="listbox" aria-label="Comandos">
          {slash.map((c, i) => (
            <li key={c.name} role="option" aria-selected={i === cur}>
              <button className={i === cur ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pickSlash(c)}>
                <code>/{c.name}</code>{c.hint && <em>{c.hint}</em>}<span>{c.description}</span><Chip>{c.source === 'skill' ? 'skill' : c.source === 'builtin' ? 'nativo' : c.source}</Chip>
              </button>
            </li>
          ))}
        </ul>
      )}
      {slashQuery !== undefined && slash.length === 0 && <p className="slash-empty">Nenhum comando corresponde. Enviar assim manda o texto ao provedor.</p>}
      {atList.length > 0 && (
        <ul className="slash" role="listbox" aria-label="Chamar outra IA">
          {atList.map((p, i) => (
            <li key={p} role="option" aria-selected={i === cur}>
              <button className={`at p-${p}` + (i === cur ? ' on' : '')} onMouseDown={(e) => e.preventDefault()} onClick={() => pickAt(p)}>
                <ProviderMark provider={p} size={26} /><code>@{PROVIDER_LABEL[p].split(' ')[0]}</code><span>{p === owner ? 'Outra conta ou modelo do mesmo provedor' : 'Convidar para esta conversa'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="cfg-line" aria-expanded={panel} onClick={() => setPanel(!panel)}>
        <span className="cfg-sum">{summary || 'Modelo e modo'}{accountLabel ? ` · conta ${accountLabel}` : ''}</span>
        {running && <Chip tone="info">Na fila</Chip>}
        <Icon name="down" size={15} className={'chev' + (panel ? ' open' : '')} />
      </button>
      {panel && (
        <div className="cfg-panel">
          {cfg.map((o) => (
            <label key={o.id} className="chipsel"><span>{o.name}</span>
              <select aria-label={o.name} value={o.currentValue ?? ''} onChange={(e) => onOption(o, e.target.value)}>{o.options.map((x) => <option key={x.value} value={x.value}>{x.name}</option>)}</select></label>
          ))}
          {accountLabel && <span className="chipsel ro"><span>Conta</span><b>{accountLabel}</b></span>}
          <p className="hint">Vale a partir da próxima mensagem. A conta é definida ao criar a conversa.</p>
        </div>
      )}
      {images.length > 0 && <div className="thumbs">{images.map((im, i) => <span key={i} className="thumb"><img src={im.url} alt={`Anexo ${i + 1}`} /><button aria-label="Remover imagem" onClick={() => setImages((x) => x.filter((_, n) => n !== i))}><Icon name="x" size={14} /></button></span>)}</div>}
      {running && steerOk && text.trim() && <button type="button" className="btn sm steer" onClick={() => send(true)}>Direcionar a execução atual com este texto</button>}
      <div className="comp-row">
        <button className={'icon-btn' + (team ? ' on' : '')} aria-pressed={team} aria-label={team ? 'Equipe de IAs ligada (tocar para desligar)' : 'Equipe de IAs desligada (tocar para ligar)'} onClick={toggleTeam} style={team ? { color: 'var(--info)' } : undefined}><Icon name="team" /></button>
        <button className="icon-btn" aria-label="Anexar imagem" onClick={() => file.current?.click()} disabled={images.length >= 4}><Icon name="image" /></button>
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => void addFiles(e.target.files)} />
        <textarea ref={ta} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={running ? 'Escreva para enfileirar…' : 'Mensagem, / comandos ou @ para chamar uma IA'} aria-label="Mensagem" enterKeyHint="send" />
        {running ? (
          <>
                        {text.trim() ? <button className="icon-btn send" aria-label="Enfileirar mensagem" onClick={() => send()}><Icon name="send" /></button> : null}
            <button className="icon-btn stop" aria-label="Interromper execução" onClick={onStop} disabled={stopping}><Icon name="stop" size={18} /></button>
          </>
        ) : <button className="icon-btn send" aria-label="Enviar mensagem" onClick={() => send()} disabled={!text.trim() && images.length === 0}><Icon name="send" /></button>}
      </div>
    </div>
  );
}
