# Removes the Nexus Host Scheduled Task and stops the running process.
$taskName = 'NexusHost'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Write-Host "Task '$taskName' removed."
} else { Write-Host "Task '$taskName' does not exist." }
$pidFile = Join-Path $env:LOCALAPPDATA 'Nexus\host.pid'
if (Test-Path $pidFile) {
  $id = [int](Get-Content $pidFile)
  if (Get-Process -Id $id -ErrorAction SilentlyContinue) { Stop-Process -Id $id -Force; Write-Host "Process $id stopped." }
  Remove-Item $pidFile -Force
}
