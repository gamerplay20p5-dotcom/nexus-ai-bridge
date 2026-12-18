import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { AssistRequest, ProviderId } from '@nexus/contracts';
import { PROVIDERS } from '@nexus/contracts';
import { api } from '../api';
import { patchLive, toast } from '../hub';
import { uuid } from '../store';
import { Icon, PROVIDER_LABEL, Seg, Sheet, Switch } from '../ui';
import { AccountSelect } from '../screens/Accounts';

const SHORTCUTS = [
  { label: 'Revisar o que foi feito', prompt: 'Revise o que foi feito nesta conversa. Aponte erros, riscos e o que eu deveria checar antes de aceitar.' },
  { label: 'Segunda opinião', prompt: 'Dê uma segunda opinião sobre a abordagem atual. O que você faria diferente e por quê?' },
  { label: 'Pesquisar', prompt: 'Pesquise alternativas e boas práticas para o que estamos fazendo e resuma o que for relevante.' },
  { label: 'Sugerir testes', prompt: 'Sugira os testes mais importantes para o que foi implementado, com casos de borda.' },
];
const CONTEXTS: { value: AssistRequest['context']; label: string; hint: string }[] = [
  { value: 'none', label: 'Nenhum', hint: 'A IA recebe só o seu pedido.' },
  { value: 'summary', label: 'Resumo', hint: 'Um resumo curto da conversa.' },
  { value: 'recent', label: 'Recente', hint: 'As últimas trocas da conversa.' },
  { value: 'full', label: 'Completo', hint: 'Todo o histórico, dentro de limites razoáveis. Gasta mais cota.' },
];

export function AssistSheet({ sessionId, owner, initialProvider, initialPrompt, onClose }: { sessionId: string; owner: ProviderId; initialProvider?: ProviderId; initialPrompt?: string; onClose: () => void }) {
  const [provider, setProvider] = useState<ProviderId>(initialProvider ?? PROVIDERS.find((p) => p !== owner) ?? 'claude');
  const [profileId, setProfileId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [context, setContext] = useState<AssistRequest['context']>('recent');
  const [shareBack, setShareBack] = useState(true);
  const [canWrite, setCanWrite] = useState(false);
  const [sel, setSel] = useState<Record<string, string>>({});
  const opts = useQuery({ queryKey: ['options', provider], queryFn: () => api.options(provider), staleTime: 60_000 });
  const send = useMutation({
    mutationFn: () => {
      const requestId = uuid();
      const pick = (c: string) => { const o = opts.data?.find((x) => x.category === c); return o ? sel[o.id] : undefined; };
      const body: AssistRequest = { requestId, provider, profileId, model: pick('model'), effort: pick('effort'), mode: pick('mode'), prompt: prompt.trim(), context, shareBack, canWrite: canWrite || undefined };
      patchLive(sessionId, (l) => ({ ...l, items: [...l.items, { k: 'guest', id: requestId, requestId, guest: { provider, profileId: profileId ?? undefined, name: PROVIDER_LABEL[provider], guest: true }, text: '', done: false, ts: Date.now() }] }));
      return api.assist(sessionId, body).then(() => requestId);
    },
    onSuccess: () => { toast(`Pedido enviado ao ${PROVIDER_LABEL[provider]}. A resposta aparece nesta conversa.`, 'ok'); onClose(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const ownerName = PROVIDER_LABEL[owner];
  return (
    <Sheet title="Chamar outra IA" onClose={onClose} footer={<button className="btn primary block" disabled={!prompt.trim() || send.isPending} onClick={() => send.mutate()}>{send.isPending ? 'Enviando…' : `Pedir ao ${PROVIDER_LABEL[provider]}`}</button>}>
      <div className="form">
        <div className="field"><span>Quem chamar</span>
          <Seg<ProviderId> label="IA convidada" value={provider} onChange={(p) => { setProvider(p); setProfileId(null); setSel({}); }} options={PROVIDERS.map((p) => ({ value: p, label: PROVIDER_LABEL[p] }))} /></div>
        <AccountSelect provider={provider} value={profileId} onChange={setProfileId} />
        <div className="cfg-grid">{opts.data?.filter((o) => ['model', 'effort', 'mode'].includes(o.category)).map((o) => (
          <label key={o.id} className="optsel"><span>{o.name}</span><select aria-label={o.name} value={sel[o.id] ?? o.currentValue ?? ''} onChange={(e) => setSel({ ...sel, [o.id]: e.target.value })}>{o.options.map((x) => <option key={x.value} value={x.value}>{x.name}</option>)}</select></label>
        ))}</div>
        <div className="field"><span>O que pedir</span>
          <div className="preset-row">{SHORTCUTS.map((s) => <button type="button" key={s.label} className="fchip" onClick={() => setPrompt(s.prompt)}>{s.label}</button>)}</div>
          <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={`Ex.: veja se o ${ownerName} esqueceu algum caso de borda`} aria-label="O que pedir" />
        </div>
        <div className="field"><span>Quanto da conversa enviar</span>
          <Seg<AssistRequest['context']> label="Contexto" value={context} onChange={setContext} options={CONTEXTS.map((c) => ({ value: c.value, label: c.label }))} />
          <small className="hint">{CONTEXTS.find((c) => c.value === context)?.hint}</small></div>
        <div className="kv"><span>Devolver a resposta ao {ownerName}</span><Switch label={`Devolver a resposta ao ${ownerName}`} checked={shareBack} onChange={setShareBack} /></div>
        <p className="hint">{shareBack ? `O parecer entra no próximo turno do ${ownerName} como contexto de terceiro.` : 'A resposta fica só na tela, sem ir para o ' + ownerName + '.'}</p>
        <div className="kv"><span>Pode escrever no projeto</span><Switch label="Pode escrever" checked={canWrite} onChange={setCanWrite} /></div>
        {canWrite && <p className="hint warn-t"><Icon name="warn" size={14} /> A IA convidada poderá editar arquivos. Só uma IA escreve por vez e vale o nível de aprovação desta conversa.</p>}
      </div>
    </Sheet>
  );
}
