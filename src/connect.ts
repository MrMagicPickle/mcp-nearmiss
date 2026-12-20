import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { VERSION } from './version.js';
import type { CallFn, CallOutcome, ToolInfo } from './types.js';

export interface Target {
  /** Remote server (Streamable HTTP). */
  url?: string;
  headers?: Record<string, string>;
  /** Local server started as a subprocess (stdio). */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface Connection {
  tools: ToolInfo[];
  call: CallFn;
  close: () => Promise<void>;
}

/** Text that is plainly an error even though isError was not set. */
const SOFT_ERROR = /^\s*(error\b|invalid\b|failed\b|exception\b|unknown (parameter|argument|field|property))/i;
/** An error line inside a short reply, e.g. Hugging Face's "# repo\n\n- Error: Could not find …". */
const SOFT_ERROR_LINE = /^\s*(?:[-*>#]+\s*)?(?:\*\*)?(error|failed|invalid)(?:\*\*)?\s*:/im;

/** Exported for tests. */
export function isSoftError(text: string): boolean {
  return SOFT_ERROR.test(text) || (text.length <= 600 && SOFT_ERROR_LINE.test(text));
}

export function describeTarget(t: Target): string {
  return t.url ?? [t.command, ...(t.args ?? [])].join(' ');
}

export async function connect(target: Target, timeoutMs = 15_000): Promise<Connection> {
  let transport: Transport;
  if (target.url) {
    transport = new StreamableHTTPClientTransport(new URL(target.url), {
      requestInit: target.headers ? { headers: target.headers } : undefined,
    });
  } else if (target.command) {
    transport = new StdioClientTransport({
      command: target.command,
      args: target.args ?? [],
      env: { ...getDefaultEnvironment(), ...(target.env ?? {}) },
      stderr: 'ignore',
    });
  } else {
    throw new Error('Give either a server URL or a command to start the server.');
  }
  return connectTransport(transport, timeoutMs);
}

/** Connect over any MCP transport (also used by tests with an in-memory transport). */
export async function connectTransport(transport: Transport, timeoutMs = 15_000): Promise<Connection> {
  const client = new Client({ name: 'mcp-nearmiss', version: VERSION });
  await client.connect(transport);

  const tools: ToolInfo[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
    tools.push(...(page.tools as ToolInfo[]));
    cursor = page.nextCursor;
  } while (cursor);

  const call: CallFn = async (name, args) => {
    try {
      // Raw request on purpose: client.callTool() also validates output client-side,
      // which would blur "the server rejected it" with "the client rejected it".
      const res = await client.request(
        { method: 'tools/call', params: { name, arguments: args } },
        CallToolResultSchema,
        { timeout: timeoutMs },
      );
      const text = resultText(res);
      if (res.isError) return { kind: 'tool-error', text };
      if (isSoftError(text)) return { kind: 'soft-error', text };
      return { kind: 'ok', text };
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      if (e instanceof McpError && e.code === ErrorCode.RequestTimeout) return { kind: 'timeout', text } satisfies CallOutcome;
      return { kind: 'protocol-error', text };
    }
  };

  return { tools, call, close: () => client.close() };
}

function resultText(res: { content?: unknown[]; structuredContent?: unknown }): string {
  const parts = (res.content ?? []).map((c) => {
    const item = c as { type?: string; text?: string };
    return item.type === 'text' && typeof item.text === 'string' ? item.text : JSON.stringify(c);
  });
  if (!parts.length && res.structuredContent !== undefined) parts.push(JSON.stringify(res.structuredContent));
  return parts.join('\n');
}
