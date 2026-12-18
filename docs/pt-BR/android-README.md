# Nexus Android (APK)

*[Read this in English](../../apps/android/README.md).*

Um app nativo "Nexus" (`app.nexus.agentes`) feito com Capacitor 9. O APK em si contém só uma casca mínima
(`www/index.html`) que confere `GET {url}/v1/health` no seu host e, se ele responder,
`location.replace(url)` para lá: a interface de verdade é carregada da própria origem do host (assim o
cookie HttpOnly SameSite=Strict e o WebSocket funcionam), e está sempre tão atualizada quanto o que o seu
host está servindo no momento.

- O endereço do host fica embutido no APK no momento da compilação (veja abaixo) — atualmente não existe
  nenhuma tela dentro do app para trocá-lo depois de instalado; para apontar o app para outro host,
  recompile o APK com um novo `-HostUrl`.
- Só HTTPS; a navegação é restrita ao domínio do seu host e seus subdomínios; tráfego sem criptografia é
  desativado; a única permissão do Android pedida é INTERNET.
- Se o host não puder ser alcançado, o app mostra uma tela local de reserva com um botão "Tentar de novo".
- A depuração do WebView (`chrome://inspect`) só é ativada em builds de debug.

## Compilando

Você precisa primeiro do endereço público do seu host — normalmente um endereço HTTPS do Tailscale como
`https://meu-pc.minha-tailnet.ts.net` (veja o [README](../../README.md) principal para expor o host).

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1 -HostUrl https://meu-pc.minha-tailnet.ts.net
powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1 -HostUrl https://meu-pc.minha-tailnet.ts.net -Debug   # assinatura de debug
# opcional: -VersionName 1.0.1 -VersionCode 2   (suba o VersionCode a cada atualização instalável)
```

Saída: `apps\android\dist\nexus.apk`, também copiado para `%LOCALAPPDATA%\Nexus\downloads\nexus.apk`, de
onde o host o serve de volta em `GET /download/nexus.apk` (alcançável pela sua tailnet ou por loopback) —
então, já pareado, basta abrir essa URL no celular para pegar o APK, em vez de copiar o arquivo manualmente.

Na primeira execução o script instala, sem precisar de admin e só em pastas do seu próprio usuário: um JDK
21 Temurin portátil (`%LOCALAPPDATA%\Programs\jdk-21-temurin`; o JDK 25 do sistema não é suportado por esta
versão do Gradle/AGP) e o Android SDK (`%LOCALAPPDATA%\Android\Sdk`: command-line tools com SHA-1
verificado, platform-tools, platform 37, build-tools 37.0.0), aceitando as licenças do SDK em seu nome já
que é você mesmo quem está rodando o script. `JAVA_HOME`/`ANDROID_HOME` só são definidas para a sessão do
próprio script; seu PATH global não é alterado. O Gradle wrapper baixa o Gradle 9.8.2 para `~\.gradle`.

Os ícones e a tela de splash são gerados por `scripts\gen-android-assets.ps1` (um glifo simples de três
anéis).

## Assinatura

O keystore e sua senha aleatória ficam só em `%LOCALAPPDATA%\Nexus\android-signing\`
(`nexus-release.jks`, `signing.properties`), criados pelo script na primeira vez que você compila um
release. Nunca são enviados para o repositório. **Faça backup disso**: sem a mesma chave, um novo build não
vai conseguir atualizar um já instalado (seria preciso desinstalar primeiro).

## Instalando no celular

- Por download: leve o `nexus.apk` para o celular (copiando por USB, uma nuvem, ou do jeito que preferir),
  abra, e permita "instalar apps desconhecidos" para o app que você usou para abri-lo.
- Por `adb` (com depuração USB ativada): `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe install -r apps\android\dist\nexus.apk`.

Seu celular precisa do Tailscale (ou da rede que você usou para expor o host) conectado, e o próprio host
rodando, alcançável no endereço com o qual você compilou o APK.
