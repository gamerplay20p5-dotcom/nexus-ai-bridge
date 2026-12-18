// FakeAdapter SOMENTE para testes do host.
import type {
  AgentAdapter, AgentEvent, Decision, ProviderId, ProviderSession, SessionRef, StartSession, TurnOptions, UserInput,
} from '../../../packages/contracts/src/index.ts';

const caps = { list: true, history: true, resume: true, liveAttach: false, approvals: true, cancel: true, steer: false, models: true, quota: true, usage: false, attachments: false, fork: false, commands: true };

export class FakeAdapter implements AgentAdapter {
  id: ProviderId;
  sessions: ProviderSession[] = [];
  sendCalls: { ref: SessionRef; text: string; opts: TurnOptions }[] = [];
  active = 0;
  maxActive = 0;
  approvals = new Map<string, (d: Decision) => void>();
  decisions: { id: string; d: Decision }[] = [];
  canceled = 0;
  n = 0;
  approveNext = false;
  hangNext = false;
  delayMs = 0;
  profileId?: string;
  env?: Record<string, string>;
  loggedIn: boolean | 'unknown' = true;
  listCalls = 0;
  loginDone: ((s: any) => void) | null = null;
  loggedOut = false;
  constructor(id: ProviderId = 'codex', opts: { profileId?: string; env?: Record<string, string> } = {}) { this.id = id; this.profileId = opts.profileId; this.env = opts.env; }
  async accountInfo() { return { loggedIn: this.loggedIn, plan: 'plus', email: 'a@b.c' }; }
  async beginLogin() {
    const state = { state: 'pending' as const, userCode: 'ABCD-1234', verificationUrl: 'https://example.test/device', expiresAt: Date.now() + 600000 };
    const done = new Promise<any>((res) => { this.loginDone = res; });
    return { state, cancel: () => this.loginDone?.({ state: 'canceled' }), done };
  }
  async logout() { this.loggedOut = true; this.loggedIn = false; }

  async detect() { return { provider: this.id, installed: true, loggedIn: true as const, capabilities: caps }; }
  async listSessions() { this.listCalls++; return this.sessions; }
  async getHistory() { return { messages: [] }; }
  async start(input: StartSession) {
    const ref: SessionRef = { provider: this.id, externalId: `fake-${++this.n}`, cwd: input.cwd };
    return {
      ref,
      options: [{ id: 'model', category: 'model' as const, name: 'Modelo', currentValue: input.model ?? 'm1', options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }] }],
      commands: [{ name: 'compact', description: 'x', source: 'slash' as const }],
    };
  }
  async getConfigOptions() {
    return [{ id: 'model', category: 'model' as const, name: 'Modelo', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }] }];
  }
  async listCommands() { return [{ name: 'compact', description: 'x', source: 'slash' as const }]; }
  async listModels() { return [{ id: 'm1', name: 'M1' }]; }
  async quota() { return { provider: this.id, source: 'unknown' as const, measuredAt: Date.now(), windows: [] }; }
  async cancel() { this.canceled++; }
  async respondApproval(_ref: SessionRef, approvalId: string, d: Decision) {
    this.decisions.push({ id: approvalId, d });
    this.approvals.get(approvalId)?.(d);
  }
  async shutdown() {}

  async *send(ref: SessionRef, input: UserInput, opts: TurnOptions, signal: AbortSignal): AsyncIterable<AgentEvent> {
    this.sendCalls.push({ ref, text: input.text, opts });
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      yield { type: 'turn.started' };
      const text = input.text;
      const wantApprove = this.approveNext; if (wantApprove) this.approveNext = false;
      const wantHang = this.hangNext; if (wantHang) this.hangNext = false;
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      if (text.startsWith('approve') || wantApprove) {
        const id = `ap-${this.sendCalls.length}`;
        const [, kind = 'command', detail = 'echo oi'] = text.split('|');
        yield { type: 'approval.requested', request: { approvalId: id, kind: kind as 'command', title: 'Executar', detail, risk: 'low' } };
        const d = await new Promise<Decision>((res) => {
          this.approvals.set(id, res);
          signal.addEventListener('abort', () => res('deny'), { once: true });
        });
        yield { type: 'message.completed', messageId: 'm-a', text: `decision:${d}` };
      } else if (text.startsWith('hang') || wantHang) {
        await new Promise<void>((res) => signal.addEventListener('abort', () => res(), { once: true }));
        yield { type: 'turn.completed', status: 'interrupted' };
        return;
      } else if (text.startsWith('slow')) {
        await new Promise((r) => setTimeout(r, 150));
        yield { type: 'message.completed', messageId: `m-${this.sendCalls.length}`, text: `slow:${text}` };
      } else {
        yield { type: 'message.delta', messageId: 'm1', text: 'Hel' };
        yield { type: 'message.delta', messageId: 'm1', text: 'lo' };
        yield { type: 'message.completed', messageId: `m1-${this.sendCalls.length}`, text: `Hello ${text}` };
      }
      yield { type: 'turn.completed', status: 'completed' };
    } finally {
      this.active--;
    }
  }
}
