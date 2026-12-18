# Nexus

*[Read this in English](README.md).*

Nexus é uma "IDE por chat" pessoal para o seu celular: ele conecta o seu celular Android, pela sua própria
rede Tailscale, a agentes de IA para programação (Codex, Claude Code, Antigravity/`agy`) já instalados e
autenticados no seu próprio PC com Windows, para que você consiga continuar trabalhando em um projeto do
sofá, da cama, ou de qualquer outro lugar, usando exatamente as mesmas contas, terminais e acesso a
arquivos que essas ferramentas já têm na sua máquina.

Nada aqui é um serviço hospedado. Não existe nenhum servidor Nexus em lugar nenhum além do que o seu
próprio PC roda para você, vinculado a `127.0.0.1` e alcançável só por uma rede que você controla. Suas
chaves de API, seus logins do Codex/Claude/Google e seus arquivos nunca saem do seu PC nem passam por nada
além do seu próprio PC e do seu próprio túnel Tailscale.

**Licença: source-available, não comercial.** Este projeto é distribuído sob
[CC BY-NC 4.0](LICENSE.pt-br.md) — use, modifique, compartilhe, rode para você ou sua equipe, de graça,
para sempre. Vender o projeto ou uma versão derivada dele não é permitido. Veja
[LICENSE.pt-br.md](LICENSE.pt-br.md) / [LICENSE](LICENSE), [docs/pt-BR/NOTICE.md](docs/pt-BR/NOTICE.md) e
[docs/pt-BR/SECURITY.md](docs/pt-BR/SECURITY.md) antes de rodar isso em qualquer lugar que importe para
você.

## O que ele faz de verdade

- Um pequeno processo **host** roda no seu PC (Fastify + um banco SQLite local) e conversa com as CLIs de
  IA que você já tem instaladas, através de uma interface de adaptador compartilhada por provedor:
  - **Codex** — via `codex app-server` (a CLI Codex da OpenAI), JSON-RPC por stdio.
  - **Claude Code** — via `@anthropic-ai/claude-agent-sdk`.
  - **Antigravity** — via `agy acp` (a CLI `agy` do Google), protocolo ACP por stdio.
- Um **app web para celular** (um PWA, instalável na tela inicial) é servido por esse mesmo host e conversa
  com ele por HTTPS + WebSocket. Parece e funciona como um app de chat: "contatos" 1:1 para cada persona de
  IA, e "salas" em grupo onde mais de uma IA (e você) conversam juntas.
- Um **APK Android** opcional é só uma casca nativa fina em volta desse mesmo app web — não tem lógica
  própria além de conferir que o host está alcançável e carregar sua página.
- Tudo é alcançado pela **sua própria rede Tailscale** (`tailscale serve`), então a conexão entre o seu
  celular e o seu PC é ponta a ponta sobre uma infraestrutura em que você já confia, sem nenhum terceiro no
  meio.

## Por quê

CLIs de programação agentic são ótimas na mesa, inúteis longe dela. O Nexus não as reimplementa nem faz
proxy da saída delas pela nuvem de outra pessoa — ele só dá ao seu celular uma janela para as sessões de
terminal que o seu PC já está rodando, com uma interface de chat por cima feita para tela sensível ao
toque em vez de terminal.

## Isso é seguro de rodar?

Leia [docs/pt-BR/SECURITY.md](docs/pt-BR/SECURITY.md) por completo antes de expor isso à internet, mesmo
pelo Tailscale. Resumindo: o host só escuta em loopback, o pareamento exige um código de uso único aprovado
a partir do próprio PC, cada dispositivo ganha seu próprio token revogável, e existe uma lista
escolhida a dedo de padrões de comando **hard-stop** (como `rm -rf` na raiz de um drive) que sempre exigem
sua aprovação explícita não importa o nível de automação que você tenha ligado. Modos de acesso total /
auto-aprovação existem mas vêm **desligados por padrão** — veja a nota "Modo de acesso total" dentro de
[docs/pt-BR/SECURITY.md](docs/pt-BR/SECURITY.md#aprovações-e-hard-stops-barreiras-rígidas).

## Requisitos

- Windows 10/11 no PC que vai rodar o host. (Algumas partes do host chamam ferramentas específicas do
  Windows — por exemplo `tasklist.exe` para detecção de modo jogo em `packages/orchestrator` — então outros
  sistemas não foram testados.)
- [Node.js 24+](https://nodejs.org/) (o host roda arquivos `.ts` diretamente via type-stripping nativo do
  Node, e usa o módulo embutido `node:sqlite` — ambos precisam de um Node 24 recente).
- [pnpm](https://pnpm.io/) (geralmente basta `corepack enable`, já que o `package.json` fixa a versão em
  `packageManager`).
- [Tailscale](https://tailscale.com/) instalado e logado, tanto no PC quanto no celular, com **MagicDNS** e
  **certificados HTTPS** habilitados no painel admin da sua tailnet (configurações de DNS).
- Pelo menos uma destas CLIs instalada e já logada na *sua própria* conta no PC:
  [Codex CLI](https://github.com/openai/codex), [Claude Code](https://claude.com/claude-code), ou o `agy`
  do Google (Antigravity). O Nexus só conversa com CLIs que você mesmo já autenticou — ele nunca armazena
  ou gerencia suas credenciais de provedor por você.

## Configurando

```powershell
git clone <URL deste repositório>
cd nexus
pnpm install
```

### 1. Rode o host

```powershell
node apps\host\src\main.ts
```

Por padrão ele escuta em `http://127.0.0.1:4477` apenas — ainda não alcançável pelo seu celular. Você pode
deixar rodando em um terminal por enquanto; veja [Rodando automaticamente](#rodando-automaticamente-opcional)
abaixo para uma versão que sobrevive a reinícios e fica oculta.

### 2. Exponha para o seu celular via Tailscale

```powershell
powershell -ExecutionPolicy Bypass -File apps\host\scripts\setup-tailscale.ps1
```

Isso roda `tailscale serve --bg --https=443 http://127.0.0.1:4477` e imprime a URL HTTPS da sua tailnet
(algo como `https://seu-pc.sua-tailnet.ts.net`) — esse é o endereço que o seu celular vai usar. Precisa do
Tailscale já logado; não exige privilégios de administrador.

### 3. Pareie seu celular

No **PC**, abra `http://127.0.0.1:4477/pair` em um navegador — essa página, só acessível por loopback,
mostra um QR code e um código de uso único (válido por 5 minutos), e é também onde você vai aprovar o
pedido do celular. No **celular**, garanta que o Tailscale está conectado à mesma tailnet, depois abra a
URL HTTPS do passo 2 e escaneie o QR (ou digite o código) — isso envia um pedido de pareamento. De volta
na página `/pair` do **PC**, clique em "aprovar" nesse pedido; o celular então recebe um token privado e
revogável, guardado como um cookie HttpOnly — nada para copiar ou gerenciar manualmente depois.

### 4. (Opcional) Compile o APK Android

Veja [docs/pt-BR/android-README.md](docs/pt-BR/android-README.md) — resumindo:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1 -HostUrl https://seu-pc.sua-tailnet.ts.net
```

O app web funciona bem instalado direto do navegador como PWA também (Adicionar à tela inicial) — o APK só
é útil se você quiser um ícone/launcher de app dedicado em vez disso.

## Rodando automaticamente (opcional)

```powershell
powershell -ExecutionPolicy Bypass -File apps\host\scripts\install-autostart.ps1
```

Registra uma Tarefa Agendada do Windows (`NexusHost`) que inicia o host no logon, oculta (sem janela de
console), e reinicia automaticamente se ele travar. Desfaça com
`apps\host\scripts\uninstall-autostart.ps1`.

## Modo de acesso total (desligado por padrão)

O Codex suporta um modo de sandbox "acesso total" que pula o sandboxing normal de sistema de
arquivos/rede e aprova automaticamente cada turno. O Nexus pode rodar suas conversas 1:1 nos "Contatos"
(falar direto com uma persona de IA, como um contato do WhatsApp) desse jeito. Isso vem **desligado por
padrão** para qualquer um que clonar este repositório. Para ligar para seu próprio uso pessoal, defina uma
variável de ambiente antes de iniciar o host:

```powershell
$env:NEXUS_FULL_ACCESS = '1'
node apps\host\src\main.ts
```

Se você inicia o host pela Tarefa Agendada (veja acima), um `$env:...` avulso num terminal não chega até
ela — defina de forma permanente com `setx NEXUS_FULL_ACCESS 1` e saia/entre de novo na conta (ou reinicie)
para a tarefa pegar o valor.

Leia a nota "Modo de acesso total" dentro de
[docs/pt-BR/SECURITY.md](docs/pt-BR/SECURITY.md#aprovações-e-hard-stops-barreiras-rígidas) antes — os hard stops continuam
valendo mesmo nesse modo, mas a auto-aprovação significa bem menos revisão humana sobre o que a IA de fato
executa.

## O que tem aqui dentro

```
apps/
  host/            Host Fastify: pareamento, sessões, roteamento, política, salas, modo jogo
  mobile-web/       PWA em React: a interface de chat que o seu celular de fato usa
  android/          Casca Capacitor que só aponta para a URL do próprio host
packages/
  contracts/        Tipos compartilhados + a interface AgentAdapter que os três provedores implementam
  adapters/
    codex/          Adaptador da CLI Codex (JSON-RPC via app-server)
    claude/         Adaptador do Claude Code (Agent SDK)
    antigravity/    Adaptador do Antigravity/agy (ACP)
  rooms/            Motor de conversa compartilhada com múltiplas IAs (debate / paralelo / rodízio / livre)
  orchestrator/     Partes transversais: detecção de modo jogo, prioridade, cotas
  persistence/      Auxiliares de armazenamento SQLite
  host-security/    Primitivas de pareamento/autenticação/token
docs/
  en/               Documentação em inglês (referência da API, matriz de recursos por provedor) — canônica
  pt-BR/            Traduções em português dos mesmos documentos
```

Referência completa da API: [docs/pt-BR/api.md](docs/pt-BR/api.md) ·
Matriz de recursos por provedor: [docs/pt-BR/provider-matrix.md](docs/pt-BR/provider-matrix.md).

## Idioma

A documentação (este arquivo, SECURITY, NOTICE, CONTRIBUTING, a referência da API) é mantida em inglês
(canônico) e português. Os prompts voltados às IAs (personas de `Contact`, `*_INSTRUCTIONS` em
`apps/host/src/policy.ts`) estão em inglês com uma instrução de "responda no idioma do usuário", então
dá para continuar falando em português com elas normalmente. O texto de interface do app web para celular,
por enquanto, é **só em português** — veja
[docs/pt-BR/CONTRIBUTING.md](docs/pt-BR/CONTRIBUTING.md#estado-da-tradução-com-honestidade).

## Contribuindo

Veja [docs/pt-BR/CONTRIBUTING.md](docs/pt-BR/CONTRIBUTING.md) — resumindo: os testes são baratos de rodar,
exceto os chamados `live*.ts` / `live-*.mjs`, que fazem chamadas reais a contas de IA reais e custam cota/
tokens de verdade. Não rode esses no CI nem por acaso.

## Licença

[CC BY-NC 4.0](LICENSE.pt-br.md) ([texto original em inglês](LICENSE)) — livre para usar, modificar e
compartilhar; venda comercial não é permitida. Veja [docs/pt-BR/NOTICE.md](docs/pt-BR/NOTICE.md) para avisos
sobre marcas registradas e de terceiros.
