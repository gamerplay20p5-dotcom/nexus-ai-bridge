# Registers the Nexus Host to start at the current user's logon (no admin, hidden process, restarts on failure).
$ErrorActionPreference = 'Stop'
$taskName = 'NexusHost'
$script = Join-Path $PSScriptRoot 'start-host.ps1'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arg = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""

$vbs = Join-Path $PSScriptRoot 'start-host-hidden.vbs'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
# wscript //B (no window) -> VBS -> hidden powershell (NEXUS_WAIT=1 makes the scheduler track the process and restart on failure).
$action    = New-ScheduledTaskAction -Execute $wscript -Argument "//B //Nologo `"$vbs`"" -WorkingDirectory (Split-Path -Parent $PSScriptRoot)
$trigger   = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew -Hidden

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Nexus Host - bridge between the phone and the local AIs' -Force | Out-Null
Write-Host "Task '$taskName' registered (starts on next logon). To start it now: Start-ScheduledTask -TaskName $taskName"
