#!/usr/bin/env bash
# ULTRON POSIX Production & Development Launcher (ADR-001, ADR-002, ADR-022)
#
# Usage:
#   ./scripts/start-ultron.sh [--mode dev|production] [--port 3000]

set -euo pipefail

MODE="dev"
PORT="3000"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="$2"
      shift 2
      ;;
    --port)
      PORT="$2"
      shift 2
      ;;
    --help|-h)
      echo "Usage: ./scripts/start-ultron.sh [--mode dev|production] [--port 3000]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_ROOT}"

echo -e "\033[36m========================================================================"
echo -e "   _    _ _   _______ _____   ____  _   _ "
echo -e "  | |  | | | |__   __|  __ \ / __ \| \ | |"
echo -e "  | |  | | |    | |  | |__) | |  | |  \| |"
echo -e "  | |  | | |    | |  |  _  /| |  | | . \` |"
echo -e "  | |__| | |____| |  | | \ \| |__| | |\  |"
echo -e "   \____/|______|_|  |_|  \_\\\\____/|_| \_|"
echo -e ""
echo -e "   Autonomous Sovereign Personal Agent Platform"
echo -e "   Fail-Closed Security Architecture & Cryptographic Audit"
echo -e "========================================================================\033[0m"

# 1. Check Node.js Version (>= 24.0.0 required)
echo -e "\033[33m[*] Checking system dependencies...\033[0m"
if ! command -v node >/dev/null 2>&1; then
  echo -e "\033[31m[ERROR] Node.js executable not found in PATH.\033[0m"
  exit 1
fi

NODE_VERSION="$(node -v | sed 's/^v//')"
MAJOR_VERSION="$(echo "${NODE_VERSION}" | cut -d. -f1)"

if [ "${MAJOR_VERSION}" -lt 24 ]; then
  echo -e "\033[31m[ERROR] Node.js version 24.0.0 or higher is required.\033[0m"
  echo -e "\033[31mCurrent detected version: v${NODE_VERSION}\033[0m"
  echo -e "\033[31mPlease upgrade Node.js from https://nodejs.org/\033[0m"
  exit 1
fi
echo -e "\033[32m[OK] Node.js version ${NODE_VERSION} detected.\033[0m"

# 2. Check npm
if ! command -v npm >/dev/null 2>&1; then
  echo -e "\033[31m[ERROR] npm executable not found in PATH.\033[0m"
  exit 1
fi
NPM_VERSION="$(npm -v)"
echo -e "\033[32m[OK] npm version ${NPM_VERSION} detected.\033[0m"

# 3. Ensure Directories Exist
DATA_DIR="${PROJECT_ROOT}/data"
WORKSPACE_DIR="${PROJECT_ROOT}/workspace"
mkdir -p "${DATA_DIR}"
mkdir -p "${WORKSPACE_DIR}"

# 4. Set Environment Variables
export PORT="${PORT}"
export ULTRON_DATABASE_PATH="${DATA_DIR}/ultron.sqlite"
export ULTRON_AUDIT_KEY_PATH="${DATA_DIR}/audit-key"
export ULTRON_API_TOKEN_PATH="${DATA_DIR}/api-token"
export ULTRON_WORKSPACE_ROOT="${WORKSPACE_DIR}"

echo -e "\n\033[36mEnvironment Configuration:\033[0m"
echo -e "  Mode:              ${MODE}"
echo -e "  API Port:          ${PORT}"
echo -e "  Database:          ${ULTRON_DATABASE_PATH}"
echo -e "  Audit Key:         ${ULTRON_AUDIT_KEY_PATH}"
echo -e "  API Token:         ${ULTRON_API_TOKEN_PATH}"
echo -e "  Workspace Root:    ${ULTRON_WORKSPACE_ROOT}"
echo -e "------------------------------------------------------------------------"

# 5. Launch ULTRON
if [ "${MODE}" = "dev" ]; then
  echo -e "\033[36m[*] Starting ULTRON in Development Mode (API + Web)...\n\033[0m"
  npm run dev
else
  echo -e "\033[33m[*] Building workspaces for Production...\033[0m"
  npm run build
  echo -e "\033[32m[*] Launching ULTRON Production API Server on port ${PORT}...\n\033[0m"
  npm run start
fi
