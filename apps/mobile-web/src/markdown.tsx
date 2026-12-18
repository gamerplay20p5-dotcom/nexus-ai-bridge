import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './ui';

// Markdown seguro: só gera elementos React (nada de HTML cru), só links http(s).
const safeLink = (u: string) => /^https?:\/\//i.test(u);

/** Destaca o termo de busca dentro de texto simples. */
function mark(text: string, hl?: string): ReactNode {
  if (!hl) return text;
  const i = text.toLowerCase().indexOf(hl.toLowerCase());
  if (i < 0) return text;
  const parts: ReactNode[] = [];
  let pos = 0, n = 0;
  const lo = text.toLowerCase(), q = hl.toLowerCase();
  for (let j = lo.indexOf(q); j >= 0; j = lo.indexOf(q, pos)) {
    if (j > pos) parts.push(text.slice(pos, j));
    parts.push(<mark key={n++} className="hit-mark">{text.slice(j, j + q.length)}</mark>);
    pos = j + q.length;
  }
  if (pos < text.length) parts.push(text.slice(pos));
  return <>{parts}</>;
}

function inline(text: string, keyBase: string, rich = false, hl?: string): ReactNode[] {
  const out: ReactNode[] = [];
  const base = '(`[^`\\n]+`)|(\\*\\*[^*\\n]+\\*\\*)|(\\*[^*\\n]+\\*)|(\\[[^\\]\\n]+\\]\\([^)\\s]+\\))|(https?:\\/\\/[^\\s<)]+)';
  const re = new RegExp(rich ? base + '|(@[\\p{L}\\d_.-]+)|(CONSENSO:)' : base, 'gu');
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(<Fragment key={`${keyBase}t${i}`}>{mark(text.slice(last, m.index), hl)}</Fragment>);
    const t = m[0], k = `${keyBase}-${i++}`;
    if (m[1]) out.push(<code key={k} className="ic">{mark(t.slice(1, -1), hl)}</code>);
    else if (m[2]) out.push(<strong key={k}>{mark(t.slice(2, -2), hl)}</strong>);
    else if (m[3]) out.push(<em key={k}>{mark(t.slice(1, -1), hl)}</em>);
    else if (m[4]) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      out.push(safeLink(mm[2]) ? <a key={k} href={mm[2]} target="_blank" rel="noopener noreferrer nofollow">{mm[1]}</a> : <Fragment key={k}>{mm[1]}</Fragment>);
    } else if (m[6]) out.push(<span key={k} className="mention">{t}</span>);
    else if (m[7]) out.push(<span key={k} className="consensus-badge">CONSENSO</span>);
    else out.push(<a key={k} href={t} target="_blank" rel="noopener noreferrer nofollow">{t}</a>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(<Fragment key={`${keyBase}e`}>{mark(text.slice(last), hl)}</Fragment>);
  return out;
}

// ---------- realce de sintaxe leve (sem bibliotecas) ----------
const KW = new Set(('const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof instanceof in of null undefined true false this super def lambda None True False self pass raise with as yield elif fi then done echo npm git cd ls rm cat select where insert update delete create table fn pub struct impl use mut enum interface type public private static void int string bool package func go range defer chan map readonly implements').split(' '));
const HASH_COMMENT = new Set(['py', 'python', 'bash', 'sh', 'shell', 'zsh', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'ps1', 'powershell', 'dockerfile', 'makefile', 'ini', 'conf', '']);
function highlight(code: string, lang: string): ReactNode[] {
  if (code.length > 30000) return [code];
  const l = lang.toLowerCase();
  const hash = HASH_COMMENT.has(l) ? '|#[^\\n]*' : '';
  const re = new RegExp(`(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/${hash})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|([A-Za-z_$][\\w$]*)`, 'g');
  const out: ReactNode[] = [];
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(code))) {
    if (m.index > last) out.push(code.slice(last, m.index));
    const t = m[0];
    if (m[1]) out.push(<span key={i++} className="tk-c">{t}</span>);
    else if (m[2]) out.push(<span key={i++} className="tk-s">{t}</span>);
    else if (m[3]) out.push(<span key={i++} className="tk-n">{t}</span>);
    else if (KW.has(t)) out.push(<span key={i++} className="tk-k">{t}</span>);
    else if (code[m.index + t.length] === '(') out.push(<span key={i++} className="tk-f">{t}</span>);
    else out.push(t);
    last = m.index + t.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

export function CodeBlock({ code, lang, hl }: { code: string; lang?: string; hl?: string }) {
  const [done, setDone] = useState(false);
  const [wrap, setWrap] = useState(false);
  const lines = code.split('\n').length;
  const [open, setOpen] = useState(lines <= 24);
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); } catch {
      const ta = document.createElement('textarea'); ta.value = code; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch { /* ignora */ } ta.remove();
    }
    setDone(true); setTimeout(() => setDone(false), 1500);
  };
  const isDiff = lang === 'diff' || lang === 'patch';
  const body = isDiff
    ? code.split('\n').map((l, i) => <span key={i} className={'dl ' + (l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : '')}>{l}{'\n'}</span>)
    : highlight(code, lang ?? '');
  return (
    <div className="codeblock">
      <div className="cb-h"><span>{lang || 'texto'}</span>
        <span className="cb-actions">
          <button type="button" onClick={() => setWrap(!wrap)} aria-pressed={wrap}>{wrap ? 'Linha única' : 'Quebrar linhas'}</button>
          <button type="button" onClick={copy} aria-label="Copiar código"><Icon name={done ? 'check' : 'copy'} size={16} />{done ? 'Copiado' : 'Copiar'}</button>
        </span>
      </div>
      <pre className={(wrap ? 'wrap ' : '') + (open ? '' : 'clamped')}><code>{hl && !isDiff ? mark(code, hl) : body}</code></pre>
      {lines > 24 && <button type="button" className="cb-more" onClick={() => setOpen(!open)}>{open ? 'Mostrar menos' : `Mostrar tudo (${lines} linhas)`}</button>}
    </div>
  );
}

/** Recolhe blocos muito longos com "mostrar mais". Não recolhe durante o streaming. */
export function Clamp({ children, active = true, max = 520 }: { children: ReactNode; active?: boolean; max?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => { if (active && ref.current) setTall(ref.current.scrollHeight > max + 80); });
  const clamp = active && tall && !open;
  return (
    <div className="clamp">
      <div ref={ref} className={clamp ? 'clamp-in on' : 'clamp-in'} style={clamp ? { maxHeight: max } : undefined}>{children}</div>
      {active && tall && <button type="button" className="cb-more" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Mostrar menos' : 'Mostrar mais'}</button>}
    </div>
  );
}

const rowCells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');

export function Markdown({ text, rich = false, hl }: { text: string; rich?: boolean; hl?: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0, n = 0;
  const key = () => `b${n++}`;
  const li = /^\s*([-*+]|\d+[.)])\s+/;
  const special = (s: string, nxt?: string) => /^\s*```/.test(s) || /^(#{1,4})\s/.test(s) || li.test(s) || /^\s*>/.test(s) || (s.includes('|') && nxt !== undefined && isSep(nxt)) || /^\s*([-*_])\1{2,}\s*$/.test(s);
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*```\s*([\w+.#-]*)\s*$/.exec(line);
    if (fence) {
      const buf: string[] = []; i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push(<CodeBlock key={key()} code={buf.join('\n')} lang={fence[1]} hl={hl} />);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { blocks.push(<hr key={key()} />); i++; continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { const k = key(); blocks.push(<p key={k} className={`md-h md-h${h[1].length}`}>{inline(h[2], k, rich, hl)}</p>); i++; continue; }
    if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = rowCells(line); i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(rowCells(lines[i++]));
      const k = key();
      blocks.push(<div key={k} className="tbl" tabIndex={0} role="region" aria-label="Tabela"><table><thead><tr>{head.map((c, j) => <th key={j}>{inline(c, `${k}h${j}`, rich, hl)}</th>)}</tr></thead><tbody>{rows.map((r, a) => <tr key={a}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '', `${k}${a}-${j}`, rich, hl)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      const k = key(); blocks.push(<blockquote key={k}>{buf.map((t, j) => <Fragment key={j}>{j > 0 && <br />}{inline(t, `${k}-${j}`, rich, hl)}</Fragment>)}</blockquote>); continue;
    }
    if (li.test(line)) {
      const ordered = /^\s*\d/.test(line); const items: string[] = [];
      while (i < lines.length && li.test(lines[i])) items.push(lines[i++].replace(li, ''));
      const k = key();
      const kids = items.map((t, j) => <li key={j}>{inline(t, `${k}-${j}`, rich, hl)}</li>);
      blocks.push(ordered ? <ol key={k}>{kids}</ol> : <ul key={k}>{kids}</ul>); continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !special(lines[i], lines[i + 1])) buf.push(lines[i++]);
    if (!buf.length) { buf.push(lines[i++]); }
    const k = key();
    blocks.push(<p key={k}>{buf.map((t, j) => <Fragment key={j}>{j > 0 && <br />}{inline(t, `${k}-${j}`, rich, hl)}</Fragment>)}</p>);
  }
  return <div className="md">{blocks}</div>;
}
