# Matriz de capacidades — Sprint 0 (16/12/2026, Windows nativo)

Medido com `poc/*.mjs` (somente leitura, nenhum token copiado). Saídas brutas em `poc/out/` (ignoradas pelo git).

| Capacidade | Codex 0.177.3 | Claude Code 2.1.318 (SDK 0.3.348) | Antigravity 1.5.32 |
|---|---|---|---|
| Transporte | `codex app-server` stdio JSON-RPC (iniciar com `node codex.js app-server`, sem shell) | `query()` do Agent SDK | `agy acp` stdio JSON-RPC (ACP v1) |
| Login | ChatGPT (plano Plus) | claude.ai | Google OAuth (`oauth-personal`) |
| Listar sessões | `thread/list` (paginado, filtros cwd/busca/arquivadas) — OK, 20+ threads | `listSessions()` — OK, 15 sessões | `session/list` — OK, **só sessões criadas pela CLI/ACP** |
| Ler histórico | `thread/read`, `thread/turns/list`, `thread/items/list` | `getSessionMessages()` | `session/load` (capability `load`) |
| Retomar | `thread/resume` | `query({resume})` | `session/resume`, `session/load` |
| Fork | `thread/fork` | `forkSession()` | capability `fork` |
| Enviar turno | `turn/start` | `query()` streaming | `session/prompt` |
| Interromper / steer | `turn/interrupt`, `turn/steer` | `Query.interrupt()` | `session/cancel` |
| Aprovações | requisições do servidor ao cliente | callback `canUseTool` | `session/request_permission` |
| Modelos | `model/list` (9 modelos) | `initializationResult().models` + níveis de esforço | `session/new` → `models` (20 variantes) e `configOptions` |
| Esforço | `effort` no `turn/start` | opções de esforço por modelo | `thought_level`: low/medium/high/xhigh |
| Modos / permissões | perfis `:read-only`, `:workspace`, `:danger-full-access`; `approvalPolicy`; `sandbox` | `permissionMode` | modos `default`, `accept-edits`, `auto`, `plan` |
| Cotas | `account/rateLimits/read` (janela 5 h e 7 d, % usado, plano) | custo/uso reportado pelo SDK; sem % de cota | `agy usage --json` (a validar) |
| Comandos / skills | `skills/list` (skills + plugins) | `initializationResult().commands` (slash commands e skills) | `session/update` → `available_commands_update` (`/goal`, `/compact`, `/plan`, `/schedule`, `/teamwork`, `/boost`...) |
| Anexos | `UserInput` com imagem | blocos de imagem | `promptCapabilities`: imagem, áudio, contexto embutido |
| MCP | `mcpServer/*` | `mcpServers` nas opções | `mcpServers` em `session/new` (http) |

## Limitações confirmadas
- **Antigravity app/IDE:** as conversas do app **não aparecem** em `session/list`. O CLI só enxerga as que ele criou. Importar via `/resume > Other` cria cópia (ainda não testado).
- **Claude:** `listSessions` lê o histórico local do Claude Code por projeto, não os chats do claude.ai.
- **Codex:** `thread/list` lista o histórico local do Codex do perfil atual, não os chats web do ChatGPT.
- O Antigravity CLI expõe modelos Claude (Opus 5.5, Sonnet 5.5) dentro da própria cota do Google. Isso não é o mesmo que a sua sessão do Claude Code.

## Decisões derivadas para o contrato de adaptadores
1. `listCommands()` entra no contrato: cada provedor devolve `{name, description, hint, source: slash|skill|builtin}`. O app mostra o menu `/` do provedor ativo no compositor.
2. `getConfigOptions()` entra no contrato: modelo, esforço e modo como opções selecionáveis por sessão, no formato `configOptions` do ACP, que é o mais completo. Codex e Claude são mapeados para ele.
3. Windows: `codex` é shim `.ps1`, então o host executa `node …/codex.js` direto. `agy` fica em `%LOCALAPPDATA%\agy\bin`.
