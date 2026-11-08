# Remove ULTRON Auto-Start from Windows Startup Folder
$StartupFolder = [Environment]::GetFolderPath('Startup')
$Target = Join-Path $StartupFolder "Ultron-AutoStart.vbs"

if (Test-Path $Target) {
    Remove-Item -Path $Target -Force
    Write-Host "[OK] ULTRON Auto-Start removed from Windows Startup." -ForegroundColor Yellow
} else {
    Write-Host "[INFO] ULTRON Auto-Start is not currently installed in Startup." -ForegroundColor Gray
}
