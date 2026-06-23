#!/usr/bin/env bash
# setup/install-prereqs.sh — install everything a Docker-free NanoClaw needs on
# Ubuntu 24.04. Replaces the agent container image: the same runtimes, system
# libraries, browser, and pinned CLIs are installed directly on the host.
#
# Idempotent: re-running is a no-op except when INSTALL_CJK_FONTS toggles.
# Run from the project root:  bash setup/install-prereqs.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

# Pins — keep in lockstep with container/Dockerfile + container/cli-tools.json.
BUN_VERSION="1.3.12"
PNPM_VERSION="10.33.0"

echo "=== NANOCLAW SETUP: INSTALL_PREREQS ==="

# --- Preflight ---------------------------------------------------------------
echo "STEP: preflight"
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${VERSION_ID:-}" != "24.04" ]; then
    echo "WARN: target is Ubuntu 24.04; found ${PRETTY_NAME:-unknown} — continuing, but apt names may differ."
  fi
fi
SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || { echo "ERROR: need root or sudo for apt"; exit 1; }
  SUDO="sudo"
fi

# CJK fonts opt-in — read from .env exactly like container/build.sh does.
INSTALL_CJK_FONTS="false"
if [ -f "$PROJECT_ROOT/.env" ]; then
  v="$(grep -E '^INSTALL_CJK_FONTS=' "$PROJECT_ROOT/.env" | tail -n1 | cut -d= -f2- | tr -d '"'"'"' \r' || true)"
  [ -n "$v" ] && INSTALL_CJK_FONTS="$v"
fi

# --- System packages (apt) ---------------------------------------------------
# Dockerfile list minus tini (systemd is PID 1 on the host). libasound2 became
# libasound2t64 on 24.04 (the t64 transition); try the new name, fall back.
echo "STEP: apt"
$SUDO apt-get update
APT_PKGS=(
  chromium
  fonts-liberation fonts-noto-color-emoji
  libgbm1 libnss3 libatk-bridge2.0-0 libgtk-3-0 libx11-xcb1 libxcomposite1
  libxdamage1 libxrandr2 libpangocairo-1.0-0 libcups2 libdrm2 libxshmfence1
  ca-certificates curl git unzip
)
if ! $SUDO apt-get install -y --no-install-recommends libasound2t64; then
  $SUDO apt-get install -y --no-install-recommends libasound2 || true
fi
$SUDO apt-get install -y --no-install-recommends "${APT_PKGS[@]}"
if [ "$INSTALL_CJK_FONTS" = "true" ]; then
  echo "STEP: apt (CJK fonts)"
  $SUDO apt-get install -y --no-install-recommends fonts-noto-cjk
fi

# Chromium may be a snap shim on stock 24.04. Verify a real binary exists.
CHROMIUM_BIN="$(command -v chromium || command -v chromium-browser || echo /usr/bin/chromium)"
if [ ! -x "$CHROMIUM_BIN" ]; then
  echo "WARN: chromium binary not found at a usable path — agent-browser screenshots may fail."
fi

# Export the browser env BEFORE installing the global CLIs. agent-browser's
# postinstall (and any bundled Playwright) otherwise downloads its own Chromium,
# which hangs the cli-tools step. This mirrors the Dockerfile, which sets these
# ENV vars before its equivalent install. (Also echoed in the summary for the
# service environment, which the agent subprocesses need at runtime too.)
export AGENT_BROWSER_EXECUTABLE_PATH="$CHROMIUM_BIN"
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$CHROMIUM_BIN"
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# --- Node 22 + pnpm ----------------------------------------------------------
echo "STEP: node+pnpm"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 20 ]; then
  bash "$SCRIPT_DIR/install-node.sh"
  hash -r 2>/dev/null || true
fi
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack enable >/dev/null 2>&1 || true
corepack prepare "pnpm@${PNPM_VERSION}" --activate
hash -r 2>/dev/null || true

# --- Bun (host + agent-runner runtime) ---------------------------------------
echo "STEP: bun"
if ! command -v bun >/dev/null 2>&1 || [ "$(bun --version 2>/dev/null || echo 0)" != "$BUN_VERSION" ]; then
  curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}"
fi
export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"

# --- pnpm global CLIs (vercel, agent-browser, claude-code) -------------------
echo "STEP: cli-tools"
export PNPM_HOME="${PNPM_HOME:-$HOME/.local/share/pnpm}"
mkdir -p "$PNPM_HOME"
export PATH="$PNPM_HOME:$PATH"
mkdir -p "$HOME/.config/nanoclaw"
# Robustness: pnpm's default 16 parallel fetches can stall mid-download over
# WSL2 / flaky NAT networking (symptom: a frozen "downloaded N, added 0").
export npm_config_network_concurrency="${PNPM_NETWORK_CONCURRENCY:-4}"
export npm_config_fetch_retries="${PNPM_FETCH_RETRIES:-5}"
# Run the global install from a neutral dir so `pnpm install -g` does NOT inherit
# THIS repo's pnpm-workspace.yaml (minimumReleaseAge: 4320 = the 3-day supply-chain
# gate). A global install of deliberately-pinned CLIs shouldn't be held to that
# gate — applying it forces pnpm to fetch full publish-time metadata for every
# package on a fresh store, which is the slow/stalled phase. The Dockerfile
# avoids this by installing from /app (no workspace config); mirror that here.
( cd /tmp && bash "$PROJECT_ROOT/container/install-cli-tools.sh" \
    "$PROJECT_ROOT/container/cli-tools.json" \
    "$HOME/.config/nanoclaw/cli-tools.npmrc" )
hash -r 2>/dev/null || true

CLAUDE_BIN="$(command -v claude || true)"
if [ -z "$CLAUDE_BIN" ] || ! claude --version >/dev/null 2>&1; then
  echo "WARN: 'claude' not runnable after install. The build script (native binary"
  echo "      download) may have been skipped. Try: pnpm approve-builds -g"
fi

# --- agent-runner + host deps ------------------------------------------------
echo "STEP: deps"
( cd "$PROJECT_ROOT/container/agent-runner" && bun install --frozen-lockfile )
pnpm install --frozen-lockfile

# --- Summary -----------------------------------------------------------------
cat <<EOF
=== END ===
PREREQS: ok
NODE: $(node --version 2>/dev/null || echo missing)
BUN: $(bun --version 2>/dev/null || echo missing)
PNPM: $(pnpm --version 2>/dev/null || echo missing)
CLAUDE_BIN: ${CLAUDE_BIN:-not_found}
CHROMIUM: ${CHROMIUM_BIN}
PNPM_HOME: ${PNPM_HOME}

Add these to the service environment (the agent subprocesses inherit them):
  AGENT_BROWSER_EXECUTABLE_PATH=${CHROMIUM_BIN}
  PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=${CHROMIUM_BIN}
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
  PNPM_HOME=${PNPM_HOME}   (and add it to PATH)
EOF
