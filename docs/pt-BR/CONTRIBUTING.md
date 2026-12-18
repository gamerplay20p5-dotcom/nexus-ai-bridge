# Como contribuir

*[Read this in English](../../CONTRIBUTING.md).*

Obrigado pelo interesse no Nexus. Este é um projeto comunitário, não-comercial (veja
[LICENSE.pt-br.md](../../LICENSE.pt-br.md)), e contribuições de qualquer tamanho são bem-vindas: relatos de
bug, correções de documentação, traduções, novos adaptadores de provedor, melhorias de interface.

**Estado da tradução, com honestidade:** a documentação (este arquivo, README, SECURITY, NOTICE,
referência da API, matriz de provedores) é mantida em inglês e português, e os prompts voltados às IAs
(as personas de `Contact` e as constantes `*_INSTRUCTIONS` em `apps/host/src/policy.ts` /
`packages/contracts/src/index.ts`) estão em inglês, com uma instrução explícita de "responda no idioma em
que o usuário escreveu". As **strings da interface** do app web para celular (botões, rótulos, textos de
tela em `apps/mobile-web/src`) ainda são só em português — ainda não existe uma camada de `i18n`.
Adicionar uma, com strings de interface em inglês, é uma contribuição bem-vinda; comentários no código
continuam em português por enquanto, e tudo bem.

## Antes de começar
- Confira as issues/PRs abertas primeiro, para duas pessoas não duplicarem a mesma correção.
- Para qualquer coisa maior que uma correção pequena (uma funcionalidade nova, um provedor novo, uma
  reestruturação), abra uma issue primeiro para discutir a abordagem — isso economiza tempo de todo mundo.
- Leia o [SECURITY.md](../../SECURITY.md). Qualquer coisa que mexa em aprovações, sandbox, pareamento/auth
  ou tratamento de segredos recebe atenção extra; explique seu raciocínio na descrição do PR.

## Estrutura do projeto
Este é um workspace pnpm (`pnpm-workspace.yaml`). Principais partes:
- `apps/host` — o host Fastify que conversa com as CLIs e serve a API (`/v1/*`) descrita em
  [docs/en/api.md](../en/api.md) (e sua tradução em [docs/pt-BR/api.md](api.md)).
- `apps/mobile-web` — o PWA em React/Vite (a interface de verdade), servido pelo host.
- `apps/android` — um shell fino em Capacitor que só aponta para a URL do seu host.
- `packages/adapters/{codex,claude,antigravity}` — um adaptador por CLI, todos implementando a mesma
  interface `AgentAdapter` de `packages/contracts`.
- `packages/rooms`, `packages/orchestrator` — o motor de salas com várias IAs e a lógica de
  orquestração de equipe/execuções.

## Rodando
Veja o [README.pt-BR.md](../../README.pt-BR.md) principal para a configuração completa. Resumindo:
```sh
pnpm install
pnpm --filter @nexus/mobile-web build
node apps/host/src/main.ts
```
Node 24+ é exigido (o host importa arquivos `.ts` diretamente via type-stripping, e usa o `node:sqlite`
embutido).

## Testes
Todo pacote em `packages/*` e `apps/host` tem uma pasta `test/` usando o executor de testes embutido do
Node (`node --test test/*.test.ts`). Eles usam um adaptador falso em memória e nunca chamam provedores de
IA de verdade, então são gratuitos de rodar e seguros em CI.

Alguns pacotes também trazem `test/live.ts` ou arquivos `live-*` parecidos — esses mandam prompts reais
para CLIs reais e autenticadas, e gastam tokens/cota de verdade da conta logada na sua máquina. **Não rode
isso em CI nem de forma casual**; eles existem para verificação manual e deliberada contra um ambiente
real, feita por um humano que sabe o que isso vai custar.

## Estilo
- TypeScript, módulos ES, o executor de testes embutido do Node — sem framework de teste extra.
- Mantenha os adaptadores simétricos: uma capacidade adicionada ao adaptador de um provedor deve se
  refletir no contrato compartilhado `AgentAdapter` e, quando fizer sentido, ser implementada (ou marcada
  claramente como não suportada) nos outros dois.
- Código sensível à segurança (aprovações, lista de barreiras rígidas, pareamento, limpeza de segredos)
  deve vir com um teste que exercite a garantia específica que você está assumindo.

## Lembrete sobre a licença
Ao contribuir, você concorda que sua contribuição é licenciada nos mesmos termos do resto do projeto
(CC BY-NC 4.0 — livre para usar e modificar, proibido para revenda). Veja
[LICENSE.pt-br.md](../../LICENSE.pt-br.md).
