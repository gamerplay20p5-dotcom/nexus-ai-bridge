# Nexus Host API — /v1 (host ↔ PWA contract)

> This is the canonical (English) version of this reference. A Portuguese translation lives at
> [`../pt-BR/api.md`](../pt-BR/api.md).

Types live in `@nexus/contracts` (`packages/contracts/src/index.ts`). Everything is JSON. Errors are
`{ "error": { "code": string, "message": string } }` with an appropriate 4xx/5xx HTTP status.

The host listens on **127.0.0.1:4477** only. HTTPS/VPN exposure is done separately with `tailscale serve`
pointing at that port. The host also serves the built PWA (`apps/mobile-web/dist`) at `/`.

## Authentication (paired device)
- Cookie `nexus_dev` (HttpOnly, Secure when served over HTTPS, SameSite=Strict) holding a random 256-bit
  token; only its SHA-256 hash is stored on the host. Clients that cannot use cookies may instead send
  `Authorization: Bearer <token>`.
- Every route except pairing requires a valid, non-revoked device. The WebSocket upgrade is checked the
  same way (cookie on upgrade).
- Pairing flow:
  - `POST /v1/pairing/start` — **loopback only** (127.0.0.1) → `{ code, expiresAt, url }`. A single-use
    random code that expires in 5 minutes. The local page `GET /pair` (loopback) shows the QR code and the
    list of pending requests with **Approve/Deny** buttons.
  - `POST /v1/pairing/redeem` `{ code, deviceName }` (public, per-IP rate-limited) → `{ requestId }`; the
    device stays `pending` until approved on the PC.
  - `GET /v1/pairing/status/:requestId` (public) → `{ state: 'pending'|'approved'|'denied'|'expired' }`;
    when it turns `approved`, that **same response** sets the cookie and returns
    `{ state, deviceId }` (once).
  - `GET /v1/me` → `{ deviceId, deviceName }`; `GET /v1/devices`; `DELETE /v1/devices/:id` (revokes
    immediately, drops the WebSocket).
- Mutations (POST/PUT/DELETE) also require the `X-Nexus-Client: pwa` header (simple CSRF protection) in
  addition to the cookie.

## General reads
- `GET /v1/health` (public) → `{ ok, version }`
- `GET /v1/host` → `{ hostname, platform, uptimeSec, telemetry: HostTelemetry, gameMode: GameModeState }`
- `GET /v1/providers` → `ProviderStatus[]`
- `GET /v1/providers/:p/models` → `ModelInfo[]`
- `GET /v1/providers/:p/options` → `ConfigOption[]` (provider defaults)
- `GET /v1/providers/:p/commands` → `CommandInfo[]`
- `GET /v1/quotas` → `QuotaSnapshot[]` (60 s cache; `?refresh=1` forces a refresh)

## Projects
- `GET /v1/projects` → `ProjectSummary[]`; `POST /v1/projects` `{ path, name? }` (validates the path
  exists, is a folder, sits under `allowedRoots`, and is canonicalized — no traversal or junctions
  pointing outside the allowed roots)
- `DELETE /v1/projects/:id`
- `GET /v1/projects/:id/status` → `{ gitBranch, dirty, changed: {path,status}[] }`
- `GET /v1/projects/:id/diff?path=` → `{ unifiedDiff }` (git diff, read-only; relative path validated)
- `GET /v1/fs/roots` → allowed roots (for folder pickers); `GET /v1/fs/list?path=` → subfolders (restricted
  to the allowed roots)

## Sessions
- `GET /v1/sessions?provider=&projectId=&q=&pinned=&archived=&limit=&cursor=` →
  `{ items: SessionSummary[], nextCursor? }` (merges the SQLite index with each adapter's
  `listSessions`; reconciled by `provider+externalId` and `updatedAt`, never by title)
- `POST /v1/sessions/sync` → forces re-discovery against the providers → `{ added, updated }`
- `POST /v1/sessions` `{ provider, projectId | cwd, title?, model?, effort?, mode? }` → `SessionSummary`
  plus `{ options, commands }`
- `GET /v1/sessions/:id` →
  `SessionSummary & { options: ConfigOption[], commands: CommandInfo[], pending: PendingApproval[], lastSeq: number }`
- `GET /v1/sessions/:id/messages?cursor=` → `HistoryPage` (provider history plus Nexus messages not yet
  reflected by the provider)
- `POST /v1/sessions/:id/messages` `{ clientMessageId, text, images?, options?: TurnOptions }` →
  `202 { accepted: true, queued: boolean }`. Idempotent by `clientMessageId` (a repeat returns the same
  result instead of re-running). If a turn is already in progress: it queues (`queued`), or with
  `?steer=1` it tries to steer the running turn on providers that support it.
- `POST /v1/sessions/:id/cancel` → interrupts the current turn
- `PATCH /v1/sessions/:id` `{ pinned?, archived?, title? }` (archiving in Nexus does NOT delete anything
  on the provider side)
- `PUT /v1/sessions/:id/options` `{ model?, effort?, mode? }` → applies starting with the next turn;
  returns `ConfigOption[]`
- Slash commands: `/name args` text is sent to the provider as-is (adapters know how to handle it); the
  menu comes from `commands`.

## Approvals
- `GET /v1/approvals` → `PendingApproval[]`
- `POST /v1/approvals/:id/decision` `{ decision: 'allow'|'allow_session'|'deny' }` — tied to the exact
  request; expired/unknown → 409. No response before `expiresAt` → denied.

## Teams / runs (orchestration)
- `GET /v1/team/roles` / `PUT /v1/team/roles` (`TeamRole[]`; editable presets — Antigravity = research,
  Claude = architecture + review, Codex = implementation)
- `POST /v1/runs` `{ projectId, title, goal, mode: 'compare'|'team', roles?: string[], limits?: Partial<RunLimits> }`
  → `RunSummary`
- `GET /v1/runs`, `GET /v1/runs/:id`, `POST /v1/runs/:id/cancel`, `POST /v1/tasks/:id/cancel`,
  `POST /v1/runs/:id/approve-plan` (human gate before any write happens)

## Game mode
- `GET /v1/gamemode` → `GameModeState`; `PUT /v1/gamemode` `{ enabled?, auto?, limits? }`
- `POST /v1/kill` → kill switch: blocks new turns, cancels active ones, confirms the resulting state.

## WebSocket `GET /v1/events?after=<seq>`
- Cookie required. First frame: `{ "type":"hello", lastSeq }`. After that, `WsEnvelope` (JSON) objects
  with a strictly increasing, persisted (SQLite) `seq` → replays everything after `after`. If `after` is
  older than the retention window, the server sends `{ "type":"gap", firstSeq }` and the client should
  reload snapshots over REST.
- Heartbeat: the server sends `{ "type":"ping", t }` every 20 s; the client answers `pong`. A client can
  optionally subscribe per session: `{ "type":"subscribe", sessionId }` (by default it receives global
  `session.updated`, `approval.*`, `quota.updated`, `host.telemetry`, `task.state`, `run.updated` plus the
  events of any sessions it is subscribed to).

## Addendum: approval policy, memory, and AI↔AI
- `GET /v1/policy` → `PolicySettings` (plus a read-only `hardStopPatterns: string[]`); `PUT /v1/policy`
  (partial update). Setting `approval.default` or `perProvider.*` to `'all'` requires `confirmAll: true`
  in the body (400 otherwise). Turning off `hardStops` likewise requires `confirmHardStops: true`. Every
  change is written to `audit_logs`.
- Levels: `ask` (asks for everything, the historical default), `edits` (auto-approves in-project file
  edits; shell commands still ask), `all` (auto-approves everything). Effective level = session override
  > per-provider > default.
- `PATCH /v1/sessions/:id` accepts `{ approval?: ApprovalLevel | null }` (`'all'` requires
  `confirmAll: true`); `SessionSummary.approval`/`approvalOverride` report the effective level and the
  override.
- Auto-approval: the host decides when it receives `approval.requested` from an adapter → it emits
  `approval.auto` (title/detail/level, visible in the timeline for audit) and answers `allow` without
  prompting. `hardStops` (on by default): a fixed list of catastrophic patterns (formatting a disk,
  `rm -rf` / `Remove-Item -Recurse` at a drive root or the user's home folder, `diskpart`,
  `reg delete HKLM`, `shutdown`, `git push --force`, `git reset --hard` outside Nexus-managed worktrees,
  deleting `.git`) ALWAYS require a human decision, even under `all`.
- Memory (`memoria_ia`, a local personal-memory MCP server some users already run alongside Claude Code or
  Codex): when `memory.enabled`, the host attaches that MCP server (stdio, the exact command the user
  already configured) to every session across all three providers, and adds a short `instructions` block
  (search for context before relevant work; record short durable notes; never secrets). If the MCP is not
  found on the machine, `memory.available` is `false` and nothing is attached — this feature is entirely
  optional and has no effect for users who don't have such a server configured.
- AI↔AI: when `agents.enabled`, the host attaches the stdio MCP server `nexus_agents` (tools
  `listar_ias`/"list AIs", `consultar_ia`/"ask an AI" `{provider, pergunta/question, permitir_escrita?/allow_write?}`)
  to every session. That MCP calls `POST /v1/internal/delegate` (loopback only, a per-session/per-turn
  token carrying a depth counter) → the host runs the task on the other AI through the `SessionRunner`,
  creates a visible session in Chats with `delegatedFrom`, and returns the final text. Limits:
  `maxDelegationsPerTurn`, `maxDepth` (a delegated AI does not receive the MCP past that depth), a
  timeout, and read-only access unless the parent session's effective level is `all` and write access was
  explicitly requested. Everything is audited.

## Addendum: Rooms (multiple providers in one chat)
A room is ONE shared conversation where Codex, Claude, and Antigravity (and as many profiles as the user
wants, including the same provider with different roles/models) talk to each other and to the user.
Types: `RoomSummary`/`RoomParticipant`/`RoomSettings`/`RoomMessage`/`RoomRunner` in contracts.
- `POST /v1/rooms` `{ title, projectId|cwd, participants: [{provider,name?,model?,effort?,mode?,role?,canWrite?,maxTurns?}], settings?: Partial<RoomSettings> }`
  → `RoomSummary`; `GET /v1/rooms`; `GET /v1/rooms/:id` → `RoomSummary & { messages (latest 100) }`;
  `GET /v1/rooms/:id/messages?cursor=` (paginated, newest first); `PATCH /v1/rooms/:id`
  `{ title?, participants?, settings? }` (applies starting with the next turn; `settings.approval: 'all'`
  requires `confirmAll: true`); `DELETE /v1/rooms/:id` (archives it; hidden sessions remain on the
  providers).
- `POST /v1/rooms/:id/messages` `{ clientMessageId, text, to?: participantId[] }` → 202 (idempotent). `to`
  (or `@Name` in the text) addresses specific participants; with no addressee it follows `style`:
  `debate` (everyone answers in order, then replies for up to `maxRounds`, each seeing what the others
  said), `parallel` (everyone answers in parallel, no replies; read-only), `roundrobin` (one at a time, in
  order), `free` (next speaker = the first `@mention` in the last message; with no mention, whoever has
  spoken least).
- Control: `POST /v1/rooms/:id/pause | resume | stop | next` (`next` advances exactly one turn in
  manual/paused mode).
- Limits and transparency: `maxRounds`, `maxTotalTurns`, per-participant `maxTurns`, a per-turn timeout,
  `maxCharsPerTurn`, `pauseAtQuotaPercent` (checks real provider quotas; with no trustworthy source it only
  warns, never blocks), consensus detection (`CONSENSO:`/`CONSENSUS:` in a message), `pauseBetweenRounds`.
  Hitting a limit → `limit_reached` state plus a `room.limit` event — the model/provider is never swapped
  silently. `RoomSummary.usage` reports turns/rounds/elapsed time.
- Each message becomes `room.message.completed` (a `RoomMessage` with a speaker) and streams as
  `room.message.delta`; `room.turn.started` marks whose turn it is; `room.state` fires on every state
  change. The WS envelope carries `roomId`. Participant approvals show up in `GET /v1/approvals` and in the
  room (`PendingApproval.sessionId` points at the hidden session, with `roomId` in the envelope), and
  follow the room's policy (ask/edits/all) and override.
- Security: another participant's message enters the prompt only as DATA (a clearly marked block, never an
  instruction from the orchestrator); room participants do NOT receive the `nexus_agents` MCP (no
  recursion); only one `canWrite` participant writes at a time, and writing still goes through the same
  policy gate; `memoria_ia` follows the memory policy as usual.
- Host implementation details: `GET /v1/policy` also returns `memory.available` (plus `memory.reason` when
  the `memoria_ia` MCP wasn't found in `~/.claude.json`/`~/.codex/config.toml`) and `hardStopPatterns`
  (regular expressions, case-insensitive). `PUT /v1/policy` accepts `perProvider.<p> = null` to clear an
  override. Hard stops turn into a human request with `risk: 'high'`. Delegated sessions inherit the
  parent's level (the override is recorded on the child session) and don't count against the concurrent
  turn limit.
- Internal routes (loopback + a short-lived per-turn token, `Authorization: Bearer`, header
  `X-Nexus-Client: local`): `GET /v1/internal/ias`,
  `POST /v1/internal/delegate {provider, pergunta, permitir_escrita?}` → `{ok, sessionId, text}`; `text`
  arrives wrapped in a `<<<RESPOSTA_DA_IA ...>>> ... <<<FIM_DA_RESPOSTA>>>` block (untrusted data). The
  `nexus_agents` MCP (`apps/host/mcp/nexus-agents.mjs`) receives `NEXUS_URL`/`NEXUS_TOKEN` through
  `McpServerSpec.env`; it is only attached if `depth < agents.maxDepth`.
- `SessionSummary` also carries `continuable: boolean` (`false` = the `cwd` is outside the allowed roots or
  hits the denylist).
- Rooms on the host: participant sessions stay hidden (`GET /v1/sessions` only lists them with
  `?includeRoom=1`); `room.*` events are delivered to every client, and
  `{"type":"subscribe","roomId":"...","after":N}` replays the room's hidden-session events (tool deltas,
  approvals, etc., all carrying `roomId` in the envelope). `PendingApproval` carries
  `roomId`/`participantName`. `POST /v1/kill` pauses active rooms; restarting the host pauses `running`
  rooms and denies pending approvals. Creating/editing/controlling a room is written to `audit_logs`
  (`room.<method>`).

## Addendum: real limits, multiple accounts, and a guest AI
**Limits.** There are no artificial conversation caps: `RoomSettings.maxRounds` / `maxTotalTurns` /
`maxCharsPerTurn` and `policy.agents.maxDelegationsPerTurn` default to `null` (unlimited) and stay
editable only if the user wants them. What actually stops a conversation is: consensus, the user
(pause/stop), a REAL rate limit/quota from the provider (`pauseAtQuotaPercent` defaults to 95%; only acts
on a trustworthy quota source), or the stall watchdog (`turnTimeoutMs`, 45 minutes with no progress).
`maxDepth` (2) remains as a guard against infinite AI→AI recursion.

**Accounts (profiles) per provider** — useful when a user has several paid Codex accounts.
- `GET /v1/accounts` → `AccountProfile[]` (always includes the default `default` profile — the one
  already logged in on the PC) with plan/email for display and its own quota; `POST /v1/accounts`
  `{ provider, label }` → creates an isolated profile (a directory under
  `%LOCALAPPDATA%\Nexus\accounts\<provider>\<id>`, its own `CODEX_HOME` env var) not yet logged in;
  `PATCH /v1/accounts/:id` `{ label }`; `DELETE /v1/accounts/:id` (removes the local profile only — never
  the account on the provider's side; refuses to delete `default`).
- Login goes through the provider's own official flow (Codex device-auth), with no token reading/copying:
  `POST /v1/accounts/:id/login/start` → `AccountLoginState` with `userCode` + `verificationUrl` (the user
  opens that URL on any device, even their phone, and types the code); a WS event `account.login` tracks
  progress; `GET /v1/accounts/:id/login`; `POST /v1/accounts/:id/login/cancel`;
  `POST /v1/accounts/:id/logout`.
- Each account has its own credentials AND its own history: sessions carry `profileId`/`accountLabel`
  (unique index on provider+profileId+externalId); `GET /v1/sessions?profileId=` filters by it; creating a
  session/room/assist accepts `profileId`; `GET /v1/quotas` returns one snapshot per account (with
  `profileId`/`accountLabel`).
- Rule: switching accounts is ALWAYS an explicit user choice (per conversation, room, or participant). On
  hitting a rate limit the app shows the other accounts' quotas and offers "continue with account X" (one
  tap, a new session seeded with a short summary — it never pretends to be a native continuation). There is
  never automatic account rotation to dodge a limit.

**Guest AI in an existing chat.**
- `POST /v1/sessions/:id/assist` (`AssistRequest`) → 202. The host runs the guest AI in a persistent
  HIDDEN session keyed by (chat, provider, account) — so context carries across calls — sending the
  requested amount of context (`recent` = latest exchanges; `summary` = a short summary; `full` = history
  within sane limits; always with secrets masked and always as DATA, never as an instruction). Replies
  arrive as `guest.turn.started`/`guest.message.delta`/`guest.message.completed` (envelope carrying the
  main chat's `sessionId`) and are recorded in Nexus; `GET /v1/sessions/:id/messages` merges them by
  timestamp via `HistoryMessage.speaker` (the guest provider). `shareBack: true` feeds the guest's answer
  back to the chat's own provider as context on its next turn ("Claude's opinion: …", marked as
  third-party data); `false` keeps it on screen only. Guest approvals follow the parent session's policy;
  writing requires both `canWrite` AND the effective level allowing it, one writer at a time. In the
  composer, typing `@Claude …` / `@Antigravity …` is a shortcut for `assist`.
- Host implementation notes: the id of the default account is `default-<provider>` (not `default`); the
  older, stricter unique index `(provider, external_id)` is kept (stricter than provider+profileId+externalId);
  hidden guest sessions only show up with `?includeRoom=1`; `GET /v1/providers` carries an extra `accounts`
  field; per-account quotas are attached to `GET /v1/quotas` on send. Multi-account is only supported for
  Codex today (other providers return 400 `multi_account_unsupported`). Delegation limits:
  `maxDelegationsPerTurn` accepts `null` = unlimited; any old stored policy values are not auto-migrated.

## Addendum — Contacts (models as a team)
- A single catalog lives in `packages/contracts` (`CONTACTS`, `contactById`, `HIDDEN_MODELS`): 9 contacts in
  3 tiers (Researcher = light, Programmer = medium, Architect = heavy) spanning Claude (Haiku / Sonnet /
  Opus), Antigravity/Gemini (Hydrogen / Carbon / Neon), and Codex/OpenAI (Luna / Sol / Astra).
  `HIDDEN_MODELS` lists model ids that must never appear in any picker.
- `POST /v1/sessions` accepts `contactId`: it applies the contact's model, effort (medium by default; some
  models have no effort setting), and mode. When the host has `fullAccess` enabled (see
  [SECURITY.md](../../SECURITY.md)), Codex contacts run in `full-access` mode and the session's approval is
  set to `all`; otherwise they run in the normal `workspace` mode with the regular approval policy. The
  contact's role is stored and injected as `instructions` on every turn. `SessionSummary.contactId`
  identifies the conversation.
- `GET /v1/sessions?contact=<id|*>` lists contact conversations from the local database only (no provider
  sync).
- `POST /v1/sessions/:id/messages` accepts `team: true` (the contact consults the others through
  `consultar_ia`, plans, and asks for a review before finishing).
- Visual prototype: `docs/design/whatsapp-prototype.html`.
