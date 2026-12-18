import { useState } from 'react';
import { Icon } from './ui';

type DLine = { t: 'add' | 'del' | 'ctx' | 'hunk' | 'meta'; o?: number; n?: number; text: string };
type DFile = { path: string; add: number; del: number; lines: DLine[] };

export function parseDiff(diff: string): DFile[] {
  const files: DFile[] = [];
  let cur: DFile | null = null;
  let o = 0, n = 0;
  const start = (path: string) => { cur = { path, add: 0, del: 0, lines: [] }; files.push(cur); };
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git')) { const m = / b\/(.+)$/.exec(raw); start(m?.[1] ?? raw.slice(11)); continue; }
    if (!cur) { if (raw.startsWith('--- ') || raw.startsWith('+++ ') || raw.startsWith('@@')) start((raw.startsWith('+++ ') ? raw.slice(4) : 'alterações').replace(/^b\//, '')); else continue; }
    const f = cur as unknown as DFile;
    if (raw.startsWith('+++ ')) { const p = raw.slice(4).replace(/^b\//, ''); if (p !== '/dev/null') f.path = p; continue; }
    if (raw.startsWith('--- ') || raw.startsWith('index ') || raw.startsWith('new file') || raw.startsWith('deleted file') || raw.startsWith('similarity') || raw.startsWith('rename ')) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (h) { o = Number(h[1]); n = Number(h[2]); f.lines.push({ t: 'hunk', text: `@@ ${h[3].trim() || `linha ${n}`}` }); continue; }
    if (raw.startsWith('+')) { f.add++; f.lines.push({ t: 'add', n: n++, text: raw.slice(1) }); }
    else if (raw.startsWith('-')) { f.del++; f.lines.push({ t: 'del', o: o++, text: raw.slice(1) }); }
    else if (raw.startsWith('\\')) f.lines.push({ t: 'meta', text: raw });
    else if (raw !== '' || f.lines.length) { f.lines.push({ t: 'ctx', o: o++, n: n++, text: raw.startsWith(' ') ? raw.slice(1) : raw }); }
  }
  return files;
}

function FileDiff({ f, defaultOpen }: { f: DFile; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '';
  const name = f.path.slice(dir.length);
  return (
    <div className="dfile">
      <button type="button" className="dfile-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="down" size={16} className={'chev' + (open ? ' open' : '')} />
        <span className="dfile-p"><span className="dir">{dir}</span><b>{name}</b></span>
        <span className="add">+{f.add}</span><span className="del">−{f.del}</span>
      </button>
      {open && (
        <div className="dbody" tabIndex={0} aria-label={`Diferenças em ${f.path}`}>
          {f.lines.map((l, i) => l.t === 'hunk' ? <div key={i} className="dl hunk"><i /><i /><span>{l.text}</span></div>
            : <div key={i} className={'dl ' + l.t}><i>{l.o ?? ''}</i><i>{l.n ?? ''}</i><b aria-hidden="true">{l.t === 'add' ? '+' : l.t === 'del' ? '−' : ''}</b><span>{l.text || ' '}</span></div>)}
        </div>
      )}
    </div>
  );
}

export function DiffFiles({ diff }: { diff: string }) {
  const files = parseDiff(diff);
  if (!files.length) return <pre className="tool-out">{diff}</pre>;
  return <div className="diffs">{files.map((f, i) => <FileDiff key={f.path + i} f={f} defaultOpen={files.length <= 2} />)}</div>;
}

/** Usado em Projetos. */
export function DiffView({ diff }: { diff: string; maxHeight?: number }) { return <DiffFiles diff={diff} />; }
