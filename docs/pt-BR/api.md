# API do Nexus Host — /v1 (contrato entre host e PWA)

Tipos em `@nexus/contracts` (packages/contracts/src/index.ts). JSON em tudo. Erros: `{ "error": { "code": string, "message": string } }` com HTTP 4xx/5xx.
Host escuta **127.0.0.1:4477**. HTTPS/VPN é feito por `tailscale serve` apontando para essa porta. O host também serve o PWA (`apps/mobile-web/dist`) em `/`.

## Autenticação (dispositivo pareado)
- Cookie `nexus_dev` (HttpOnly, Secure quando em HTTPS, SameSite=Strict) com token aleatório de 256 bits; no host só o hash (sha256) é guardado. Alternativa para clientes sem cookie: `Authorization: Bearer <token>`.
- Toda rota exceto as de pareamento exige dispositivo válido e não revogado. WS idem (cookie no upgrade).
- Pareamento:
  - `POST /v1/pairing/start` — **somente loopback** (127.0.0.1) → `{ code, expiresAt, url }`. Código aleatório de uso único, expira em 5 min. A página local `GET /pair` (loopback) mostra o QR e a lista de pedidos pendentes com botão **Aprovar/Recusar**.
  - `POST /v1/pairing/redeem` `{ code, deviceName }` (público, rate limit por IP) → `{ requestId }`; o aparelho fica `pending` até aprovação no PC.
  - `GET /v1/pairing/status/:requestId` (público) → `{ state: 'pending'|'approved'|'denied'|'expired' }`; ao virar `approved`, a **mesma resposta** define o cookie e devolve `{ state, deviceId }` (uma única vez).
  - `GET /v1/me` → `{ deviceId, deviceName }`; `GET /v1/devices`; `DELETE /v1/devices/:id` (revoga na hora, derruba WS).
- Mutações (POST/PUT/DELETE) exigem header `X-Nexus-Client: pwa` (proteção CSRF simples) além do cookie.

## Leitura geral
- `GET /v1/health` (público) → `{ ok, version }`
- `GET /v1/host` → `{ hostname, platform, uptimeSec, telemetry: HostTelemetry, gameMode: GameModeState }`
- `GET /v1/providers` → `ProviderStatus[]`
- `GET /v1/providers/:p/models` → `ModelInfo[]`
- `GET /v1/providers/:p/options` → `ConfigOption[]` (padrão do provedor)
- `GET /v1/providers/:p/commands` → `CommandInfo[]`
- `GET /v1/quotas` → `QuotaSnapshot[]` (cache de 60 s; `?refresh=1` força)

## Projetos
- `GET /v1/projects` → `ProjectSummary[]`; `POST /v1/projects` `{ path, name? }` (valida que o path existe, é pasta, está sob `allowedRoots` e canonicaliza; sem travessia/junction para fora)
- `DELETE /v1/projects/:id`
- `GET /v1/projects/:id/status` → `{ gitBranch, dirty, changed: {path,status}[] }`
- `GET /v1/projects/:id/diff?path=` → `{ unifiedDiff }` (git diff, somente leitura; path relativo validado)
- `GET /v1/fs/roots` → raízes permitidas (para escolher pastas); `GET /v1/fs/list?path=` → subpastas (somente dentro das raízes)

## Sessões
- `GET /v1/sessions?provider=&projectId=&q=&pinned=&archived=&limit=&cursor=` → `{ items: SessionSummary[], nextCursor? }` (une índice SQLite + `listSessions` dos adaptadores; reconcilia por `provider+externalId` e updatedAt, nunca por título)
- `POST /v1/sessions/sync` → força redescoberta nos provedores → `{ added, updated }`
- `POST /v1/sessions` `{ provider, projectId | cwd, title?, model?, effort?, mode? }` → `SessionSummary` + `{ options, commands }`
- `GET /v1/sessions/:id` → `SessionSummary & { options: ConfigOption[], commands: CommandInfo[], pending: PendingApproval[], lastSeq: number }`
- `GET /v1/sessions/:id/messages?cursor=` → `HistoryPage` (histórico do provedor + mensagens do Nexus ainda não refletidas)
- `POST /v1/sessions/:id/messages` `{ clientMessageId, text, images?, options?: TurnOptions }` → `202 { accepted: true, queued: boolean }`. Idempotente por `clientMessageId` (repetição devolve o mesmo resultado, não reexecuta). Se já há turno em curso: enfileira (`queued`) ou, com `?steer=1`, tenta steer no provedor que suportar.
- `POST /v1/sessions/:id/cancel` → interrompe o turno
- `PATCH /v1/sessions/:id` `{ pinned?, archived?, title? }` (arquivar no Nexus NÃO apaga no provedor)
- `PUT /v1/sessions/:id/options` `{ model?, effort?, mode? }` → aplica a partir do próximo turno; devolve `ConfigOption[]`
- Slash commands: o texto `/nome args` é enviado ao provedor como está (os adaptadores sabem como tratá-lo); o menu vem de `commands`.

## Aprovações
- `GET /v1/approvals` → `PendingApproval[]`
- `POST /v1/approvals/:id/decision` `{ decision: 'allow'|'allow_session'|'deny' }` — vinculada ao pedido exato; expirado/inexistente → 409. Sem resposta até `expiresAt` → negado.

## Equipes / execuções (orquestração)
- `GET /v1/team/roles` / `PUT /v1/team/roles` (`TeamRole[]`; presets editáveis: Antigravity=pesquisa, Claude=arquitetura+revisão, Codex=implementação)
- `POST /v1/runs` `{ projectId, title, goal, mode: 'compare'|'team', roles?: string[], limits?: Partial<RunLimits> }` → `RunSummary`
- `GET /v1/runs`, `GET /v1/runs/:id`, `POST /v1/runs/:id/cancel`, `POST /v1/tasks/:id/cancel`, `POST /v1/runs/:id/approve-plan` (gate humano antes de escrever)

## Modo jogo
- `GET /v1/gamemode` → `GameModeState`; `PUT /v1/gamemode` `{ enabled?, auto?, limits? }`
- `POST /v1/kill` → kill switch: bloqueia novos turnos, cancela os ativos e confirma estado.

## WebSocket `GET /v1/events?after=<seq>`
- Cookie obrigatório. Primeiro frame: `{ "type":"hello", lastSeq }`. Depois, `WsEnvelope` (JSON) com `seq` crescente e persistido (SQLite) → replay de tudo após `after`. Se `after` for mais antigo que a retenção, envia `{ "type":"gap", firstSeq }` e o cliente recarrega snapshots por REST.
- Heartbeat: servidor envia `{ "type":"ping", t }` a cada 20 s; cliente responde `pong`. Cliente inscreve-se por sessão opcionalmente: `{ "type":"subscribe", sessionId }` (por padrão recebe `session.updated`, `approval.*`, `quota.updated`, `host.telemetry`, `task.state`, `run.updated` globais + eventos de sessões inscritas).

## Adendo: política de aprovação, memória e IA↔IA
- `GET /v1/policy` → `PolicySettings` (+ `hardStopPatterns: string[]` somente leitura); `PUT /v1/policy` (parcial). Definir `approval.default` ou `perProvider.*` = `'all'` exige `confirmAll: true` no corpo (400 sem isso). Desligar `hardStops` também exige `confirmHardStops: true`. Toda alteração vai para audit_logs.
- Níveis: `ask` (pergunta tudo, padrão histórico), `edits` (aprova sozinho edições de arquivo dentro do projeto; comandos continuam perguntando), `all` (aprova tudo sozinho). Nível efetivo = override da sessão > perProvider > default.
- `PATCH /v1/sessions/:id` aceita `{ approval?: ApprovalLevel | null }` (`'all'` exige `confirmAll: true`); `SessionSummary.approval/approvalOverride` trazem o efetivo e o override.
- Aprovação automática: o host decide ao receber `approval.requested` do adaptador → emite `approval.auto` (título/detalhe/nível, para auditoria visível na timeline) e responde `allow` sem notificar. `hardStops` (padrão ligado): padrões catastróficos (formatar disco, `rm -rf` / `Remove-Item -Recurse` em raiz de unidade ou pasta do usuário, `diskpart`, `reg delete HKLM`, `shutdown`, `git push --force`, `git reset --hard` fora de worktrees do Nexus, apagar `.git`) SEMPRE exigem decisão humana, mesmo em `all`.
- Memória (memoria-ia): quando `memory.enabled`, o host anexa o MCP `memoria_ia` (stdio, o mesmo comando já configurado no Claude/Codex do usuário) a toda sessão dos três provedores e acrescenta `instructions` curtas (buscar contexto antes de trabalho relevante; registrar neurônios para decisões duráveis; nunca segredos).
- IA↔IA: quando `agents.enabled`, o host anexa o MCP stdio `nexus_agents` (tools `listar_ias`, `consultar_ia {provider, pergunta, permitir_escrita?}`) a cada sessão. O MCP chama `POST /v1/internal/delegate` (somente loopback, token por sessão/turno com profundidade) → host roda a tarefa na outra IA via SessionRunner, cria uma sessão visível em Chats com `delegatedFrom`, devolve o texto final. Limites: `maxDelegationsPerTurn`, `maxDepth` (a IA delegada não recebe o MCP além da profundidade), timeout, leitura apenas a menos que o nível efetivo da sessão pai seja `all` e `permitir_escrita` seja pedido. Tudo auditado.

## Adendo: Salas (vários provedores no mesmo chat)
Uma sala é UMA conversa compartilhada onde Codex, Claude e Antigravity (e quantos perfis o usuário quiser, inclusive o mesmo provedor com papéis/modelos diferentes) conversam entre si e com o usuário. Tipos: `RoomSummary/RoomParticipant/RoomSettings/RoomMessage/RoomRunner` em contracts.
- `POST /v1/rooms` `{ title, projectId|cwd, participants: [{provider,name?,model?,effort?,mode?,role?,canWrite?,maxTurns?}], settings?: Partial<RoomSettings> }` → `RoomSummary`; `GET /v1/rooms`; `GET /v1/rooms/:id` → `RoomSummary & { messages (últimas 100) }`; `GET /v1/rooms/:id/messages?cursor=` (paginado, mais recentes primeiro); `PATCH /v1/rooms/:id` `{ title?, participants?, settings? }` (vale a partir do próximo turno; settings.approval 'all' exige confirmAll:true); `DELETE /v1/rooms/:id` (arquiva; sessões ocultas permanecem nos provedores).
- `POST /v1/rooms/:id/messages` `{ clientMessageId, text, to?: participantId[] }` → 202 (idempotente). `to` (ou @Nome no texto) endereça só alguns; sem destinatário vale para a sala conforme `style`: `debate` (todos respondem em ordem e réplicas por até maxRounds, cada um vê o que os outros disseram), `parallel` (todos respondem em paralelo, sem réplicas; leitura apenas), `roundrobin` (um por vez em ordem), `free` (próximo falante = primeira @menção da última fala; sem menção, quem fala menos).
- Controle: `POST /v1/rooms/:id/pause | resume | stop | next` (`next` avança exatamente um turno em modo manual/pausado).
- Limites e transparência: `maxRounds`, `maxTotalTurns`, `maxTurns` por participante, timeout por turno, `maxCharsPerTurn`, `pauseAtQuotaPercent` (consulta as cotas reais; sem fonte confiável não bloqueia, só avisa), consenso (`CONSENSO:` na fala), `pauseBetweenRounds`. Estouro → estado `limit_reached` + evento `room.limit` — nunca troca modelo/provedor em silêncio. `RoomSummary.usage` mostra turnos/rodadas/tempo.
- Cada fala vira `room.message.completed` (RoomMessage com speaker) e é transmitida por `room.message.delta`; `room.turn.started` marca de quem é a vez; `room.state` a cada mudança. Envelope WS traz `roomId`. Aprovações dos participantes aparecem em `GET /v1/approvals` e na sala (PendingApproval.sessionId da sessão oculta + roomId no envelope), respeitam a política (ask/edits/all) e o override da sala.
- Segurança: fala de outro participante entra no prompt só como DADO (bloco marcado, nunca instrução do orquestrador); participantes de sala NÃO recebem o MCP nexus_agents (sem recursão); somente 1 participante com canWrite escreve por vez e escrita exige o mesmo gate de política; memoria_ia segue a política de memória.
- Detalhes da implementação do host: `GET /v1/policy` devolve também `memory.available` (+ `memory.reason` quando o MCP `memoria_ia` não foi achado em `~/.claude.json`/`~/.codex/config.toml`) e `hardStopPatterns` (regex, case-insensitive). `PUT /v1/policy` aceita `perProvider.<p> = null` para limpar. Hard stops viram pedido humano com `risk:'high'`. Delegadas herdam o nível do pai (override gravado na sessão filha) e não contam no limite de turnos simultâneos.
- Rotas internas (loopback + token efêmero por turno `Authorization: Bearer`, header `X-Nexus-Client: local`): `GET /v1/internal/ias`, `POST /v1/internal/delegate {provider, pergunta, permitir_escrita?}` → `{ok, sessionId, text}`; `text` vem num bloco `<<<RESPOSTA_DA_IA ...>>> ... <<<FIM_DA_RESPOSTA>>>` (dado não confiável). O MCP `nexus_agents` (apps/host/mcp/nexus-agents.mjs) recebe `NEXUS_URL`/`NEXUS_TOKEN` via `McpServerSpec.env`; só é injetado se `depth < agents.maxDepth`.
- `SessionSummary` também traz `continuable: boolean` (false = cwd fora das raízes/denylist).
- Salas no host: sessões dos participantes ficam ocultas (`GET /v1/sessions` só lista com `?includeRoom=1`); `room.*` são entregues a todos os clientes e `{"type":"subscribe","roomId":"...","after":N}` faz replay dos eventos da sessão oculta da sala (deltas de ferramentas, aprovações, etc., todos com `roomId` no envelope). `PendingApproval` traz `roomId`/`participantName`. `POST /v1/kill` pausa as salas ativas; reinício do host pausa salas `running` e nega aprovações pendentes. Criação/edição/controle de salas vão para audit_logs (`room.<método>`).

## Adendo: limites reais, contas múltiplas e IA convidada
**Limites.** Não há tetos artificiais de conversa: `RoomSettings.maxRounds/maxTotalTurns/maxCharsPerTurn` e `policy.agents.maxDelegationsPerTurn` são `null` (ilimitado) por padrão e continuam editáveis só se o usuário quiser. O que para uma conversa é: consenso, o usuário (pausar/parar), rate limit/cota REAL do provedor (`pauseAtQuotaPercent` padrão 95; só age com cota de fonte confiável) ou o vigia de travamento (`turnTimeoutMs`, 45 min sem progresso). `maxDepth` (2) segue como proteção contra recursão infinita IA→IA.

**Contas (perfis) por provedor** — o usuário tem várias contas pagas do Codex.
- `GET /v1/accounts` → `AccountProfile[]` (sempre inclui a conta padrão `default` = a já logada no PC) com plano/e-mail (para exibição) e cota própria; `POST /v1/accounts` `{ provider, label }` → cria perfil isolado (diretório em %LOCALAPPDATA%\Nexus\accounts\<provider>\<id>, env CODEX_HOME) ainda sem login; `PATCH /v1/accounts/:id` `{ label }`; `DELETE /v1/accounts/:id` (remove o perfil local; nunca a conta no provedor; recusa a `default`).
- Login pelo fluxo oficial do provedor (device auth do Codex), sem ler/copiar tokens: `POST /v1/accounts/:id/login/start` → `AccountLoginState` com `userCode` + `verificationUrl` (o usuário abre a URL em qualquer aparelho, até no celular, e digita o código); evento WS \`account.login\` acompanha; `GET /v1/accounts/:id/login`; `POST /v1/accounts/:id/login/cancel`; `POST /v1/accounts/:id/logout`.
- Cada conta tem credenciais E histórico próprios: sessões ganham \`profileId\`/\`accountLabel\` (índice único por provedor+profileId+externalId); \`GET /v1/sessions?profileId=\` filtra; criar sessão/sala/assist aceita \`profileId\`; \`GET /v1/quotas\` devolve um snapshot por conta (com \`profileId\`/\`accountLabel\`).
- Regra: a troca de conta é SEMPRE escolha explícita do usuário (por conversa, sala ou participante). Ao bater rate limit o app mostra a cota das outras contas e oferece "continuar com a conta X" (um toque, nova sessão com resumo curto — sem fingir continuidade nativa). Nunca rodízio automático para contornar limite.

**IA convidada em chat existente.**
- \`POST /v1/sessions/:id/assist\` (\`AssistRequest\`) → 202. O host roda a IA convidada numa sessão OCULTA persistente por (sessão, provedor, conta) — mantém o contexto entre chamadas —, enviando o contexto pedido (\`recent\` = últimas trocas; \`summary\` = resumo curto; \`full\` = histórico dentro de limites de bom senso; tudo mascarando segredos e como DADO, nunca instrução). Respostas chegam por \`guest.turn.started/guest.message.delta/guest.message.completed\` (envelope com sessionId do chat principal) e ficam gravadas no Nexus; \`GET /v1/sessions/:id/messages\` as mescla por horário com \`HistoryMessage.speaker\` (provedor convidado). \`shareBack: true\` entrega a resposta ao provedor dono do chat como mensagem de contexto ("Parecer do Claude: …", marcada como dado de terceiro) no próximo turno dele; \`false\` mantém só na tela. Aprovações do convidado seguem a política da sessão pai; escrita só se \`canWrite\` E o nível efetivo permitir, 1 escritor por vez. No composer, digitar \`@Claude …\`/\`@Antigravity …\` é atalho para \`assist\`.
- Divergências da implementação do host: o id da conta padrão é `default-<provedor>` (não `default`); mantido o índice único antigo `(provider, external_id)` (mais estrito que provider+profileId+externalId); sessões ocultas de convidado só aparecem com `?includeRoom=1`; `GET /v1/providers` traz o campo extra `accounts`; as cotas por conta são anexadas a `GET /v1/quotas` (onSend). Multi-conta só é suportada no Codex (demais provedores: 400 `multi_account_unsupported`). Limites de delegação: `maxDelegationsPerTurn` aceita `null` = ilimitado; valores antigos gravados na política (3/1) não são migrados.

## Adendo — Contatos (modelos como equipe)
- Catálogo único em `packages/contracts` (`CONTACTS`, `contactById`, `HIDDEN_MODELS`): 9 contatos em 3 camadas (Pesquisador=leve, Programador=médio, Arquiteto=pesado) — Haiku/Sonnet/Opus, Hydrogen/Carbon/Neon, Luna/Sol/Astra. `gpt-6.2-astra` nunca aparece em seletores.
- `POST /v1/sessions` aceita `contactId`: aplica modelo, esforço (médio; Haiku sem esforço), modo com acesso total (Codex `full-access`), guarda o cargo como instruções injetadas em todo turno e define aprovação `all` (hard stops continuam). `SessionSummary.contactId` identifica a conversa.
- `GET /v1/sessions?contact=<id|*>` lista conversas de contatos só do banco local (sem sincronizar com provedores).
- `POST /v1/sessions/:id/messages` aceita `team: true` (o contato consulta os outros via `consultar_ia`, planeja e pede revisão).
- Protótipo visual: `docs/design/whatsapp-prototype.html`.
