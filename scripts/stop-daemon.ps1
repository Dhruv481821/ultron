# Stop ULTRON Background Voice Daemon
$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$PidFile = Join-Path $ProjectRoot "data\ultron_daemon.pid"

if (Test-Path $PidFile) {
    $daemonPid = Get-Content $PidFile -ErrorAction SilentlyContinue
    if ($daemonPid) {
        try {
            Stop-Process -Id $daemonPid -Force -ErrorAction Stop
            Write-Host "[OK] Ultron Background Voice Daemon (PID: $daemonPid) has been stopped." -ForegroundColor Green
        } catch {
            Write-Host "[INFO] Process $daemonPid was not active." -ForegroundColor Yellow
        }
        Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    }
} else {
    # Check for any rogue pythonw processes running ultron_daemon.py
    $procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*ultron_daemon.py*" }
    if ($procs) {
        foreach ($p in $procs) {
            Stop-Process -Id $p.ProcessId -Force
            Write-Host "[OK] Stopped Ultron daemon process $($p.ProcessId)." -ForegroundColor Green
        }
    } else {
        Write-Host "[INFO] No Ultron Background Voice Daemon process found." -ForegroundColor Yellow
    }
}
