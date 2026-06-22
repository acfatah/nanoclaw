/**
 * Host-process runtime for NanoClaw agents.
 *
 * Replaces the Docker container runtime: each session's agent-runner runs as a
 * plain Bun subprocess on the host (no namespaces/isolation — intentional for a
 * closed single-user system). This module owns all process-lifecycle knowledge
 * so the rest of the host treats a running agent as an opaque handle.
 */
import { type ChildProcess, execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

import { AGENT_RUNNER_ENTRY, BUN_BIN, DATA_DIR } from './config.js';
import { log } from './log.js';

/** Grace period (ms) between SIGTERM and SIGKILL — mirrors `docker stop -t 1`. */
const STOP_GRACE_MS = 2000;

export interface AgentHandle {
  process: ChildProcess;
  pid: number;
  pidfile: string;
}

/**
 * Spawn the agent-runner as a host subprocess: `bun run <agent-runner entry>`
 * with the given cwd + env. Writes a pidfile under the session dir for
 * cross-restart orphan reaping.
 */
export function spawnAgentProcess(opts: { cwd: string; env: NodeJS.ProcessEnv; sessionDir: string }): AgentHandle {
  const child = spawn(BUN_BIN, ['run', AGENT_RUNNER_ENTRY], {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const pidfile = path.join(opts.sessionDir, '.agent.pid');
  const pid = child.pid ?? -1;
  try {
    if (pid > 0) fs.writeFileSync(pidfile, String(pid));
  } catch (err) {
    log.warn('Failed to write agent pidfile', { pidfile, err });
  }
  // Remove the pidfile on exit — but only if it still references THIS process,
  // so a fast respawn (which rewrites it with the new pid) isn't clobbered.
  child.once('close', () => {
    try {
      if (fs.readFileSync(pidfile, 'utf-8').trim() === String(pid)) fs.rmSync(pidfile, { force: true });
    } catch {
      /* gone already */
    }
  });
  return { process: child, pid, pidfile };
}

/** Stop an agent: SIGTERM, then SIGKILL after a grace period if still alive. */
export function stopProcess(handle: AgentHandle, graceMs = STOP_GRACE_MS): void {
  const child = handle.process;
  if (child.exitCode != null || child.signalCode != null) return; // already exited
  const timer = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }, graceMs);
  timer.unref?.();
  child.once('close', () => clearTimeout(timer));
  try {
    child.kill('SIGTERM');
  } catch {
    clearTimeout(timer);
    try {
      child.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
}

/** No daemon to start; verify Bun is on PATH so spawns don't fail cryptically. */
export function ensureRuntimeReady(): void {
  try {
    execSync(`command -v ${BUN_BIN}`, { stdio: 'pipe' });
    log.debug('Bun runtime available', { bun: BUN_BIN });
  } catch (err) {
    log.error('Bun not found on PATH — agents cannot run', { bun: BUN_BIN, err });
    throw new Error(`Bun runtime (${BUN_BIN}) is required but was not found on PATH`);
  }
}

/**
 * Reap orphaned agent processes from THIS install's previous runs.
 *
 * Scans every session's `.agent.pid` under data/v2-sessions. A pid is killed
 * only if it's alive AND its cmdline references this install's agent-runner
 * entry (AGENT_RUNNER_ENTRY embeds the checkout path), so peer installs are
 * never touched. Stale pidfiles (dead pid) are unlinked.
 */
export function cleanupOrphans(): void {
  let pidfiles: string[];
  try {
    pidfiles = findPidfiles(path.join(DATA_DIR, 'v2-sessions'));
  } catch {
    return;
  }
  let reaped = 0;
  for (const pidfile of pidfiles) {
    let pid: number;
    try {
      pid = parseInt(fs.readFileSync(pidfile, 'utf-8').trim(), 10);
    } catch {
      continue;
    }
    if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) {
      rm(pidfile);
      continue;
    }
    if (!isOurAgent(pid)) continue; // alive but belongs to another install — leave it
    try {
      process.kill(pid, 'SIGTERM');
      reaped++;
    } catch {
      /* already gone */
    }
    rm(pidfile);
  }
  if (reaped > 0) log.info('Reaped orphaned agent processes', { count: reaped });
}

function findPidfiles(base: string): string[] {
  const out: string[] = [];
  for (const group of fs.readdirSync(base)) {
    let sessions: string[];
    try {
      sessions = fs.readdirSync(path.join(base, group));
    } catch {
      continue;
    }
    for (const session of sessions) {
      const pidfile = path.join(base, group, session, '.agent.pid');
      if (fs.existsSync(pidfile)) out.push(pidfile);
    }
  }
  return out;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isOurAgent(pid: number): boolean {
  try {
    // Linux: /proc/<pid>/cmdline is NUL-separated.
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf-8').replace(/\0/g, ' ').includes(AGENT_RUNNER_ENTRY);
  } catch {
    // No /proc (e.g. macOS) — fall back to `ps`.
    try {
      return execSync(`ps -o command= -p ${pid}`, { encoding: 'utf-8' }).includes(AGENT_RUNNER_ENTRY);
    } catch {
      return false;
    }
  }
}

function rm(p: string): void {
  try {
    fs.rmSync(p, { force: true });
  } catch {
    /* ignore */
  }
}
