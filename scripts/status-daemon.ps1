# Check Status of ULTRON Background Voice Daemon
$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$PidFile = Join-Path $ProjectRoot "data\ultron_daemon.pid"
$LogFile = Join-Path $ProjectRoot "data\ultron_daemon.log"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " ULTRON Background Voice Daemon Status" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

$running = $false
if (Test-Path $PidFile) {
    $daemonPid = Get-Content $PidFile -ErrorAction SilentlyContinue
    if ($daemonPid) {
        $proc = Get-Process -Id $daemonPid -ErrorAction SilentlyContinue
        if ($proc) {
            $running = $true
            Write-Host "[STATUS] RUNNING (PID: $daemonPid, Memory: $([math]::Round($proc.WorkingSet64 / 1MB, 1)) MB)" -ForegroundColor Green
        }
    }
}

if (-not $running) {
    Write-Host "[STATUS] STOPPED / INACTIVE" -ForegroundColor Yellow
}

if (Test-Path $LogFile) {
    Write-Host "`nRecent Activity Log (Last 10 lines):" -ForegroundColor White
    Write-Host "----------------------------------------------------------"
    Get-Content $LogFile -Tail 10 | ForEach-Object { Write-Host "  $_" -ForegroundColor Gray }
}
