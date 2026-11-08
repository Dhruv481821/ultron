@echo off
cd /d "%~dp0.."
powershell.exe -ExecutionPolicy Bypass -File "%~dp0start-daemon.ps1"
pause
