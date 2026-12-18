# Starts the Nexus Host in the background (no window). Usage: powershell -File start-host.ps1 [-Foreground]
param([switch]$Foreground)
$ErrorActionPreference = 'Stop'
$hostDir = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction Stop).Source
$dataDir = Join-Path $env:LOCALAPPDATA 'Nexus'
New-Item -ItemType Directory -Force -Path (Join-Path $dataDir 'logs') | Out-Null

# Avoid a second instance: if the port already responds, exit.
try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:4477/v1/health' -UseBasicParsing -TimeoutSec 2
  if ($r.StatusCode -eq 200) { Write-Host 'Nexus Host is already running.'; exit 0 }
} catch { }

if ($Foreground) {
  Set-Location $hostDir
  & $node 'src/main.ts'
  exit $LASTEXITCODE
}
$out = Join-Path $dataDir 'logs\stdout.log'
$err = Join-Path $dataDir 'logs\stderr.log'
$p = Start-Process -FilePath $node -ArgumentList 'src/main.ts' -WorkingDirectory $hostDir -WindowStyle Hidden `
  -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
Write-Host "Nexus Host started (PID $($p.Id)). Logs: $dataDir\logs"
# Keeps this script alive while the host runs: the Scheduled Task tracks the process and restarts it on failure.
if ($env:NEXUS_WAIT -eq '1') { $p.WaitForExit(); exit $p.ExitCode }
