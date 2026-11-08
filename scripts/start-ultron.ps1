# ULTRON Windows Production & Development Launcher (ADR-001, ADR-002, ADR-022)
#
# Usage:
#   .\scripts\start-ultron.ps1 [-Mode <dev|production>] [-Port <3000>]

param (
    [ValidateSet("dev", "production")]
    [string]$Mode = "dev",
    [int]$Port = 3000
)

$ErrorActionPreference = "Stop"

# Navigate to project root
$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $ProjectRoot

Write-Host @"
========================================================================
   _    _ _   _______ _____   ____  _   _ 
  | |  | | | |__   __|  __ \ / __ \| \ | |
  | |  | | |    | |  | |__) | |  | |  \| |
  | |  | | |    | |  |  _  /| |  | | . ` |
  | |__| | |____| |  | | \ \| |__| | |\  |
   \____/|______|_|  |_|  \_\\____/|_| \_|
   
   Autonomous Sovereign Personal Agent Platform
   Fail-Closed Security Architecture & Cryptographic Audit
========================================================================
"@ -ForegroundColor Cyan

# 1. Check Node.js Version (>= 24.0.0 required for native DatabaseSync)
Write-Host "[*] Checking system dependencies..." -ForegroundColor Yellow

try {
    $nodeVersionRaw = node --version
    $nodeVersion = $nodeVersionRaw.TrimStart('v')
    $majorVersion = [int]($nodeVersion.Split('.')[0])

    if ($majorVersion -lt 24) {
        Write-Host "[ERROR] Node.js version 24.0.0 or higher is required." -ForegroundColor Red
        Write-Host "Current detected version: $nodeVersionRaw" -ForegroundColor Red
        Write-Host "Please upgrade Node.js from https://nodejs.org/" -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] Node.js version $nodeVersion detected." -ForegroundColor Green
} catch {
    Write-Host "[ERROR] Node.js executable not found in PATH." -ForegroundColor Red
    exit 1
}

# 2. Check npm
try {
    $npmVersion = npm --version
    Write-Host "[OK] npm version $npmVersion detected." -ForegroundColor Green
} catch {
    Write-Host "[ERROR] npm executable not found in PATH." -ForegroundColor Red
    exit 1
}

# 3. Ensure Required Directories Exist
$DataDir = Join-Path $ProjectRoot "data"
$WorkspaceDir = Join-Path $ProjectRoot "workspace"

if (!(Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir | Out-Null
    Write-Host "[OK] Initialized data directory: $DataDir" -ForegroundColor Green
}

if (!(Test-Path $WorkspaceDir)) {
    New-Item -ItemType Directory -Path $WorkspaceDir | Out-Null
    Write-Host "[OK] Initialized workspace directory: $WorkspaceDir" -ForegroundColor Green
}

# 4. Set Environment Variables
$env:PORT = "$Port"
$env:ULTRON_DATABASE_PATH = Join-Path $DataDir "ultron.sqlite"
$env:ULTRON_AUDIT_KEY_PATH = Join-Path $DataDir "audit-key"
$env:ULTRON_API_TOKEN_PATH = Join-Path $DataDir "api-token"
$env:ULTRON_WORKSPACE_ROOT = $WorkspaceDir

Write-Host "`nEnvironment Configuration:" -ForegroundColor Cyan
Write-Host "  Mode:              $Mode"
Write-Host "  API Port:          $Port"
Write-Host "  Database:          $($env:ULTRON_DATABASE_PATH)"
Write-Host "  Audit Key:         $($env:ULTRON_AUDIT_KEY_PATH)"
Write-Host "  API Token:         $($env:ULTRON_API_TOKEN_PATH)"
Write-Host "  Workspace Root:    $($env:ULTRON_WORKSPACE_ROOT)"
Write-Host "------------------------------------------------------------------------"

# 5. Launch ULTRON
if ($Mode -eq "dev") {
    Write-Host "[*] Starting ULTRON in Development Mode (API + Web)...`n" -ForegroundColor Cyan
    npm run dev
} else {
    Write-Host "[*] Building workspaces for Production..." -ForegroundColor Yellow
    npm run build
    Write-Host "[*] Launching ULTRON Production API Server on port $Port...`n" -ForegroundColor Green
    npm run start
}
