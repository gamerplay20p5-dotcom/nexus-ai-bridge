import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Contact, ContactTier, ProviderId, RoomParticipant } from '@nexus/contracts';
import { CONTACTS } from '@nexus/contracts';
import { api } from './api';
import { toast } from './hub';
import { nav } from './ui';
import { createStore } from './store';

export const TIER_LABEL: Record<ContactTier, { plural: string; hint: string; icon: string }> = {
  leve: { plural: 'Pesquisadores', hint: 'leves e baratos', icon: '⌕' },
  medio: { plural: 'Programadores', hint: 'dia a dia', icon: '⚙' },
  pesado: { plural: 'Arquitetos', hint: 'momentos pesados', icon: '★' },
};
export const FAMILY: Record<ProviderId, string> = { claude: 'Claude', antigravity: 'Gemini', codex: 'OpenAI' };

/** Contato que corresponde a um provedor+modelo (ex.: participante de sala). */
export const contactOf = (provider: ProviderId, model?: string | null): Contact | undefined =>
  CONTACTS.find((c) => c.provider === provider && (c.model === model || (model ? model.toLowerCase().includes(c.id.split('-')[1]!) : false)));

export function Avatar({ provider, name, tier, size = 50 }: { provider: ProviderId; name: string; tier?: ContactTier; size?: number }) {
  return (
    <span className={`av p-${provider}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
      {tier && size >= 40 && <i className="av-tier">{TIER_LABEL[tier].icon}</i>}
    </span>
  );
}
export function ContactAvatar({ c, size }: { c: Contact; size?: number }) { return <Avatar provider={c.provider} name={c.name} tier={c.tier} size={size} />; }

export function GroupAvatar({ members, size = 50 }: { members: { provider: ProviderId; name: string }[]; size?: number }) {
  const m = members.slice(0, 3); const s = Math.round(size * 0.6);
  const pos = [{ left: 0, top: 0 }, { right: 0, top: Math.round(size * 0.12) }, { left: Math.round(size * 0.18), bottom: 0 }];
  return (
    <span className="av grp" style={{ width: size, height: size }} aria-hidden="true">
      {m.length === 0 ? '👥' : m.map((x, i) => <i key={i} className={`p-${x.provider}`} style={{ width: s, height: s, fontSize: Math.round(s * 0.45), ...pos[i] }}>{x.name.slice(0, 1).toUpperCase()}</i>)}
    </span>
  );
}

// ---- projeto escolhido para as conversas com contatos ----
export const pickedProject = createStore<string>(localStorage.getItem('nexus.project') ?? '');
export function setPickedProject(id: string) { localStorage.setItem('nexus.project', id); pickedProject.set(id); }

// ---- ajustes por contato (modelo/esforço), guardados no aparelho ----
export type ContactPrefs = { model?: string; effort?: string };
const prefsKey = (id: string) => 'nexus.contact.' + id;
export const getPrefs = (id: string): ContactPrefs => { try { return JSON.parse(localStorage.getItem(prefsKey(id)) ?? '{}'); } catch { return {}; } };
export const setPrefs = (id: string, p: ContactPrefs) => localStorage.setItem(prefsKey(id), JSON.stringify(p));

/** Abre (ou cria no primeiro toque) a conversa individual com o contato no projeto escolhido. */
export async function openContact(c: Contact, projectId: string): Promise<void> {
  const found = await api.sessions({ projectId, contact: c.id, limit: 1 });
  if (found.items[0]) { nav('/chats/' + encodeURIComponent(found.items[0].id)); return; }
  const p = getPrefs(c.id);
  const s = await api.createSession({ provider: c.provider, projectId, contactId: c.id, ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) });
  nav('/chats/' + encodeURIComponent(s.id));
}

export function participantFor(c: Contact): Partial<RoomParticipant> {
  const p = getPrefs(c.id);
  return { provider: c.provider, name: c.name, model: p.model ?? c.model, ...(c.effort || p.effort ? { effort: p.effort ?? c.effort ?? undefined } : {}), role: `${c.title}. ${c.persona}`.slice(0, 300), canWrite: c.canWrite, enabled: true };
}

export function useOpenContact() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  return {
    busy,
    open: async (c: Contact, projectId: string) => {
      if (!projectId) { toast('Escolha um projeto primeiro.', 'warn'); return; }
      setBusy(c.id);
      try { await openContact(c, projectId); void qc.invalidateQueries({ queryKey: ['contact-sessions'] }); }
      catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
    },
  };
}
export const useContactSessions = () => useQuery({ queryKey: ['contact-sessions'], queryFn: () => api.sessions({ contact: '*', limit: 100 }), refetchInterval: 15_000 });
