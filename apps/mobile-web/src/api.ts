import type {
  AccountLoginState, AccountProfile, AssistRequest, RoomMessage, RoomParticipant, RoomSettings, RoomSummary, ApprovalLevel, PolicySettings, CommandInfo, ConfigOption, Decision, GameModeState, HistoryPage, HostTelemetry, ModelInfo, PendingApproval,
  ProjectSummary, ProviderStatus, QuotaSnapshot, RunLimits, RunSummary, SessionSummary, TeamRole, TurnOptions,
} from '@nexus/contracts';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Listener = () => void;
const unauthListeners = new Set<Listener>();
export const onUnauthorized = (fn: Listener) => { unauthListeners.add(fn); return () => { unauthListeners.delete(fn); }; };

export async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['X-Nexus-Client'] = 'pwa';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'network', 'Sem conexão com o PC.');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = undefined;
  try { data = text ? JSON.parse(text) : undefined; } catch { /* corpo não-JSON */ }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | undefined)?.error;
    if (res.status === 401 && !path.startsWith('/v1/pairing')) unauthListeners.forEach((f) => f());
    throw new ApiError(res.status, err?.code ?? 'http_' + res.status, err?.message ?? `Erro ${res.status}`);
  }
  return data as T;
}
const get = <T,>(p: string) => request<T>('GET', p);

const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? '?' + s : '';
};

export type SessionDetail = SessionSummary & { options: ConfigOption[]; commands: CommandInfo[]; pending: PendingApproval[]; lastSeq: number };
export type DeviceInfo = { id: string; name: string; createdAt?: number; lastSeenAt?: number; current?: boolean; revoked?: boolean };
export type HostInfo = { hostname: string; platform: string; uptimeSec: number; telemetry: HostTelemetry; gameMode: GameModeState };
export type ProjectStatus = { gitBranch?: string; dirty: boolean; changed: { path: string; status: string }[] };
export type FsEntry = { name: string; path: string };
export type PolicyView = PolicySettings & { hardStopPatterns?: string[]; memory: PolicySettings['memory'] & { available?: boolean; reason?: string } };
export type RoomDetail = RoomSummary & { messages: RoomMessage[] };
export type PolicyPatch = {
  approval?: Partial<PolicySettings['approval']>; memory?: Partial<PolicySettings['memory']>; agents?: Partial<PolicySettings['agents']>;
  confirmAll?: boolean; confirmHardStops?: boolean;
};
export type NewSessionInput = { provider: string; projectId?: string; cwd?: string; title?: string; profileId?: string | null; contactId?: string } & TurnOptions;

export const api = {
  health: () => get<{ ok: boolean; version: string }>('/v1/health'),
  me: () => get<{ deviceId: string; deviceName: string }>('/v1/me'),
  devices: () => get<DeviceInfo[]>('/v1/devices'),
  revokeDevice: (id: string) => request<void>('DELETE', `/v1/devices/${encodeURIComponent(id)}`),
  host: () => get<HostInfo>('/v1/host'),
  providers: () => get<ProviderStatus[]>('/v1/providers'),
  models: (p: string) => get<ModelInfo[]>(`/v1/providers/${p}/models`),
  options: (p: string) => get<ConfigOption[]>(`/v1/providers/${p}/options`),
  commands: (p: string) => get<CommandInfo[]>(`/v1/providers/${p}/commands`),
  quotas: (refresh = false) => get<QuotaSnapshot[]>('/v1/quotas' + (refresh ? '?refresh=1' : '')),
  projects: () => get<ProjectSummary[]>('/v1/projects'),
  addProject: (path: string, name?: string) => request<ProjectSummary>('POST', '/v1/projects', { path, name }),
  delProject: (id: string) => request<void>('DELETE', `/v1/projects/${encodeURIComponent(id)}`),
  projectStatus: (id: string) => get<ProjectStatus>(`/v1/projects/${encodeURIComponent(id)}/status`),
  projectDiff: (id: string, path: string) => get<{ unifiedDiff: string }>(`/v1/projects/${encodeURIComponent(id)}/diff${qs({ path })}`),
  fsRoots: () => get<FsEntry[] | string[]>('/v1/fs/roots'),
  fsList: (path: string) => get<FsEntry[] | { entries: FsEntry[] } | string[]>('/v1/fs/list' + qs({ path })),
  sessions: (f: { profileId?: string; provider?: string; projectId?: string; q?: string; pinned?: boolean; archived?: boolean; limit?: number; cursor?: string; contact?: string }) =>
    get<{ items: SessionSummary[]; nextCursor?: string }>('/v1/sessions' + qs(f)),
  syncSessions: () => request<{ added: number; updated: number }>('POST', '/v1/sessions/sync'),
  createSession: (i: NewSessionInput) => request<SessionDetail>('POST', '/v1/sessions', i),
  session: (id: string) => get<SessionDetail>(`/v1/sessions/${encodeURIComponent(id)}`),
  messages: (id: string, cursor?: string) => get<HistoryPage>(`/v1/sessions/${encodeURIComponent(id)}/messages${qs({ cursor })}`),
  send: (id: string, body: { clientMessageId: string; text: string; images?: { mime: string; dataBase64: string }[]; options?: TurnOptions; team?: boolean }, steer = false) =>
    request<{ accepted: boolean; queued: boolean }>('POST', `/v1/sessions/${encodeURIComponent(id)}/messages${steer ? '?steer=1' : ''}`, body),
  cancel: (id: string) => request<void>('POST', `/v1/sessions/${encodeURIComponent(id)}/cancel`),
  patchSession: (id: string, b: { pinned?: boolean; archived?: boolean; title?: string; approval?: ApprovalLevel | null; confirmAll?: boolean }) => request<SessionSummary>('PATCH', `/v1/sessions/${encodeURIComponent(id)}`, b),
  putOptions: (id: string, b: TurnOptions) => request<ConfigOption[]>('PUT', `/v1/sessions/${encodeURIComponent(id)}/options`, b),
  approvals: () => get<PendingApproval[]>('/v1/approvals'),
  decide: (id: string, decision: Decision) => request<void>('POST', `/v1/approvals/${encodeURIComponent(id)}/decision`, { decision }),
  roles: () => get<TeamRole[]>('/v1/team/roles'),
  putRoles: (r: TeamRole[]) => request<TeamRole[]>('PUT', '/v1/team/roles', r),
  runs: () => get<RunSummary[]>('/v1/runs'),
  run: (id: string) => get<RunSummary>(`/v1/runs/${encodeURIComponent(id)}`),
  createRun: (b: { projectId: string; title: string; goal: string; mode: 'compare' | 'team'; roles?: string[]; limits?: Partial<RunLimits> }) => request<RunSummary>('POST', '/v1/runs', b),
  cancelRun: (id: string) => request<void>('POST', `/v1/runs/${encodeURIComponent(id)}/cancel`),
  cancelTask: (id: string) => request<void>('POST', `/v1/tasks/${encodeURIComponent(id)}/cancel`),
  approvePlan: (id: string) => request<void>('POST', `/v1/runs/${encodeURIComponent(id)}/approve-plan`),
  gamemode: () => get<GameModeState>('/v1/gamemode'),
  putGamemode: (b: { enabled?: boolean; auto?: boolean; limits?: Partial<GameModeState['limits']> }) => request<GameModeState>('PUT', '/v1/gamemode', b),
  kill: () => request<unknown>('POST', '/v1/kill'),
  rooms: () => get<RoomSummary[]>('/v1/rooms'),
  room: (id: string) => get<RoomDetail>(`/v1/rooms/${encodeURIComponent(id)}`),
  createRoom: (b: { title: string; projectId?: string; cwd?: string; participants: Partial<RoomParticipant>[]; settings?: Partial<RoomSettings>; confirmAll?: boolean }) => request<RoomSummary>('POST', '/v1/rooms', b),
  patchRoom: (id: string, b: { title?: string; participants?: Partial<RoomParticipant>[]; settings?: Partial<RoomSettings>; confirmAll?: boolean }) => request<RoomSummary>('PATCH', `/v1/rooms/${encodeURIComponent(id)}`, b),
  delRoom: (id: string) => request<void>('DELETE', `/v1/rooms/${encodeURIComponent(id)}`),
  roomSend: (id: string, b: { clientMessageId: string; text: string; to?: string[] }) => request<unknown>('POST', `/v1/rooms/${encodeURIComponent(id)}/messages`, b),
  roomCtl: (id: string, a: 'pause' | 'resume' | 'stop' | 'next') => request<unknown>('POST', `/v1/rooms/${encodeURIComponent(id)}/${a}`),
  accounts: () => get<AccountProfile[]>('/v1/accounts'),
  createAccount: (b: { provider: string; label: string }) => request<AccountProfile>('POST', '/v1/accounts', b),
  patchAccount: (id: string, b: { label: string }) => request<AccountProfile>('PATCH', `/v1/accounts/${encodeURIComponent(id)}`, b),
  delAccount: (id: string) => request<void>('DELETE', `/v1/accounts/${encodeURIComponent(id)}`),
  loginStart: (id: string) => request<AccountLoginState>('POST', `/v1/accounts/${encodeURIComponent(id)}/login/start`),
  loginGet: (id: string) => get<AccountLoginState>(`/v1/accounts/${encodeURIComponent(id)}/login`),
  loginCancel: (id: string) => request<unknown>('POST', `/v1/accounts/${encodeURIComponent(id)}/login/cancel`),
  logout: (id: string) => request<unknown>('POST', `/v1/accounts/${encodeURIComponent(id)}/logout`),
  assist: (id: string, b: AssistRequest) => request<unknown>('POST', `/v1/sessions/${encodeURIComponent(id)}/assist`, b),
  policy: () => get<PolicyView>('/v1/policy'),
  putPolicy: (b: PolicyPatch) => request<PolicyView>('PUT', '/v1/policy', b),
  pairRedeem: (code: string, deviceName: string) => request<{ requestId: string }>('POST', '/v1/pairing/redeem', { code, deviceName }),
  pairStatus: (rid: string) => get<{ state: 'pending' | 'approved' | 'denied' | 'expired'; deviceId?: string }>(`/v1/pairing/status/${encodeURIComponent(rid)}`),
};

/** Normaliza respostas de fs/roots e fs/list (o contrato não fixa o formato). */
export function toFsEntries(x: unknown): FsEntry[] {
  const arr: unknown[] = Array.isArray(x) ? x : Array.isArray((x as { entries?: unknown[] })?.entries) ? (x as { entries: unknown[] }).entries : [];
  return arr.map((e) => {
    if (typeof e === 'string') return { name: e.split(/[\\/]/).filter(Boolean).pop() ?? e, path: e };
    const o = e as { name?: string; path?: string };
    const path = o.path ?? o.name ?? '';
    return { name: o.name ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path, path };
  });
}
