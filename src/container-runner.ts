/**
 * Agent Runner v2 (Docker-free)
 *
 * Spawns each session's agent-runner as a plain Bun subprocess on the host
 * (see process-runner.ts). The runner reads real host paths from env (the
 * NANOCLAW_* contract) and polls the session DB. No containers, no bind mounts.
 */
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import {
  CONTAINER_IMAGE,
  CONTAINER_IMAGE_BASE,
  DATA_DIR,
  GROUPS_DIR,
  TIMEZONE,
  resolveClaudeExecutable,
} from './config.js';
import { materializeContainerJson } from './container-config.js';
import { getContainerConfig, updateContainerConfigScalars } from './db/container-configs.js';
import { CONTAINER_RUNTIME_BIN } from './container-runtime.js';
import { composeGroupClaudeMd } from './claude-md-compose.js';
import { getAgentGroup } from './db/agent-groups.js';
import { getDb, hasTable } from './db/connection.js';
import { initGroupFilesystem } from './group-init.js';
import { stopTypingRefresh } from './modules/typing/index.js';
import { log } from './log.js';
import { validateAdditionalMounts } from './modules/mount-security/index.js';
// Provider host-side config barrel — each provider that needs host-side
// setup self-registers on import.
import './providers/index.js';
import {
  getProviderContainerConfig,
  providerProvidesAgentSurfaces,
  type ProviderContainerContribution,
} from './providers/provider-container-registry.js';
import { type AgentHandle, spawnAgentProcess, stopProcess } from './process-runner.js';
import {
  heartbeatPath,
  markContainerRunning,
  markContainerStopped,
  sessionDir,
  writeSessionRouting,
} from './session-manager.js';
import type { AgentGroup, Session } from './types.js';

/** Active agent subprocesses tracked by session ID. */
const activeContainers = new Map<string, { handle: AgentHandle }>();

/**
 * In-flight wake promises, keyed by session id. Deduplicates concurrent
 * `wakeContainer` calls while the first spawn is still mid-setup — otherwise a
 * second wake in that window passes the `activeContainers.has` check and spawns
 * a duplicate agent against the same session directory, producing racy
 * double-replies.
 */
const wakePromises = new Map<string, Promise<boolean>>();

export function getActiveContainerCount(): number {
  return activeContainers.size;
}

export function isContainerRunning(sessionId: string): boolean {
  return activeContainers.has(sessionId);
}

/**
 * Wake up the agent for a session. If already running or mid-spawn, no-op
 * (the in-flight wake promise is reused).
 *
 * Contract: never throws. Returns `true` on successful spawn, `false` on a
 * transient spawn failure. Callers don't need to wrap — the inbound row stays
 * pending and host-sweep retries on its next tick.
 */
export function wakeContainer(session: Session): Promise<boolean> {
  if (activeContainers.has(session.id)) {
    log.debug('Agent already running', { sessionId: session.id });
    return Promise.resolve(true);
  }
  const existing = wakePromises.get(session.id);
  if (existing) {
    log.debug('Agent wake already in-flight — joining existing promise', { sessionId: session.id });
    return existing;
  }
  const promise = spawnContainer(session)
    .then(() => true)
    .catch((err) => {
      log.warn('wakeContainer failed — host-sweep will retry', { sessionId: session.id, err });
      return false;
    })
    .finally(() => {
      wakePromises.delete(session.id);
    });
  wakePromises.set(session.id, promise);
  return promise;
}

async function spawnContainer(session: Session): Promise<void> {
  const agentGroup = getAgentGroup(session.agent_group_id);
  if (!agentGroup) {
    log.error('Agent group not found', { agentGroupId: session.agent_group_id });
    return;
  }

  // Refresh the destination map and default reply routing so any admin
  // changes take effect on wake. Destinations come from the agent-to-agent
  // module — skip when the module isn't installed (table absent).
  if (hasTable(getDb(), 'agent_destinations')) {
    const { writeDestinations } = await import('./modules/agent-to-agent/write-destinations.js');
    writeDestinations(agentGroup.id, session.id);
  }
  writeSessionRouting(agentGroup.id, session.id);

  // Materialize container.json from DB — writes fresh file and returns the
  // config object, threaded through provider resolution + computePaths.
  const containerConfig = materializeContainerJson(agentGroup.id);

  // Per-group filesystem state lives forever after first creation. Init is
  // idempotent. Runs before the provider contribution so a surfaces-providing
  // provider finds the group dir ready.
  const providerName = resolveProviderName(session.agent_provider, containerConfig.provider);
  initGroupFilesystem(agentGroup, { provider: providerName });

  const { provider, contribution } = resolveProviderContribution(session, agentGroup, containerConfig);
  const paths = computePaths(agentGroup, session, containerConfig, provider, contribution);
  const env = computeEnv(paths, contribution);

  log.info('Spawning agent', { sessionId: session.id, agentGroup: agentGroup.name });

  // Clear any orphan heartbeat from a previous instance — the sweep's ceiling
  // check treats a missing file as "fresh spawn, give grace" (host-sweep.ts).
  fs.rmSync(heartbeatPath(agentGroup.id, session.id), { force: true });

  const handle = spawnAgentProcess({ cwd: paths.agentDir, env, sessionDir: paths.workspaceDir });

  activeContainers.set(session.id, { handle });
  markContainerRunning(session.id);

  // Log stderr. An agent that dies at boot (unknown provider, missing binary,
  // bad config) explains itself only here — and debug is below the default log
  // level — so keep a tail to surface on a non-zero exit.
  const stderrTail: string[] = [];
  handle.process.stderr?.on('data', (data) => {
    for (const line of data.toString().trim().split('\n')) {
      if (!line) continue;
      log.debug(line, { agent: agentGroup.folder });
      stderrTail.push(line);
      if (stderrTail.length > 10) stderrTail.shift();
    }
  });

  // stdout is unused in v2 (all IO is via session DB)
  handle.process.stdout?.on('data', () => {});

  // No host-side idle timeout. Stale/stuck detection is driven by the host
  // sweep reading heartbeat mtime + processing_ack claim age + container_state.

  handle.process.on('close', (code) => {
    activeContainers.delete(session.id);
    markContainerStopped(session.id);
    stopTypingRefresh(session.id);
    // code null = killed by signal (normal shutdown path), not a boot failure.
    if (code !== 0 && code !== null && stderrTail.length > 0) {
      log.warn('Container exited non-zero', { sessionId: session.id, code, stderrTail });
    } else {
      log.info('Agent exited', { sessionId: session.id, code });
    }
  });

  handle.process.on('error', (err) => {
    activeContainers.delete(session.id);
    markContainerStopped(session.id);
    stopTypingRefresh(session.id);
    log.error('Agent spawn error', { sessionId: session.id, err });
  });
}

/**
 * Stop every running agent — called on graceful host shutdown. Without Docker
 * the agents are child processes; under systemd's control-group KillMode they'd
 * die with the host anyway, but nohup/launchd would orphan them, so stop them
 * explicitly.
 */
export function stopAllAgents(): void {
  for (const [sessionId, entry] of activeContainers) {
    log.info('Stopping agent on shutdown', { sessionId });
    stopProcess(entry.handle);
  }
}

/** Kill the agent for a session (SIGTERM → grace → SIGKILL). */
export function killContainer(sessionId: string, reason: string, onExit?: () => void): void {
  const entry = activeContainers.get(sessionId);
  if (!entry) return;

  // Register the exit hook BEFORE stopping so the respawn (used by restart /
  // self-mod) only fires once the old process is fully gone — preserves the
  // on_wake race fix.
  if (onExit) {
    entry.handle.process.once('close', onExit);
  }

  log.info('Killing agent', { sessionId, reason });
  stopProcess(entry.handle);
}

/**
 * Resolve the provider name for a session:
 *
 *   sessions.agent_provider → container_configs.provider → 'claude'
 *
 * Pure so the precedence can be unit-tested without a DB or filesystem.
 */
export function resolveProviderName(
  sessionProvider: string | null | undefined,
  containerConfigProvider: string | null | undefined,
): string {
  return (sessionProvider || containerConfigProvider || 'claude').toLowerCase();
}

function resolveProviderContribution(
  session: Session,
  agentGroup: AgentGroup,
  containerConfig: import('./container-config.js').ContainerConfig,
): { provider: string; contribution: ProviderContainerContribution } {
  const provider = resolveProviderName(session.agent_provider, containerConfig.provider);
  const fn = getProviderContainerConfig(provider);
  const contribution = fn
    ? fn({
        sessionDir: sessionDir(agentGroup.id, session.id),
        agentGroupId: agentGroup.id,
        groupDir: path.resolve(GROUPS_DIR, agentGroup.folder),
        selectedSkills: selectedSkillNames(containerConfig),
        hostEnv: process.env,
      })
    : {};
  return { provider, contribution };
}

interface AgentPaths {
  /** Session dir — set as NANOCLAW_WORKSPACE_DIR (inbound/outbound db, heartbeat, outbox). */
  workspaceDir: string;
  /** Group dir — the agent's cwd and NANOCLAW_AGENT_DIR (container.json, CLAUDE.md, memory). */
  agentDir: string;
  /** Per-session dir holding symlinks to additional mounts (NANOCLAW_EXTRA_DIR). */
  extraDir: string;
  globalDir?: string;
  skillsDir?: string;
  claudeConfigDir?: string;
}

/**
 * Resolve the real host directories the agent subprocess runs against, and
 * perform the per-spawn side effects (skill symlinks, CLAUDE.md compose,
 * additional-mount symlinks). Replaces the old bind-mount builder — without
 * Docker there is no path translation, so the runner uses these paths directly
 * via the NANOCLAW_* env contract.
 */
export function computePaths(
  agentGroup: AgentGroup,
  session: Session,
  containerConfig: import('./container-config.js').ContainerConfig,
  provider: string,
  providerContribution: ProviderContainerContribution,
): AgentPaths {
  const projectRoot = process.cwd();
  const defaultSurfaces = !providerProvidesAgentSurfaces(provider);

  const sessDir = sessionDir(agentGroup.id, session.id);
  const groupDir = path.resolve(GROUPS_DIR, agentGroup.folder);
  const claudeDir = path.join(DATA_DIR, 'v2-sessions', agentGroup.id, '.claude-shared');
  const skillsSrc = path.join(projectRoot, 'container', 'skills');

  if (defaultSurfaces) {
    // Point skill symlinks at the real shared skills dir, then regenerate
    // CLAUDE.md from the shared base + enabled fragments.
    syncSkillSymlinks(claudeDir, containerConfig, skillsSrc);
    composeGroupClaudeMd(agentGroup);
  }

  // Additional mounts → symlinks under <sessDir>/extra so the agent-runner's
  // EXTRA_DIR scan surfaces them. There are no bind mounts now, so the RW/RO
  // distinction is advisory (the agent runs as the host user). Provider-
  // contributed mounts are NOT symlinked here — non-default providers that need
  // host-mode mount handling are out of scope for the Docker-free default.
  const extraDir = path.join(sessDir, 'extra');
  const extraMounts =
    containerConfig.additionalMounts && containerConfig.additionalMounts.length > 0
      ? validateAdditionalMounts(containerConfig.additionalMounts, agentGroup.name)
      : [];
  if (extraMounts.length > 0) {
    fs.mkdirSync(extraDir, { recursive: true });
    for (const m of extraMounts) {
      const rel = m.containerPath.replace(/^\/workspace\/extra\//, '').replace(/^\/+/, '');
      if (!rel) continue;
      const linkPath = path.join(extraDir, rel);
      fs.mkdirSync(path.dirname(linkPath), { recursive: true });
      try {
        fs.rmSync(linkPath, { force: true });
        fs.symlinkSync(m.hostPath, linkPath);
      } catch (err) {
        log.warn('Failed to link additional mount', { linkPath, hostPath: m.hostPath, err });
      }
    }
  }

  const globalDir = path.join(GROUPS_DIR, 'global');

  return {
    workspaceDir: sessDir,
    agentDir: groupDir,
    extraDir,
    globalDir: fs.existsSync(globalDir) ? globalDir : undefined,
    skillsDir: fs.existsSync(skillsSrc) ? skillsSrc : undefined,
    claudeConfigDir: defaultSurfaces ? claudeDir : undefined,
  };
}

/**
 * Compute the env the agent subprocess runs with — the NANOCLAW_* path contract
 * (read by container/agent-runner/src/paths.ts) plus TZ, credentials, and any
 * provider-contributed vars. ANTHROPIC_API_KEY and PATH are inherited via
 * process.env; the agent authenticates with the host's Claude login.
 */
function computeEnv(paths: AgentPaths, providerContribution: ProviderContainerContribution): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TZ: TIMEZONE,
    NANOCLAW_WORKSPACE_DIR: paths.workspaceDir,
    NANOCLAW_AGENT_DIR: paths.agentDir,
    NANOCLAW_EXTRA_DIR: paths.extraDir,
  };
  if (paths.globalDir) env.NANOCLAW_GLOBAL_DIR = paths.globalDir;
  if (paths.skillsDir) env.NANOCLAW_SKILLS_DIR = paths.skillsDir;
  if (paths.claudeConfigDir) env.CLAUDE_CONFIG_DIR = paths.claudeConfigDir;
  const claudeExe = resolveClaudeExecutable();
  if (claudeExe) env.NANOCLAW_CLAUDE_EXECUTABLE = claudeExe;
  if (providerContribution.env) Object.assign(env, providerContribution.env);
  return env;
}

/**
 * Sync skill symlinks in .claude-shared/skills/ to match the container.json
 * selection. Targets point at the real shared skills dir on the host. Stale
 * links (including old container-path `/app/skills/...` targets) are relinked.
 */
function syncSkillSymlinks(
  claudeDir: string,
  containerConfig: import('./container-config.js').ContainerConfig,
  skillsSrc: string,
): void {
  const skillsDir = path.join(claudeDir, 'skills');
  if (!fs.existsSync(skillsDir)) {
    fs.mkdirSync(skillsDir, { recursive: true });
  }

  const desired = selectedSkillNames(containerConfig);
  const desiredSet = new Set(desired);

  // Remove symlinks not in the desired set
  for (const entry of fs.readdirSync(skillsDir)) {
    const entryPath = path.join(skillsDir, entry);
    let isSymlink = false;
    try {
      isSymlink = fs.lstatSync(entryPath).isSymbolicLink();
    } catch {
      continue;
    }
    if (isSymlink && !desiredSet.has(entry)) {
      fs.unlinkSync(entryPath);
    }
  }

  // Create/repoint symlinks for desired skills (real host-path targets).
  for (const skill of desired) {
    const linkPath = path.join(skillsDir, skill);
    const target = path.join(skillsSrc, skill);
    let currentTarget: string | null = null;
    try {
      currentTarget = fs.readlinkSync(linkPath);
    } catch {
      /* missing */
    }
    if (currentTarget === target) continue;
    try {
      fs.rmSync(linkPath, { force: true });
      fs.symlinkSync(target, linkPath);
    } catch (err) {
      log.warn('Failed to link skill', { linkPath, target, err });
    }
  }
}

/**
 * Resolve the group's skill selection to concrete names — `'all'` recomputes
 * from `container/skills/` so newly-added upstream skills appear automatically.
 */
function selectedSkillNames(containerConfig: import('./container-config.js').ContainerConfig): string[] {
  if (containerConfig.skills !== 'all') return containerConfig.skills;
  const sharedSkillsDir = path.join(process.cwd(), 'container', 'skills');
  return fs.existsSync(sharedSkillsDir)
    ? fs.readdirSync(sharedSkillsDir).filter((e) => {
        try {
          return fs.statSync(path.join(sharedSkillsDir, e)).isDirectory();
        } catch {
          return false;
        }
      })
    : [];
}

/**
 * Build a per-agent-group Docker image with custom packages.
 *
 * @deprecated Docker-free build: this is dead once the package self-mod flow is
 * removed (it still references the legacy Docker image build). Retained only
 * until the cleanup commit removes its callers.
 */
export async function buildAgentGroupImage(agentGroupId: string): Promise<void> {
  const agentGroup = getAgentGroup(agentGroupId);
  if (!agentGroup) throw new Error('Agent group not found');

  const configRow = getContainerConfig(agentGroup.id);
  if (!configRow) throw new Error('Container config not found');
  const aptPackages = JSON.parse(configRow.packages_apt) as string[];
  const npmPackages = JSON.parse(configRow.packages_npm) as string[];
  if (aptPackages.length === 0 && npmPackages.length === 0) {
    throw new Error('No packages to install. Use install_packages first.');
  }

  let dockerfile = `FROM ${CONTAINER_IMAGE}\nUSER root\n`;
  if (aptPackages.length > 0) {
    dockerfile += `RUN apt-get update && apt-get install -y ${aptPackages.join(' ')} && rm -rf /var/lib/apt/lists/*\n`;
  }
  if (npmPackages.length > 0) {
    const allowlist = npmPackages.map((p) => `echo 'only-built-dependencies[]=${p}' >> /root/.npmrc`).join(' && ');
    dockerfile += `RUN ${allowlist} && pnpm install -g ${npmPackages.join(' ')}\n`;
  }
  dockerfile += 'USER node\n';

  const imageTag = `${CONTAINER_IMAGE_BASE}:${agentGroupId}`;

  log.info('Building per-agent-group image', { agentGroupId, imageTag, apt: aptPackages, npm: npmPackages });

  const tmpDockerfile = path.join(DATA_DIR, `Dockerfile.${agentGroupId}`);
  fs.writeFileSync(tmpDockerfile, dockerfile);
  try {
    execSync(`${CONTAINER_RUNTIME_BIN} build -t ${imageTag} -f ${tmpDockerfile} .`, {
      cwd: DATA_DIR,
      stdio: 'pipe',
      timeout: 900_000,
    });
  } finally {
    fs.unlinkSync(tmpDockerfile);
  }

  updateContainerConfigScalars(agentGroup.id, { image_tag: imageTag });

  log.info('Per-agent-group image built', { agentGroupId, imageTag });
}
