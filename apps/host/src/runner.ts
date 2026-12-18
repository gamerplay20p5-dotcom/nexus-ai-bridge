import type { ConfigOption, SessionRunner, TaskResult } from '../../../packages/contracts/src/index.ts';
import type { SessionManager } from './sessions.ts';
import { errMsg, uuid } from './util.ts';

const READ_ONLY_HINTS = ['plan', 'read-only', 'readonly', ':read-only', 'read_only'];

export function pickReadOnlyMode(options: ConfigOption[]): string | undefined {
  const mode = options.find((o) => o.category === 'mode');
  if (!mode) return undefined;
  for (const h of READ_ONLY_HINTS) {
    const hit = mode.options.find((o) => o.value.toLowerCase() === h);
    if (hit) return hit.value;
  }
  return undefined;
}

/** Executor usado pelo orquestrador: cria sessão real e executa um turno, passando pelo fluxo normal de aprovações. */
export function createSessionRunner(sessions: SessionManager): SessionRunner {
  return {
    async runTurn(args): Promise<TaskResult> {
      try {
        const options = { ...args.options };
        if (args.readOnly && !options.mode) {
          const a = sessions.adapters.get(args.provider);
          const opts = a ? await a.getConfigOptions().catch(() => []) : [];
          const m = pickReadOnlyMode(opts);
          if (m) options.mode = m;
        }
        const created = await sessions.create({ provider: args.provider, profileId: (args as { profileId?: string | null }).profileId ?? null, cwd: args.cwd, title: args.title, ...options });
        args.onSession?.(created.id);
        if (args.signal.aborted) return { ok: false, text: '', error: 'cancelado' };
        const done = new Promise<{ status: string; text: string; error?: string }>((resolve) => {
          void sessions.send(created.id, { clientMessageId: `run-${uuid()}`, text: args.prompt, options }, { onDone: resolve }).catch((e) =>
            resolve({ status: 'failed', text: '', error: errMsg(e) }),
          );
        });
        const onAbort = () => { void sessions.cancel(created.id).catch(() => undefined); };
        args.signal.addEventListener('abort', onAbort, { once: true });
        const r = await done;
        args.signal.removeEventListener('abort', onAbort);
        return { ok: r.status === 'completed', text: r.text, error: r.status === 'completed' ? undefined : r.error ?? r.status };
      } catch (e) {
        return { ok: false, text: '', error: errMsg(e) };
      }
    },
  };
}
