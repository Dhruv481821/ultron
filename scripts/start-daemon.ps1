# Start ULTRON Background Voice Daemon
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PidFile = Join-Path $ProjectRoot "data\ultron_daemon.pid"
$DaemonScript = Join-Path $ProjectRoot "scripts\ultron_daemon.py"

# Check if already running
if (Test-Path $PidFile) {
    $existingPid = Get-Content $PidFile -ErrorAction SilentlyContinue
    if ($existingPid -and (Get-Process -Id $existingPid -ErrorAction SilentlyContinue)) {
        Write-Host "[INFO] Ultron Background Voice Daemon is already running (PID: $existingPid)." -ForegroundColor Yellow
        exit 0
    }
}

# Locate pythonw.exe
$pythonw = "pythonw.exe"
if (Test-Path "C:\Python314\pythonw.exe") {
    $pythonw = "C:\Python314\pythonw.exe"
}

Write-Host "[*] Launching Ultron Background Voice Daemon (independent of Antigravity)..." -ForegroundColor Cyan
$cmdLine = "`"$pythonw`" `"$DaemonScript`""
$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = $cmdLine
    CurrentDirectory = "$ProjectRoot"
}

Start-Sleep -Seconds 2
if (Test-Path $PidFile) {
    $newPid = Get-Content $PidFile
    Write-Host "[OK] Ultron Background Voice Daemon started successfully (PID: $newPid)!" -ForegroundColor Green
    Write-Host "     Ultron is now listening in the background for your wake word 'Ultron'." -ForegroundColor Cyan
} else {
    Write-Host "[!] Daemon launched. Check data/ultron_daemon.log for status." -ForegroundColor Yellow
}
