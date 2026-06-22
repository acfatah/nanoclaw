# Prerequisites (Docker-free, Ubuntu 24.04)

This build of NanoClaw runs **without Docker**. Each agent session runs as a
plain Bun subprocess on the host, so everything the old agent container provided
must exist on the host instead. `setup/install-prereqs.sh` installs all of it;
this document is the human-readable inventory.

> Supported target: **Ubuntu 24.04 LTS** (server). Other distros may work but the
> apt package names below are 24.04-specific.

## One command

```bash
bash setup/install-prereqs.sh
```

Idempotent — re-running is a no-op except when `INSTALL_CJK_FONTS` changes.

## Runtimes

| Tool | Version | Why |
|------|---------|-----|
| **Bun** | `1.3.12` (pinned) | Host runtime **and** agent-runner runtime. The host runs `bun run src/index.ts`; each agent runs `bun run container/agent-runner/src/index.ts`. Provides `bun:sqlite` (no native addon). |
| **Node** | `22.x` | Not the host runtime — kept for **pnpm** (host package manager) and the global Node CLIs below. |
| **pnpm** | `10.33.0` (pinned) | Host dependency manager. Keeps the `minimumReleaseAge` supply-chain gate. |

Pins are kept in lockstep with `container/Dockerfile` (Bun/pnpm) and root
`package.json` (`packageManager`).

## System packages (apt)

Chromium + its shared libraries (for `agent-browser` / Playwright), fonts, and
core tooling:

```
chromium
fonts-liberation  fonts-noto-color-emoji   # + fonts-noto-cjk when enabled
libgbm1 libnss3 libatk-bridge2.0-0 libgtk-3-0 libx11-xcb1 libxcomposite1
libxdamage1 libxrandr2 libasound2t64 libpangocairo-1.0-0 libcups2 libdrm2 libxshmfence1
ca-certificates curl git unzip
```

Notes:
- **No `tini`** — under systemd the service manager is PID 1 and forwards signals.
- 24.04 renamed `libasound2` → `libasound2t64` (the t64 transition); the script
  installs the new name and falls back.
- On stock 24.04 the apt `chromium` may be a snap shim. The script warns if it
  doesn't resolve to a real binary; install a real Chromium if so.

## Global CLIs (pnpm, pinned)

From `container/cli-tools.json`, installed via `pnpm install -g`:

| CLI | Version | Notes |
|-----|---------|-------|
| `vercel` | `52.2.1` | Deploy skill. |
| `agent-browser` | `0.27.1` | Browser automation. Build script (`onlyBuilt`). |
| `@anthropic-ai/claude-code` | `2.1.170` | Provides the `claude` binary the Claude provider spawns. Build script downloads the native binary. |

If a build script is skipped (pnpm blocks them by default), `claude --version`
will fail — re-run with `pnpm approve-builds -g`. The installer verifies this and
warns.

## Authentication (no OneCLI)

There is no credential vault. The agent authenticates to Anthropic with the
host's normal Claude login — pick one:

- **`claude /login`** (OAuth, uses a Claude subscription) — the token under
  `~/.claude` is reused by every agent (the host points `CLAUDE_CONFIG_DIR` at a
  per-group dir; seed/symlink the login there).
- **`ANTHROPIC_API_KEY`** in `.env` — passed through to every agent process.

The agent-runner logs which path is active at startup. Optional third-party tool
skills (Gmail, Calendar, Vercel) that previously used OneCLI need their own
credential setup.

## Environment the service must set

`install-prereqs.sh` prints these; they must be in the service environment so
agent subprocesses inherit them:

```
AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
PNPM_HOME=<pnpm global dir>            # and on PATH
```

The host→agent path contract (set automatically when the host spawns an agent;
each defaults to the old container path if unset): `NANOCLAW_WORKSPACE_DIR`,
`NANOCLAW_AGENT_DIR`, `NANOCLAW_EXTRA_DIR`, `NANOCLAW_GLOBAL_DIR`,
`NANOCLAW_SKILLS_DIR`, `NANOCLAW_CLAUDE_EXECUTABLE`, `CLAUDE_CONFIG_DIR`, plus
`TZ` and `ANTHROPIC_API_KEY` (if set).

## CJK fonts

Set `INSTALL_CJK_FONTS=true` in `.env`, then **re-run** `bash
setup/install-prereqs.sh` (it installs `fonts-noto-cjk`). There is no image to
rebuild.

## What you lose vs. the container build

The host-process model is intentional for a **closed, single-user system**. It
drops Docker's kernel-enforced isolation: no read-only mounts (the additional-
mount allowlist is advisory now), no egress lockdown, and the agent runs as the
host user with full host filesystem/network access. Per-agent package self-mod
(`install_packages`) is disabled — install packages on the host instead.
