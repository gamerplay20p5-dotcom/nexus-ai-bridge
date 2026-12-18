# Gera o APK do Nexus (Capacitor) de forma reproduzivel, sem admin e sem alterar variaveis globais.
#   powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1 [-Debug] [-VersionName 1.0.0] [-VersionCode 1]
# Instala (so na 1a vez, em pastas do usuario): JDK 21 Temurin portatil e Android SDK (cmdline-tools, platform-tools,
# platform e build-tools exigidas). Saida: apps\android\dist\nexus.apk e %LOCALAPPDATA%\Nexus\downloads\nexus.apk
param(
  [switch]$Debug,
  [string]$VersionName = '1.0.0',
  [int]$VersionCode = 1,
  # Your host's reachable address, e.g. https://my-pc.my-tailnet.ts.net (see SECURITY.md / README on exposing the host).
  # Required unless apps\android\capacitor.config.json already has a real (non-placeholder) url.
  [string]$HostUrl
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'apps\android'
$la = $env:LOCALAPPDATA
$sdk = Join-Path $la 'Android\Sdk'
$jdkDir = Join-Path $la 'Programs\jdk-21-temurin'
$dl = Join-Path $la 'Programs\dl'
$signDir = Join-Path $la 'Nexus\android-signing'
$compileSdk = 37
$buildTools = '37.0.0'

function Get-FileSha { param($p, $alg) (Get-FileHash -Algorithm $alg $p).Hash.ToLower() }
New-Item -ItemType Directory -Force $dl | Out-Null

# ---- JDK 21 (o AGP/Gradle do Capacitor 9 nao suporta JDK 25)
if (-not (Test-Path "$jdkDir\bin\java.exe")) {
  $name = 'OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip'
  $url = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/' + $name
  $sha = 'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2'
  $zip = Join-Path $dl 'jdk21.zip'
  if (-not (Test-Path $zip)) { curl.exe -sSL -o $zip $url }
  if ((Get-FileSha $zip SHA256) -ne $sha) { throw 'JDK 21 sha256 mismatch' }
  $tmp = Join-Path $dl 'jdk21-x'; Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  Expand-Archive $zip $tmp
  Move-Item (Get-ChildItem $tmp -Directory | Select-Object -First 1).FullName $jdkDir
  Remove-Item -Recurse -Force $tmp
}

# ---- Android command-line tools (sha1 publicado em repository2-3.xml)
$sdkmanager = Join-Path $sdk 'cmdline-tools\latest\bin\sdkmanager.bat'
if (-not (Test-Path $sdkmanager)) {
  $name = 'commandlinetools-win-17093898_latest.zip'
  $sha1 = '967ec3b35648fec8bb5720e2745b04073767a1ce'
  $zip = Join-Path $dl 'cmdline.zip'
  if (-not (Test-Path $zip) -or (Get-Item $zip).Length -eq 0) { curl.exe -sSL -o $zip "https://dl.google.com/android/repository/$name" }
  if ((Get-FileSha $zip SHA1) -ne $sha1) { throw 'command-line tools sha1 mismatch' }
  $tmp = Join-Path $dl 'cmdline-x'; Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  Expand-Archive $zip $tmp
  New-Item -ItemType Directory -Force "$sdk\cmdline-tools" | Out-Null
  Move-Item (Join-Path $tmp 'cmdline-tools') "$sdk\cmdline-tools\latest"
  Remove-Item -Recurse -Force $tmp
}

# ---- ambiente apenas desta sessao
$env:JAVA_HOME = $jdkDir
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:Path = "$jdkDir\bin;$sdk\platform-tools;$env:Path"

# licencas (autorizado pelo usuario) + pacotes necessarios
$yes = ('y' * 30 -split '') -join "`n"
$yes | & $sdkmanager --licenses | Out-Null
& $sdkmanager "platform-tools" "`"platforms;android-$compileSdk.0`"" "`"build-tools;$buildTools`""
if ($LASTEXITCODE -ne 0) { throw 'sdkmanager failed' }

# ---- host address (the URL your phone will load the app from)
$capConfig = Join-Path $app 'capacitor.config.json'
$errorHtml = Join-Path $app 'www\error.html'
if ($HostUrl) {
  $cfg = Get-Content $capConfig -Raw | ConvertFrom-Json
  $cfg.server.url = $HostUrl
  $hostOnly = ([uri]$HostUrl).Host
  $cfg.server.allowNavigation = @($hostOnly, "*.$($hostOnly -replace '^[^.]+\.', '')")
  $cfg | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $capConfig
  (Get-Content $errorHtml -Raw) -replace "var HOST = '[^']*';", "var HOST = '$HostUrl';" | Set-Content -Encoding utf8 $errorHtml
  Write-Host "Host URL set to $HostUrl"
} elseif ((Get-Content $capConfig -Raw) -match 'your-pc\.your-tailnet\.ts\.net') {
  throw "apps\android\capacitor.config.json still has the placeholder host. Pass -HostUrl https://your-pc.your-tailnet.ts.net or edit that file directly."
}

# ---- assets + web + sync
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'gen-android-assets.ps1')
Push-Location $app
try {
  if (-not (Test-Path 'node_modules\@capacitor\cli')) { Push-Location $root; pnpm install; Pop-Location }
  npx cap sync android
  if ($LASTEXITCODE -ne 0) { throw 'cap sync failed' }

  "sdk.dir=$($sdk -replace '\\','/')" | Set-Content -Encoding ascii 'android\local.properties'

  # ---- assinatura de release (keystore local, fora do repositorio)
  $ksProps = Join-Path $signDir 'signing.properties'
  $signed = $false
  if (-not $Debug) {
    New-Item -ItemType Directory -Force $signDir | Out-Null
    $ks = Join-Path $signDir 'nexus-release.jks'
    if (-not (Test-Path $ksProps)) {
      $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
      $b = New-Object byte[] 24; $rng.GetBytes($b)
      $pw = [Convert]::ToBase64String($b).Replace('+', 'A').Replace('/', 'B').Replace('=', 'C')
      & "$jdkDir\bin\keytool.exe" -genkeypair -v -keystore $ks -storetype PKCS12 -storepass $pw -keypass $pw `
        -alias nexus -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Nexus, O=Nexus, C=BR' | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
      "storeFile=$($ks -replace '\\','/')`nstorePassword=$pw`nkeyAlias=nexus`nkeyPassword=$pw" | Set-Content -Encoding ascii $ksProps
    }
    $signed = $true
  }

  # ---- build
  $env:NEXUS_VERSION_NAME = $VersionName
  $env:NEXUS_VERSION_CODE = "$VersionCode"
  if ($signed) { $env:NEXUS_SIGNING_PROPS = $ksProps } else { Remove-Item Env:NEXUS_SIGNING_PROPS -ErrorAction SilentlyContinue }
  $task = if ($Debug) { 'assembleDebug' } else { 'assembleRelease' }
  Push-Location 'android'
  & .\gradlew.bat $task --no-daemon --console=plain
  if ($LASTEXITCODE -ne 0) { throw "gradle $task failed" }
  Pop-Location
} finally { Pop-Location }

# ---- entrega
$variant = if ($Debug) { 'debug' } else { 'release' }
$outDir = Join-Path $app "android\app\build\outputs\apk\$variant"
$apk = Get-ChildItem $outDir -Filter *.apk | Where-Object { $_.Name -notmatch 'unsigned' } | Select-Object -First 1
if (-not $apk) { throw "APK not found in $outDir" }
New-Item -ItemType Directory -Force (Join-Path $app 'dist') | Out-Null
Copy-Item $apk.FullName (Join-Path $app 'dist\nexus.apk') -Force
$dst = Join-Path $la 'Nexus\downloads'
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item $apk.FullName (Join-Path $dst 'nexus.apk') -Force

# ---- verificacao
$bt = "$sdk\build-tools\$buildTools"
& "$bt\apksigner.bat" verify --verbose --print-certs (Join-Path $app 'dist\nexus.apk')
& "$bt\aapt2.exe" dump badging (Join-Path $app 'dist\nexus.apk') | Select-String 'package:|application-label:|uses-permission'
"{0}  {1:N0} bytes  ({2})" -f (Join-Path $app 'dist\nexus.apk'), (Get-Item (Join-Path $app 'dist\nexus.apk')).Length, $variant
