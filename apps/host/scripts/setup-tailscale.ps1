# Publishes the host (127.0.0.1:4477) to the tailnet over HTTPS via `tailscale serve`. No admin needed.
$ErrorActionPreference = 'Stop'
$ts = Get-Command tailscale -ErrorAction SilentlyContinue
if (-not $ts) {
  $cand = 'C:\Program Files\Tailscale\tailscale.exe'
  if (Test-Path $cand) { $ts = $cand } else { Write-Host 'Tailscale not found. Install it: winget install Tailscale.Tailscale (may need admin) and log in.'; exit 1 }
} else { $ts = $ts.Source }

& $ts status
if ($LASTEXITCODE -ne 0) { Write-Host 'Log in first: tailscale up (opens your browser to authenticate).'; exit 1 }

& $ts serve --bg --https=443 http://127.0.0.1:4477
& $ts serve status
$dns = ((& $ts status --json | ConvertFrom-Json).Self.DNSName).TrimEnd('.')
Write-Host ""
Write-Host "Phone app URL: https://$dns"
Write-Host "Requirements: MagicDNS and HTTPS enabled in the Tailscale admin console (DNS > Enable HTTPS)."
Write-Host "On your phone: install the Tailscale app, sign into the same account, and open the URL above."
Write-Host "To pair: open http://127.0.0.1:4477/pair on the PC and scan the QR code."
Write-Host "To undo: tailscale serve --https=443 off"
