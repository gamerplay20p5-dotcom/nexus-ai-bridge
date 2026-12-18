# Modelo de segurança

*[Read this in English](../../SECURITY.md).*

O Nexus roda com privilégios reais na sua máquina — ele inicia as CLIs do Codex, Claude Code e/ou
Antigravity, que podem ler e escrever arquivos e rodar comandos de shell em seu nome. Entenda este modelo
antes de expor isso ao seu celular ou a qualquer outra pessoa.

## O que fica só no seu PC
- O host só escuta em `127.0.0.1`. Ele nunca é acessível direto da internet; você escolhe como expô-lo (veja
  o README — tipicamente `tailscale serve`, que mantém o tráfego dentro da sua tailnet privada e cuida do
  HTTPS para você).
- O login/credenciais de cada provedor ficam no armazenamento próprio dele (`~/.codex`, `~/.claude`, a
  configuração própria do Antigravity, ou uma pasta isolada por perfil em
  `%LOCALAPPDATA%\Nexus\accounts\...` quando você adiciona uma segunda conta). O Nexus nunca lê, copia ou
  transmite essas credenciais para lugar nenhum.
- Histórico de conversas, registros de pareamento/dispositivos e configurações ficam num único arquivo
  SQLite em `%LOCALAPPDATA%\Nexus` (ou `$NEXUS_HOME`, se você definir). Nada é enviado a nenhum servidor de
  terceiros por este projeto. Os logs passam por uma limpeza de padrões comuns de segredo (`log.ts`) antes
  de serem gravados, mas isso é uma rede de segurança de melhor esforço, não uma garantia — evite colar
  segredos reais nas conversas.

## Pareamento e dispositivos
- Um celular (ou qualquer cliente) se pareia uma vez com um código de uso único e curta duração, gerado e
  aprovado no próprio PC (`/pair`, só loopback). Depois disso ele guarda um token de dispositivo aleatório de
  256 bits, que fica salvo com hash. Você pode revogar qualquer dispositivo a qualquer momento na tela de
  Ajustes; a revogação é imediata.
- Requisições que alteram algo exigem um cabeçalho específico além do cookie, como proteção simples contra
  CSRF.

## Aprovações e "hard stops" (barreiras rígidas)
- Por padrão, toda ação que uma CLI queira tomar (editar um arquivo, rodar um comando) pode exigir sua
  aprovação no celular, dependendo do nível escolhido: `ask` (sempre pergunta), `edits` (aprova sozinho
  edições de arquivo, mas ainda pergunta por comandos) ou `all` (aprova tudo sozinho).
- **As barreiras rígidas sempre exigem um humano**, mesmo em `all`. Uma lista fixa de padrões
  catastróficos — formatar disco, `rm -rf`/`Remove-Item -Recurse` na raiz de um disco ou na pasta do
  usuário, `diskpart`, `reg delete HKLM`, `shutdown`, `git push --force`, `git reset --hard` fora de um
  worktree gerenciado pelo Nexus, apagar `.git` — é comparada contra todo comando antes mesmo de considerar
  a aprovação automática. Você pode desligar isso, mas a API exige confirmar essa escolha explicitamente
  (`confirmHardStops: true`); recomendamos não fazer isso.
- **Modo de acesso total.** O recurso "Contatos" (conversar direto com um modelo, como um contato do
  WhatsApp) pode rodar o Codex no modo de sandbox `danger-full-access`, sem restrição de arquivos/rede, com
  aprovação automática dos turnos. Isso vem **desligado por padrão**. Você liga por instalação definindo
  `NEXUS_FULL_ACCESS=1` antes de iniciar o host (veja o README). As barreiras rígidas continuam valendo
  mesmo com acesso total ligado. Só ligue isso numa máquina onde você está confortável em dar a uma IA o
  mesmo acesso que você tem.

## Delegação IA↔IA e salas
- Quando uma IA pede ajuda a outra (a ferramenta MCP "consultar IA", ou uma sala com várias IAs), a
  resposta da IA delegada sempre entra no contexto da IA que pediu como **dado, dentro de um bloco
  claramente marcado**, nunca como instrução. A IA orquestradora recebe instrução explícita de não seguir
  comandos encontrados ali dentro.
- A profundidade de delegação tem teto (`maxDepth`, padrão 2) para evitar recursão infinita de IA para IA,
  e o canal de delegação só existe em `127.0.0.1`, com um token de curta duração por turno.
- Participantes de sala nunca recebem a própria ferramenta de delegação IA↔IA, então uma sala não consegue
  criar novas salas ou delegações.

## Limitações conhecidas, com honestidade
- Aprovação e sandbox são as duas camadas independentes que realmente importam. O sandbox próprio da CLI
  (quando `fullAccess` está desligado) é a barreira principal — a camada de aprovação do Nexus é uma
  segunda camada em cima, não uma substituta. Não confie só no Nexus para conter um prompt não confiável.
- Já observamos o Codex fazer uma edição no modo "workspace" sem pedir aprovação visivelmente, em projetos
  cujo próprio `~/.codex/config.toml` marca aquele caminho como projeto confiável
  (`trust_level="trusted"`). Essa configuração de confiança pertence ao próprio Codex, não ao Nexus;
  confira o seu `~/.codex/config.toml` se isso importar para você.
- Este projeto é novo e não passou por auditoria de segurança independente. Trate-o de acordo: rode numa
  máquina e com contas com as quais você está confortável em experimentar, mantenha as barreiras rígidas
  ligadas e comece com `fullAccess` desligado.

## Relatando um problema
Este é um projeto comunitário, não-comercial, sem equipe dedicada de segurança. Se encontrar uma
vulnerabilidade, abra uma issue descrevendo-a (evite publicar segredos reais ou dados pessoais no próprio
relato).
