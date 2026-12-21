# Launch a secure HTTPS Tunnel for Vercel <-> Local ULTRON (Port 3000)
Write-Host "=== ULTRON Secure Vercel Tunnel Launcher ===" -ForegroundColor Cyan

$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cloudflared) {
    Write-Host "[!] 'cloudflared' is not installed." -ForegroundColor Yellow
    Write-Host "    Install via winget: winget install --id Cloudflare.cloudflared" -ForegroundColor Gray
    exit 1
}

Write-Host "[*] Ensure ULTRON_ALLOWED_ORIGINS in .env includes your Vercel URL (e.g. https://ultron.vercel.app)" -ForegroundColor Gray
Write-Host "[*] Starting Cloudflare Tunnel to http://127.0.0.1:3000 ..." -ForegroundColor Green
& cloudflared tunnel --url http://127.0.0.1:3000
