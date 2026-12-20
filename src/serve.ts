/**
 * AI tool mode: mcp-nearmiss offers a `scan_mcp_server` tool to AI apps over MCP (stdio).
 * Nothing is hosted: the user's AI app starts this process locally when it needs it.
 *
 * Security: scanning a *local* server means starting a program. That is off unless the
 * user switched it on with --allow-local when installing. Remote (URL) scans are always allowed.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod';
import { connect, describeTarget, type Target } from './connect.js';
import { formatMarkdown } from './report.js';
import { runChecks } from './run.js';
import { VERSION } from './version.js';

export interface ServeOptions {
  allowLocal: boolean;
}

// Strict on purpose: this tool practises what it preaches. Misspelled arguments get a clear error.
const inputSchema = z.strictObject({
  url: z
    .string()
    .url()
    .optional()
    .describe('Remote MCP server URL (Streamable HTTP), e.g. "https://example.com/mcp". Give either url or command.'),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe('HTTP headers for a remote server, e.g. {"Authorization": "Bearer <token>"}.'),
  command: z
    .string()
    .optional()
    .describe('Command that starts a local MCP server over stdio, e.g. "node". Requires the user to have enabled --allow-local.'),
  args: z.array(z.string()).optional().describe('Arguments for command, e.g. ["dist/index.js"].'),
  env: z.record(z.string(), z.string()).optional().describe('Extra environment variables for the local server.'),
  fixtures: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .optional()
    .describe('Known-good arguments per tool, e.g. {"list_issues": {"owner": "acme", "repo": "api"}}. Enables full-confidence checks.'),
  tools: z.array(z.string()).optional().describe('Only check these tool names.'),
  timeoutMs: z.number().int().min(1000).max(120000).optional().describe('Per-call timeout in milliseconds (default 15000).'),
});

type ScanArgs = z.infer<typeof inputSchema>;

const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) });

export async function scanTool(args: ScanArgs, opts: ServeOptions) {
  if (!args.url === !args.command) {
    return text('Provide exactly one of "url" (remote server) or "command" (local server).', true);
  }
  if (args.command && !opts.allowLocal) {
    return text(
      'Scanning a local server means starting a program, which is disabled. ' +
        'The user can enable it by adding --allow-local to this tool\'s install command, e.g. ' +
        '"npx -y mcp-nearmiss serve --allow-local". Remote scans via "url" work without it.',
      true,
    );
  }
  const target: Target = args.url
    ? { url: args.url, headers: args.headers }
    : { command: args.command, args: args.args ?? [], env: args.env };

  let conn;
  try {
    conn = await connect(target, args.timeoutMs ?? 15_000);
  } catch (e) {
    return text(`Could not connect to ${describeTarget(target)}: ${e instanceof Error ? e.message : String(e)}`, true);
  }
  try {
    // Read-only tools only. Write tools are never called from AI tool mode.
    const report = await runChecks(describeTarget(target), conn.tools, conn.call, { fixtures: args.fixtures, only: args.tools });
    const notProbed = report.tools.filter((t) => !t.tested);
    const footer = [
      '',
      `${report.tools.length} tools checked, ${report.tools.length - notProbed.length} probed.`,
      notProbed.length ? `Not probed: ${notProbed.map((t) => `${t.tool} (${t.skipReason})`).join('; ')}` : '',
      report.findings.length
        ? 'Next: fix the findings (each includes a suggested fix), then scan again to confirm.'
        : 'No silent near-miss acceptance found.',
    ]
      .filter(Boolean)
      .join('\n');
    return text(formatMarkdown(report) + '\n' + footer);
  } finally {
    await conn.close();
  }
}

export async function serve(opts: ServeOptions): Promise<void> {
  const server = new McpServer({ name: 'mcp-nearmiss', version: VERSION });
  server.registerTool(
    'scan_mcp_server',
    {
      title: 'Scan an MCP server for silent wrong answers',
      description:
        'Tests an MCP server for near-miss inputs AI agents send (wrong case, short names, misspelled options, out-of-range values) ' +
        'that the server accepts without error and answers wrongly. Only calls the target\'s read-only tools. ' +
        'Use after building or changing an MCP server. Returns findings with a reproduction and a suggested fix for each.',
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => scanTool(args, opts),
  );
  await server.connect(new StdioServerTransport());
}
