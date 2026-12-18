# Capability matrix — Sprint 0 snapshot (native Windows)

> Canonical English version. Portuguese translation: [`../pt-BR/provider-matrix.md`](../pt-BR/provider-matrix.md).

Measured with small, read-only proof-of-concept scripts against each CLI (no tokens ever copied). Versions
observed at the time of writing: Codex 0.177.3, Claude Code 2.1.318 (Agent SDK 0.3.348), Antigravity
1.5.32. Newer versions of these CLIs may behave slightly differently; treat this table as a snapshot, not
a guarantee.

| Capability | Codex | Claude Code | Antigravity |
|---|---|---|---|
| Transport | `codex app-server` stdio JSON-RPC (launched as `node codex.js app-server`, no shell) | Agent SDK's `query()` | `agy acp` stdio JSON-RPC (ACP v1) |
| Login | ChatGPT (Plus plan or higher) | claude.ai | Google OAuth (`oauth-personal`) |
| List sessions | `thread/list` (paginated, filters by cwd/search/archived) | `listSessions()` | `session/list` — **only sessions created by the CLI/ACP side**, not the desktop app |
| Read history | `thread/read`, `thread/turns/list`, `thread/items/list` | `getSessionMessages()` | `session/load` (capability `load`) |
| Resume | `thread/resume` | `query({resume})` | `session/resume`, `session/load` |
| Fork | `thread/fork` | `forkSession()` | capability `fork` |
| Send a turn | `turn/start` | `query()` streaming | `session/prompt` |
| Interrupt / steer | `turn/interrupt`, `turn/steer` | `Query.interrupt()` | `session/cancel` |
| Approvals | server-to-client requests | `canUseTool` callback | `session/request_permission` |
| Models | `model/list` | `initializationResult().models` plus per-model effort levels | `session/new` → `models` and `configOptions` |
| Effort | `effort` on `turn/start` | per-model effort options | `thought_level`: low/medium/high/xhigh |
| Modes / permissions | `read-only`, `workspace-write`, `danger-full-access` sandbox modes with an `approvalPolicy` | `permissionMode` | `default`, `accept-edits`, `auto`, `plan` |
| Quotas | `account/rateLimits/read` (5h and 7-day windows, % used, plan) | usage reported by the SDK; no % quota | `agy usage --json` |
| Commands / skills | `skills/list` (skills and plugins) | `initializationResult().commands` (slash commands and skills) | `session/update` → `available_commands_update` |
| Attachments | `UserInput` with an image | image content blocks | `promptCapabilities`: image, audio, embedded context |
| MCP servers | `mcpServer/*` | `mcpServers` option | `mcpServers` in `session/new` (http) |

## Confirmed limitations
- **Antigravity desktop app vs. CLI:** conversations started in the desktop app do **not** show up in
  `session/list`. The CLI only sees sessions it created itself.
- **Claude:** `listSessions` reads Claude Code's local per-project history, not claude.ai web chats.
- **Codex:** `thread/list` reads the current profile's local Codex history, not ChatGPT web chats.
- The Antigravity CLI can expose Claude models (Opus, Sonnet) billed against the user's Google/Antigravity
  quota. That is a separate quota from a real Claude Code session with Anthropic.

## Decisions this drove in the adapter contract
1. `listCommands()` is part of the contract: every provider returns
   `{name, description, hint, source: 'slash'|'skill'|'builtin'}`. The app shows the active provider's `/`
   menu in the composer.
2. `getConfigOptions()` is part of the contract: model, effort, and mode as per-session selectable
   options, modeled after ACP's `configOptions`, the richest of the three shapes. Codex and Claude are
   mapped onto it.
3. On Windows, `codex`'s npm shim is a `.ps1` script, so the host runs `node .../codex.js` directly instead.
   `agy` lives under `%LOCALAPPDATA%\agy\bin` by default.
