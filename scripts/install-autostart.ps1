# Install ULTRON Auto-Start into Windows Startup Folder
$StartupFolder = [Environment]::GetFolderPath('Startup')
$SourceScript = Join-Path $PSScriptRoot "ultron-autostart.vbs"
$Destination = Join-Path $StartupFolder "Ultron-AutoStart.vbs"

if (Test-Path $SourceScript) {
    Copy-Item -Path $SourceScript -Destination $Destination -Force
    Write-Host "[OK] ULTRON Auto-Start installed successfully to:" -ForegroundColor Green
    Write-Host "     $Destination" -ForegroundColor Cyan
    Write-Host "`nULTRON will now launch automatically in the background whenever you start your laptop!" -ForegroundColor Green
} else {
    Write-Host "[ERROR] Could not find $SourceScript" -ForegroundColor Red
}
