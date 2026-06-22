<p align="center">
  <img src="assets/nanoclaw-logo.png" alt="NanoClaw" width="400">
</p>

<p align="center">
  An AI assistant that runs Claude agents as lightweight processes on your own machine. Built to be easily understood and completely customized for your needs.
</p>

<p align="center">
  <a href="https://nanoclaw.dev">nanoclaw.dev</a>&nbsp; • &nbsp;
  <a href="https://docs.nanoclaw.dev">docs</a>&nbsp; • &nbsp;
  <a href="README_zh.md">中文</a>&nbsp; • &nbsp;
  <a href="README_ja.md">日本語</a>&nbsp; • &nbsp;
  <a href="README_ko.md">한국어</a>&nbsp; • &nbsp;
  <a href="https://discord.gg/VDdww8qS42"><img src="https://img.shields.io/discord/1470188214710046894?label=Discord&logo=discord&v=2" alt="Discord" valign="middle"></a>&nbsp; • &nbsp;
  <a href="repo-tokens"><img src="repo-tokens/badge.svg" alt="repo tokens" valign="middle"></a>
</p>

---

> **This is a Docker-free fork.** Upstream NanoClaw runs each agent in its own
> Docker container; this fork runs them as plain **Bun subprocesses directly on
> the host** — no Docker, no OneCLI credential vault. It targets a **closed,
> single-user machine you already trust** (default: Ubuntu 24.04 server), trading
> container isolation for far fewer moving parts. The upstream links above
> describe the container build, not this fork. See [docs/prerequisites.md](docs/prerequisites.md).

## Why I Built NanoClaw

[OpenClaw](https://github.com/openclaw/openclaw) is an impressive project, but I wouldn't have been able to sleep if I had given complex software I didn't understand full access to my life. OpenClaw has nearly half a million lines of code, 53 config files, and 70+ dependencies. Everything runs in one Node process with shared memory.

NanoClaw provides that same core functionality, but in a codebase small enough to understand: one process and a handful of files. This fork goes a step further and removes Docker entirely — on a single-user box the container boundary buys little, and dropping it removes the biggest moving part (and the OneCLI credential vault that came with it). Agents run as Bun subprocesses; the host and each agent talk only through two SQLite files per session.

## Quick Start

```bash
git clone <your-fork-url> nanoclaw
cd nanoclaw
bash setup/install-prereqs.sh     # Ubuntu 24.04 host deps: Bun, Node, pnpm, chromium, pinned CLIs
claude /login                      # or put ANTHROPIC_API_KEY in .env
```

`setup/install-prereqs.sh` installs everything the agents need on the host
(Bun + Node + pnpm, Chromium and fonts, and the pinned `claude` / `agent-browser`
/ `vercel` CLIs) — see [docs/prerequisites.md](docs/prerequisites.md) for the
full inventory. Authentication is your normal Claude login (`claude /login`) or
an `ANTHROPIC_API_KEY` in `.env`; there is no credential vault.

The host then runs on Bun (`bun run src/index.ts`, also `pnpm start`).

> **Note:** the runtime (host-on-Bun + agent subprocesses) is done and tested,
> but the end-to-end *installer* — the interactive `bash nanoclaw.sh` flow, the
> install-integrity marker the host checks at boot, and the systemd service unit
> — is still being reworked for the Docker-free path. Until that lands, finish
> wiring (the marker + a process manager to keep the host alive) with Claude Code
> via `/setup` / `/debug`, or stamp the marker manually
> (`bun scripts/upgrade-state.ts set`) before starting.

## Philosophy

**Small enough to understand.** One process, a few source files and no microservices. If you want to understand the full NanoClaw codebase, just ask Claude Code to walk you through it.

**Direct, not sandboxed.** Agents run as host subprocesses, as the host user — Bash and file access hit your real machine. That is the deliberate trade for a single-user box: no Docker daemon, no image builds, no mount plumbing. Only run this on a machine where you trust the agent with your user account.

**Built for the individual user.** NanoClaw isn't a monolithic framework; it's software that fits each user's exact needs. Instead of becoming bloatware, NanoClaw is designed to be bespoke. You make your own fork and have Claude Code modify it to match your needs.

**Customization = code changes.** No configuration sprawl. Want different behavior? Modify the code. The codebase is small enough that it's safe to make changes.

**AI-native, hybrid by design.** When a step needs judgment — a failed setup, a guided decision, a customization — control hands off to Claude Code. Beyond setup there's no monitoring dashboard or debugging UI: describe the problem in chat and Claude Code handles it.

**Skills over features.** Trunk ships the registry and infrastructure, not specific channel adapters or alternative agent providers. Channels (Discord, Slack, Telegram, WhatsApp, …) live on a long-lived `channels` branch; alternative providers (OpenCode, Ollama) live on `providers`. You run `/add-telegram`, `/add-opencode`, etc. and the skill copies exactly the module(s) you need into your fork. No feature you didn't ask for.

**Best harness, best model.** NanoClaw natively uses Claude Code via Anthropic's official Claude Agent SDK, so you get the latest Claude models and Claude Code's full toolset, including the ability to modify and expand your own NanoClaw fork. Other providers are drop-in options: `/add-codex`, `/add-opencode`, `/add-ollama-provider`. Provider is configurable per agent group.

## What It Supports

- **Multi-channel messaging** — WhatsApp, Telegram, Discord, Slack, Microsoft Teams, iMessage, Matrix, Google Chat, Webex, Linear, GitHub, WeChat, and email via Resend. Installed on demand with `/add-<channel>` skills. Run one or many at the same time.
- **Flexible isolation** — connect each channel to its own agent for full privacy, share one agent across many channels for unified memory with separate conversations, or fold multiple channels into a single shared session so one conversation spans many surfaces. Pick per channel via `/manage-channels`. See [docs/isolation-model.md](docs/isolation-model.md).
- **Per-agent workspace** — each agent group has its own `CLAUDE.md`, its own memory, and only the host directories you allow via the mount allowlist (advisory in this build — there's no kernel boundary). Nothing crosses unless you wire it.
- **Scheduled tasks** — recurring jobs that run Claude and can message you back.
- **Web access** — search and fetch content from the web.
- **Native Claude auth** — agents use your host's Claude login (`claude /login`) or an `ANTHROPIC_API_KEY` from `.env`. No proxy, no credential vault.

## Usage

Talk to your assistant with the trigger word (default: `@Andy`):

```
@Andy send an overview of the sales pipeline every weekday morning at 9am (has access to my Obsidian vault folder)
@Andy review the git history for the past week each Friday and update the README if there's drift
@Andy every Monday at 8am, compile news on AI developments from Hacker News and TechCrunch and message me a briefing
```

From a channel you own or administer, you can manage groups and tasks:
```
@Andy list all scheduled tasks across groups
@Andy pause the Monday briefing task
@Andy join the Family Chat group
```

## Customizing

NanoClaw doesn't use configuration files. To make changes, just tell Claude Code what you want:

- "Change the trigger word to @Bob"
- "Remember in the future to make responses shorter and more direct"
- "Add a custom greeting when I say good morning"
- "Store conversation summaries weekly"

Or run `/customize` for guided changes. The codebase is small enough that Claude can safely modify it.

## Requirements

- **Ubuntu 24.04** (the supported Docker-free target; other Linux may work — apt names differ).
- **Bun 1.3.x** — host runtime and agent runtime (installed by `install-prereqs.sh`).
- **Node.js 22 + pnpm 10** — host package manager and the global Node CLIs (installed by `install-prereqs.sh`).
- **A Claude login** — `claude /login` (subscription) or `ANTHROPIC_API_KEY` in `.env`.
- **[Claude Code](https://claude.ai/download)** for `/customize`, `/debug`, and the `/add-<channel>` skills.

No Docker. No OneCLI.

## Architecture

```
messaging apps → host (router) → inbound.db → agent subprocess (Bun, Claude Agent SDK) → outbound.db → host (delivery) → messaging apps
```

A single Bun host orchestrates per-session agent **subprocesses**. When a message arrives, the host routes it via the entity model (user → messaging group → agent group → session), writes it to the session's `inbound.db`, and spawns/wakes the agent. The agent-runner polls `inbound.db`, runs Claude, and writes responses to `outbound.db`. The host polls `outbound.db` and delivers back through the channel adapter.

Two SQLite files per session, each with exactly one writer — no IPC, no stdin piping. The host runs on Bun with the built-in `bun:sqlite`; agents are `bun run …/agent-runner/src/index.ts` processes that read their real host paths from a `NANOCLAW_*` env contract. Channels and alternative providers self-register at startup; trunk ships the registry and the Chat SDK bridge, while the adapters themselves are skill-installed per fork.

For the full architecture writeup see [docs/architecture.md](docs/architecture.md); for prerequisites see [docs/prerequisites.md](docs/prerequisites.md).

Key files:
- `src/index.ts` — entry point: DB init, channel adapters, delivery polls, sweep
- `src/router.ts` — inbound routing: messaging group → agent group → session → `inbound.db`
- `src/delivery.ts` — polls `outbound.db`, delivers via adapter, handles system actions
- `src/host-sweep.ts` — 60s sweep: stale detection (heartbeat mtime), due-message wake, recurrence
- `src/session-manager.ts` — resolves sessions, opens `inbound.db` / `outbound.db`
- `src/process-runner.ts` — spawns/stops agent subprocesses, pidfile orphan reaping
- `src/container-runner.ts` — resolves per-agent paths + env, spawns the agent (compute paths/env)
- `src/db/sqlite.ts` — bun:sqlite wrapper for the host DB layer
- `container/agent-runner/` — Bun agent-runner: poll loop, MCP tools, provider abstraction
- `groups/<folder>/` — per-agent-group filesystem (`CLAUDE.md`, skills, container config)

## Contributing

This is a personal fork. If you're building on it: **don't add features to trunk — add skills.** New channel adapters land on the `channels` branch; new agent providers on `providers`. Users install them in their own fork with `/add-<name>` skills. See [CONTRIBUTING.md](CONTRIBUTING.md).

## FAQ

**Why no Docker?**

On a single-user machine you control, the container boundary mostly adds moving parts: a Docker daemon, per-group image builds, mount plumbing, and the OneCLI vault for credential injection. This fork removes all of it — agents run as Bun subprocesses and authenticate with your normal Claude login. The cost is that there's no OS-level sandbox (see below).

**Is this secure?**

There is **no container sandbox** in this fork. Agents run as your host user with full filesystem and network access, and Claude runs with permissions bypassed. That's acceptable only because the target is a closed, single-user box you already trust with that account — not a shared or exposed host. Review what you run; the codebase is small enough that you actually can.

**Can I use third-party or open-source models?**

Yes. The supported path is `/add-opencode` (OpenRouter, OpenAI, Google, DeepSeek, …) or `/add-ollama-provider` (local open-weight models via Ollama). Both are configurable per agent group. For one-off experiments, any Claude API-compatible endpoint also works via `.env`:

```bash
ANTHROPIC_BASE_URL=https://your-api-endpoint.com
ANTHROPIC_AUTH_TOKEN=your-token-here
```

**Why no configuration files?**

We don't want configuration sprawl. Every user should customize NanoClaw so the code does exactly what they want. If you prefer config files, tell Claude to add them.

**How do I debug issues?**

Ask Claude Code. "Why isn't the scheduler running?" "What's in the recent logs?" "Why did this message not get a response?" That's the AI-native approach that underlies NanoClaw. Container logs no longer apply — host and agent logs are under `logs/`.

## Community

Questions? Ideas? [Join the Discord](https://discord.gg/VDdww8qS42).

## License

MIT

<img referrerpolicy="no-referrer-when-downgrade" src="https://static.scarf.sh/a.png?x-pxid=47894bd5-353b-42fe-bb97-74144e6df0bf" />
