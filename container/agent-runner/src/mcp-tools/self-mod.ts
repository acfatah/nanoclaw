/**
 * Self-modification MCP tools: install_packages, add_mcp_server.
 *
 * `add_mcp_server` is fire-and-forget — it writes a system action row and
 * returns immediately; the host processes the request (including admin
 * approval) and notifies the agent via a chat message when complete. It just
 * updates `container.json` and restarts (bun runs TS directly — no build step
 * needed for a pure MCP wiring change).
 *
 * `install_packages` is DISABLED in the Docker-free build: there is no
 * per-agent container image to rebuild, and the host is one shared environment.
 * The tool stays registered (so the tool list / allowlist is stable) but is a
 * graceful no-op that tells the agent to ask an operator.
 */
import { writeMessageOut } from '../db/messages-out.js';
import { registerTools } from './server.js';
import type { McpToolDefinition } from './types.js';

function log(msg: string): void {
  console.error(`[mcp-tools] ${msg}`);
}

function generateId(): string {
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ok(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

function err(text: string) {
  return { content: [{ type: 'text' as const, text: `Error: ${text}` }], isError: true };
}

export const installPackages: McpToolDefinition = {
  tool: {
    name: 'install_packages',
    description:
      '(Unavailable in the Docker-free build.) Previously installed apt/npm packages into a per-agent container image; there is no longer a per-agent image to rebuild. Ask an operator to install packages on the host and restart the group.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        apt: { type: 'array', items: { type: 'string' }, description: 'apt packages (names only)' },
        npm: { type: 'array', items: { type: 'string' }, description: 'npm packages (names only)' },
        reason: { type: 'string', description: 'Why these packages are needed' },
      },
    },
  },
  async handler() {
    // No-op: no per-agent image exists in the Docker-free build. Return ok()
    // (not err) so the SDK doesn't surface a tool error — just inform the agent.
    return ok(
      'Package self-install is unavailable in the Docker-free build: there is no per-agent ' +
        'container image to rebuild. Ask an operator to install the apt/npm packages on the host, ' +
        'then restart the group.',
    );
  },
};

export const addMcpServer: McpToolDefinition = {
  tool: {
    name: 'add_mcp_server',
    description:
      'Wire an EXISTING third-party MCP server into YOUR per-agent runtime config — you must already know the exact `command` + `args` to invoke it (e.g. `npx @modelcontextprotocol/server-github`). Requires admin approval; fire-and-forget.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        name: { type: 'string', description: 'MCP server name (unique identifier)' },
        command: { type: 'string', description: 'Command to run the MCP server' },
        args: { type: 'array', items: { type: 'string' }, description: 'Command arguments' },
        env: { type: 'object', description: 'Environment variables for the server' },
      },
      required: ['name', 'command'],
    },
  },
  async handler(args) {
    const name = args.name as string;
    const command = args.command as string;
    if (!name || !command) return err('name and command are required');

    const requestId = generateId();
    writeMessageOut({
      id: requestId,
      kind: 'system',
      content: JSON.stringify({
        action: 'add_mcp_server',
        name,
        command,
        args: (args.args as string[]) || [],
        env: (args.env as Record<string, string>) || {},
      }),
    });

    log(`add_mcp_server: ${requestId} → "${name}" (${command})`);
    return ok(`MCP server request submitted. You will be notified when admin approves or rejects.`);
  },
};

registerTools([installPackages, addMcpServer]);
