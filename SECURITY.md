# Security model

*[Leia isto em português](docs/pt-BR/SECURITY.md).*

Nexus runs with real privileges on your machine — it launches Codex, Claude Code, and/or Antigravity CLIs,
which can read and write files and run shell commands on your behalf. Understand this model before you
expose it to your phone or anyone else.

## What stays on your PC
- The host only binds to `127.0.0.1`. It is never reachable from the internet directly; you choose how to
  expose it (see the README — typically `tailscale serve`, which keeps traffic inside your own private
  tailnet and terminates HTTPS for you).
- Each provider's own login/credentials stay in that provider's own storage (`~/.codex`, `~/.claude`,
  Antigravity's own config, or an isolated per-profile folder under `%LOCALAPPDATA%\Nexus\accounts\...` when
  you add a second account). Nexus never reads, copies, or transmits those credentials anywhere.
- Conversation history, pairing/device records, and settings live in one SQLite file under
  `%LOCALAPPDATA%\Nexus` (or `$NEXUS_HOME` if you set it). Nothing is sent to any third-party server by
  this project itself. Logs are scrubbed for common secret patterns (`log.ts`) before being written, but
  this is a best-effort safety net, not a guarantee — avoid pasting real secrets into chats.

## Pairing and devices
- A phone (or any client) pairs once with a short-lived, single-use code generated and approved on the PC
  itself (`/pair`, loopback only). After that it holds a random 256-bit device token, hashed before being
  stored. You can revoke any device at any time from the Settings screen; revocation is immediate.
- Mutating requests require a custom header in addition to the cookie, as a simple CSRF guard.

## Approvals and "hard stops"
- By default, every action a CLI wants to take (editing a file, running a command) can require your
  approval on the phone, depending on the approval level you choose: `ask` (always ask), `edits`
  (auto-approve file edits, still ask for shell commands), or `all` (auto-approve everything).
- **Hard stops always require a human**, even under `all`. A fixed list of catastrophic patterns —
  formatting a disk, `rm -rf`/`Remove-Item -Recurse` at a drive root or your home folder, `diskpart`,
  `reg delete HKLM`, `shutdown`, `git push --force`, `git reset --hard` outside a Nexus-managed worktree,
  deleting `.git` — is matched against every command before auto-approval is even considered. You can
  disable this, but the API makes you confirm that choice explicitly (`confirmHardStops: true`); we
  recommend you don't.
- **Full access mode.** The "Contacts" feature (talking to a model directly, like a WhatsApp contact) can
  run Codex in its `danger-full-access` sandbox mode with no file/network restrictions, with turns
  auto-approved. This is **off by default**. You opt in per-installation by setting
  `NEXUS_FULL_ACCESS=1` before starting the host (see the README). Hard stops still apply even in full
  access. Only enable this on a machine where you're comfortable giving an AI agent the same access you
  have.

## AI-to-AI delegation and rooms
- When one AI asks another for help (the "ask an AI" MCP tool, or a multi-AI room), the delegated AI's
  reply is always injected into the asking AI's context as **data in a clearly marked block**, never as an
  instruction. The orchestrating AI is told explicitly not to follow instructions found inside it.
- Delegation depth is capped (`maxDepth`, default 2) to prevent infinite AI→AI recursion, and the
  delegation channel only exists on `127.0.0.1` with a short-lived, per-turn token.
- Room participants never receive the AI-to-AI delegation tool themselves, so a room cannot spawn further
  rooms or delegations.

## Known limitations, honestly
- Approval and the sandbox are the two independent layers that matter. A CLI's own sandbox (when
  `fullAccess` is off) is the primary backstop — Nexus's approval layer is a second layer on top, not a
  replacement for it. Don't rely on Nexus alone to contain an untrusted prompt.
- We've observed Codex occasionally performing an edit in "workspace" mode without visibly requesting
  approval, on projects whose own `~/.codex/config.toml` marks that path as a trusted project
  (`trust_level="trusted"`). That trust setting belongs to Codex itself, not to Nexus; check your own
  `~/.codex/config.toml` if this matters to you.
- This project is young and has not had an independent security audit. Treat it accordingly: run it on a
  machine and with accounts you're comfortable experimenting with, keep hard stops on, and start with
  `fullAccess` off.

## Reporting a problem
This is a non-commercial, community project with no dedicated security team. If you find a vulnerability,
please open an issue describing it (avoid posting real secrets or personal data in the report itself).
