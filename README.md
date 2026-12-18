# Nexus

*[Leia isto em português](README.pt-BR.md).*

Nexus is a personal "IDE over chat" for your phone: it connects your Android phone, over your own
Tailscale network, to AI coding agents (Codex, Claude Code, Antigravity/`agy`) already installed and
logged in on your own Windows PC, so you can keep working on a project from your couch, bed, or anywhere
else, using the exact same accounts, terminals, and file access those tools already have on your machine.

Nothing here is a hosted service. There is no Nexus server anywhere except the one your own PC runs for
you, bound to `127.0.0.1` and reachable only through a network you control. Your API keys, your Codex/
Claude/Google logins, and your files never leave your PC or pass through anything but your own PC and your
own Tailscale tunnel.

**License: source-available, non-commercial.** This project is released under
[CC BY-NC 4.0](LICENSE) — use it, modify it, share it, run it for yourself or your team, for free, forever.
Selling it or a derivative of it is not allowed. See [LICENSE](LICENSE) /
[LICENSE.pt-br.md](LICENSE.pt-br.md), [NOTICE.md](NOTICE.md) and [SECURITY.md](SECURITY.md) before you run
this anywhere that matters to you.

## What it actually does

- A small **host** process runs on your PC (Fastify + a local SQLite database) and talks to whichever AI
  CLIs you already have installed, through one shared adapter interface per provider:
  - **Codex** — via `codex app-server` (OpenAI's own Codex CLI), stdio JSON-RPC.
  - **Claude Code** — via `@anthropic-ai/claude-agent-sdk`.
  - **Antigravity** — via `agy acp` (Google's `agy` CLI), the ACP stdio protocol.
- A **mobile web app** (a PWA, installable to your home screen) is served by that same host and talks to it
  over HTTPS + WebSocket. It looks and works like a chat app: 1:1 "contacts" for each AI persona, and
  group "rooms" where more than one AI (and you) talk together.
- An optional **Android APK** is just a thin native shell around that same web app — it has no logic of its
  own beyond checking the host is reachable and loading its page.
- Everything is reached through **your own Tailscale network** (`tailscale serve`), so the connection
  between your phone and your PC is end-to-end on infrastructure you already trust, with no third party in
  the middle.

## Why

Agentic coding CLIs are great at a desk, useless away from one. Nexus doesn't reimplement them or proxy
their output through someone else's cloud — it just gives your phone a window onto the terminal sessions
your PC is already running, with a chat UI on top that's built for a touchscreen instead of a terminal.

## Is this safe to run?

Read [SECURITY.md](SECURITY.md) in full before exposing this to the internet, even through Tailscale. In
short: the host only binds to loopback, pairing requires a one-time code approved from the PC itself, every
device gets its own revocable token, and there is a hand-picked list of **hard-stop** command patterns
(like `rm -rf` on a drive root) that always require your explicit approval no matter what automation level
you've turned on. Full-access / auto-approval modes exist but are **off by default** — see the "Full access
mode" note under [SECURITY.md](SECURITY.md#approvals-and-hard-stops).

## Requirements

- Windows 10/11 on the PC that will run the host. (A few host-side pieces shell out to Windows-specific
  tools — e.g. `tasklist.exe` for game-mode detection in `packages/orchestrator` — so other OSes are
  untested.)
- [Node.js 24+](https://nodejs.org/) (the host runs `.ts` files directly via Node's built-in type-stripping,
  and uses the built-in `node:sqlite` module — both need a recent Node 24).
- [pnpm](https://pnpm.io/) (`corepack enable` is usually enough, since `package.json` pins the version via
  `packageManager`).
- [Tailscale](https://tailscale.com/) installed and logged in, on both the PC and the phone, with
  **MagicDNS** and **HTTPS certificates** enabled in your tailnet's admin panel (DNS settings).
- At least one of these CLIs installed and already logged into *your own* account on the PC:
  [Codex CLI](https://github.com/openai/codex), [Claude Code](https://claude.com/claude-code), or Google's
  `agy` (Antigravity). Nexus only talks to CLIs you've already authenticated yourself — it never stores or
  manages your provider credentials for you.

## Setting it up

```powershell
git clone <this repo's URL>
cd nexus
pnpm install
```

### 1. Run the host

```powershell
node apps\host\src\main.ts
```

By default it listens on `http://127.0.0.1:4477` only — not reachable from your phone yet. You can leave it
running in a terminal for now; see [Run it automatically](#run-it-automatically-optional) below for a
version that survives reboots and stays hidden.

### 2. Expose it to your phone via Tailscale

```powershell
powershell -ExecutionPolicy Bypass -File apps\host\scripts\setup-tailscale.ps1
```

This runs `tailscale serve --bg --https=443 http://127.0.0.1:4477` and prints your tailnet's HTTPS URL
(something like `https://your-pc.your-tailnet.ts.net`) — that's the address your phone will use. It needs
Tailscale already logged in; it does not require admin rights.

### 3. Pair your phone

On the **PC**, open `http://127.0.0.1:4477/pair` in a browser — this loopback-only page shows a QR code and
a one-time code (valid 5 minutes), and is also where you'll approve the phone's request. On your **phone**,
make sure Tailscale is connected to the same tailnet, then open the HTTPS URL from step 2 and scan the QR
(or type the code) — this sends a pairing request. Back on the **PC**'s `/pair` page, click "approve" on
that request; the phone then receives a private, revocable token stored as an HttpOnly cookie — nothing to
copy or manage by hand afterward.

### 4. (Optional) Build the Android APK

See [apps/android/README.md](apps/android/README.md) — in short:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1 -HostUrl https://your-pc.your-tailnet.ts.net
```

The web app works fine installed straight from the browser as a PWA, too (Add to Home Screen) — the APK is
only useful if you want a dedicated app icon/launcher instead.

## Run it automatically (optional)

```powershell
powershell -ExecutionPolicy Bypass -File apps\host\scripts\install-autostart.ps1
```

Registers a Windows Scheduled Task (`NexusHost`) that starts the host at logon, hidden (no console window),
and restarts it automatically if it crashes. Undo with
`apps\host\scripts\uninstall-autostart.ps1`.

## Full access mode (off by default)

Codex supports a "full access" sandbox mode that skips its usual filesystem/network sandboxing and
auto-approves every turn. Nexus can run your 1:1 "Contacts" conversations (chatting directly with one AI
persona, like a WhatsApp contact) this way. This is **disabled by default** for anyone cloning this repo.
To turn it on for your own, personal use, set an environment variable before starting the host:

```powershell
$env:NEXUS_FULL_ACCESS = '1'
node apps\host\src\main.ts
```

If you start the host via the Scheduled Task (see above), a one-off `$env:...` in a terminal won't reach
it — set it permanently instead with `setx NEXUS_FULL_ACCESS 1` and log off/on (or restart) so the task
picks it up.

Read the "Full access mode" note under [SECURITY.md](SECURITY.md#approvals-and-hard-stops) first — hard
stops still apply even in this mode, but
auto-approval means far less human-in-the-loop review of what the AI actually runs.

## What's inside

```
apps/
  host/            Fastify host: pairing, sessions, routing, policy, rooms, game mode
  mobile-web/       React PWA: the chat UI your phone actually uses
  android/          Capacitor shell that just points at the host's own URL
packages/
  contracts/        Shared types + the AgentAdapter interface all three providers implement
  adapters/
    codex/          Codex CLI adapter (app-server JSON-RPC)
    claude/         Claude Code adapter (Agent SDK)
    antigravity/    Antigravity/agy adapter (ACP)
  rooms/            Multi-AI shared-conversation engine (debate / parallel / round-robin / free)
  orchestrator/     Cross-cutting bits: game-mode detection, priority, quotas
  persistence/      SQLite storage helpers
  host-security/    Pairing/auth/token primitives
docs/
  en/               English docs (API reference, provider feature matrix) — canonical
  pt-BR/            Portuguese translations of the same docs
```

Full API reference: [docs/en/api.md](docs/en/api.md) ·
Per-provider feature matrix: [docs/en/provider-matrix.md](docs/en/provider-matrix.md).

## Language

Docs (this file, SECURITY, NOTICE, CONTRIBUTING, the API reference) are maintained in English (canonical)
and Portuguese. The AI-facing prompts (`Contact` personas, `*_INSTRUCTIONS` in `apps/host/src/policy.ts`)
are in English with a "reply in the user's own language" instruction, so you can still talk to it in
Portuguese. The mobile web app's on-screen UI text is, for now, **Portuguese-only** — see
[CONTRIBUTING.md](CONTRIBUTING.md#translation-status-honestly).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) — short version: tests are cheap to run except the ones named
`live*.ts` / `live-*.mjs`, which make real calls to real AI accounts and cost real quota/tokens. Don't run
those in CI or casually.

## License

[CC BY-NC 4.0](LICENSE) ([Portuguese summary](LICENSE.pt-br.md)) — free to use, modify, and share;
commercial sale is not permitted. See [NOTICE.md](NOTICE.md) for trademark and third-party disclaimers.
