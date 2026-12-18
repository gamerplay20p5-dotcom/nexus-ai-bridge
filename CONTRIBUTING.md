# Contributing

*[Leia isto em português](docs/pt-BR/CONTRIBUTING.md).*

Thanks for your interest in Nexus. This is a community, non-commercial project (see [LICENSE](LICENSE)),
and contributions of any size are welcome: bug reports, docs fixes, translations, new provider adapters,
UI improvements.

**Translation status, honestly:** the docs (this file, README, SECURITY, NOTICE, API reference, provider
matrix) are kept in both English and Portuguese, and the AI-facing prompts (the `Contact` personas and the
`*_INSTRUCTIONS` constants in `apps/host/src/policy.ts` / `packages/contracts/src/index.ts`) are in
English with an explicit "reply in the user's own language" instruction. The mobile web app's **UI
strings** (buttons, labels, screen text in `apps/mobile-web/src`) are still Portuguese-only — there's no
`i18n` layer yet. Adding one, and English UI strings, is a welcome contribution; code comments are left in
Portuguese for now and that's fine too.

## Before you start
- Check open issues/PRs first, so two people don't duplicate the same fix.
- For anything larger than a small fix (a new feature, a new provider, a restructuring), please open an
  issue first to discuss the approach — it saves everyone time.
- Read [SECURITY.md](SECURITY.md). Anything that touches approvals, the sandbox, pairing/auth, or secret
  handling gets extra scrutiny; explain your reasoning in the PR description.

## Project layout
This is a pnpm workspace (`pnpm-workspace.yaml`). Main pieces:
- `apps/host` — the Fastify host that talks to the CLIs and serves the API (`/v1/*`) described in
  [docs/en/api.md](docs/en/api.md).
- `apps/mobile-web` — the React/Vite PWA (the actual UI), served by the host.
- `apps/android` — a thin Capacitor shell that just points at your host's URL.
- `packages/adapters/{codex,claude,antigravity}` — one adapter per CLI, all implementing the same
  `AgentAdapter` interface from `packages/contracts`.
- `packages/rooms`, `packages/orchestrator` — the multi-AI room engine and the team/run orchestration
  logic.

## Running it
See the main [README.md](README.md) for full setup. In short:
```sh
pnpm install
pnpm --filter @nexus/mobile-web build
node apps/host/src/main.ts
```
Node 24+ is required (the host imports `.ts` files directly using type-stripping, and uses the built-in
`node:sqlite`).

## Tests
Every package under `packages/*` and `apps/host` has a `test/` folder using Node's built-in test runner
(`node --test test/*.test.ts`). These use a fake in-memory adapter and never hit real AI providers, so
they're free to run and safe in CI.

Some packages also ship `test/live.ts` or similar `live-*` files — these send real prompts to real,
authenticated CLIs and cost real tokens/quota from whichever account is logged in on your machine. **Do
not run these in CI or casually**; they exist for manual, deliberate verification against a real
environment, run by a human who knows what it will cost.

## Style
- TypeScript, ES modules, Node's built-in test runner — no extra test framework.
- Keep adapters symmetric: a capability added to one provider's adapter should be reflected in the shared
  `AgentAdapter` contract and, where it makes sense, implemented (or clearly marked unsupported) in the
  other two.
- Security-sensitive code (approvals, the hard-stop list, pairing, secret scrubbing) should come with a
  test that exercises the specific guarantee you're relying on.

## License reminder
By contributing, you agree your contribution is licensed under the same terms as the rest of the project
(CC BY-NC 4.0 — free to use and modify, not for resale). See [LICENSE](LICENSE).
