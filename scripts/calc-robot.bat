@echo off
cd /d "%~dp0.."
if "%~1"=="" (
    python scripts\ultron_calculator_bot.py 10+2
) else (
    python scripts\ultron_calculator_bot.py %*
)
pause
