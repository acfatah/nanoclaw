/**
 * Central path resolver for the agent-runner.
 *
 * The agent-runner historically ran inside a container with everything mounted
 * at fixed absolute paths (/workspace, /app). It now also runs as a plain host
 * subprocess, where the host points it at real directories via env. Every value
 * falls back to its original container path, so behavior is unchanged when the
 * env is unset.
 *
 * The host SETS these; the runner READS them. DB / heartbeat / outbox / config
 * paths are derived from WORKSPACE_DIR / AGENT_DIR so a single override moves
 * the whole tree.
 */
import path from 'path';

const env = process.env;

/** Session dir — inbound.db, outbound.db, .heartbeat, outbox/, inbox/. */
export const WORKSPACE_DIR = env.NANOCLAW_WORKSPACE_DIR ?? '/workspace';
/** Agent group dir — cwd, container.json, conversations/, memory/. */
export const AGENT_DIR = env.NANOCLAW_AGENT_DIR ?? '/workspace/agent';
/** Additional mounted directories surfaced to the agent (one level deep). */
export const EXTRA_DIR = env.NANOCLAW_EXTRA_DIR ?? '/workspace/extra';
/** Shared global memory (read-only). Part of the host contract; reserved. */
export const GLOBAL_DIR = env.NANOCLAW_GLOBAL_DIR ?? '/workspace/global';
/** Shared skills dir. Part of the host contract; reserved. */
export const SKILLS_DIR = env.NANOCLAW_SKILLS_DIR ?? '/app/skills';
/** Path to the Claude Code executable the Claude provider spawns. */
export const CLAUDE_EXECUTABLE = env.NANOCLAW_CLAUDE_EXECUTABLE ?? '/pnpm/claude';

// Derived from the dirs above — keep anchored so one override moves them all.
export const INBOUND_DB = path.join(WORKSPACE_DIR, 'inbound.db');
export const OUTBOUND_DB = path.join(WORKSPACE_DIR, 'outbound.db');
export const HEARTBEAT_PATH = path.join(WORKSPACE_DIR, '.heartbeat');
export const OUTBOX_DIR = path.join(WORKSPACE_DIR, 'outbox');
export const CONFIG_PATH = path.join(AGENT_DIR, 'container.json');
/** Honors the pre-existing NANOCLAW_CONVERSATIONS_DIR override, else AGENT_DIR/conversations. */
export const CONVERSATIONS_DIR = env.NANOCLAW_CONVERSATIONS_DIR ?? path.join(AGENT_DIR, 'conversations');
