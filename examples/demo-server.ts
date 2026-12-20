/**
 * A demo MCP server that reproduces real silent-acceptance bugs:
 *  - search_issues: exact-match filters with undocumented values (kubeflow/docs-agent#379)
 *  - list_tickets: enum not validated, so wrong case silently returns nothing
 *  - list_commits: unknown params dropped, bounds not enforced, raw decoder errors (github/github-mcp-server#3759, #3762)
 *  - get_user: bad input rejected as a JSON-RPC protocol error the model never sees (SEP-1303),
 *    and "Error: ..." replies without isError
 *
 * Run with --strict for a well-behaved version of the same server.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';

const STRICT = process.argv.includes('--strict');

const ISSUES = [
  { id: 1, repo: 'acme/pipelines', state: 'open', title: 'Pipeline run stuck in Pending' },
  { id: 2, repo: 'acme/pipelines', state: 'closed', title: 'Retry button does nothing' },
  { id: 3, repo: 'acme/notebooks', state: 'open', title: 'Kernel dies on large dataframes' },
];
const TICKETS = [
  { id: 'T-1', status: 'open', subject: 'Refund not received' },
  { id: 'T-2', status: 'closed', subject: 'Password reset' },
];
const COMMITS = Array.from({ length: 45 }, (_, i) => ({ sha: `c0ffee${i}`, message: `commit ${i}` }));

type Schema = {
  type: 'object';
  properties: Record<string, { type: string; enum?: string[]; minimum?: number; maximum?: number; description?: string }>;
  required?: string[];
  additionalProperties?: boolean;
};

const TOOLS: { name: string; description: string; inputSchema: Schema; annotations?: Record<string, boolean> }[] = [
  {
    name: 'search_issues',
    description: 'Search issues across repositories.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text' },
        repo: STRICT
          ? { type: 'string', description: 'Repository as "owner/name", e.g. "acme/pipelines"' }
          : { type: 'string', description: 'Repository' },
        state: STRICT ? { type: 'string', enum: ['open', 'closed', 'all'] } : { type: 'string', description: 'Issue state' },
      },
      required: ['query'],
      ...(STRICT ? { additionalProperties: false } : {}),
    },
  },
  {
    name: 'list_tickets',
    description: 'List support tickets.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'closed'] },
        // Buggy: a different spelling from list_commits' `perPage` (github-mcp-server#3605 pattern).
        ...(STRICT ? { perPage: { type: 'integer', minimum: 1, maximum: 100 } } : { per_page: { type: 'integer' } }),
      },
      ...(STRICT ? { additionalProperties: false } : {}),
    },
  },
  {
    name: 'list_commits',
    description: 'List commits, newest first.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', minimum: 1 },
        perPage: { type: 'integer', minimum: 1, maximum: 100 },
      },
      ...(STRICT ? { additionalProperties: false } : {}),
    },
  },
  {
    name: 'get_ticket',
    description: 'Get one support ticket by ID.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Ticket ID, e.g. "T-1"' },
        fields: { type: 'string', enum: ['summary', 'full'] },
        maxComments: { type: 'integer', minimum: 0, maximum: 50 },
      },
      required: ['id'],
      ...(STRICT ? { additionalProperties: false } : {}),
    },
  },
  {
    name: 'get_account',
    description: 'Get the account behind the API key.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { verbose: { type: 'boolean' } } },
  },
  {
    name: 'get_user',
    description: 'Get a user by ID.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'User ID, e.g. "u-1"' },
        include: { type: 'string', enum: ['profile', 'activity'] },
      },
      required: ['id'],
      ...(STRICT ? { additionalProperties: false } : {}),
    },
  },
  {
    name: 'update_issue',
    description: 'Update an issue title or state.',
    inputSchema: {
      type: 'object',
      properties: {
        issue_number: { type: 'integer' },
        title: { type: 'string' },
        state: STRICT ? { type: 'string', enum: ['open', 'closed'] } : { type: 'string' },
      },
      required: ['issue_number'],
    },
  },
];

const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) });

/** Strict-mode validation: unknown keys, types, enums, bounds, each with a readable message. */
function validate(schema: Schema, args: Record<string, unknown>): string | undefined {
  for (const key of Object.keys(args)) {
    if (!(key in schema.properties)) return `Unknown parameter "${key}". Valid parameters: ${Object.keys(schema.properties).join(', ')}.`;
  }
  for (const key of schema.required ?? []) {
    if (args[key] === undefined) return `Missing required parameter "${key}".`;
  }
  for (const [key, value] of Object.entries(args)) {
    const p = schema.properties[key];
    if (p.type === 'integer' && !Number.isInteger(value)) return `"${key}" must be an integer.`;
    if (p.type === 'string' && typeof value !== 'string') return `"${key}" must be a string.`;
    if (p.enum && !p.enum.includes(value as string)) return `Invalid "${key}": ${JSON.stringify(value)}. Must be one of: ${p.enum.join(', ')}.`;
    if (typeof value === 'number' && p.minimum !== undefined && value < p.minimum) return `"${key}" must be >= ${p.minimum}.`;
    if (typeof value === 'number' && p.maximum !== undefined && value > p.maximum) return `"${key}" must be <= ${p.maximum}.`;
  }
  return undefined;
}

const server = new Server({ name: STRICT ? 'demo-strict' : 'demo-buggy', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = TOOLS.find((t) => t.name === req.params.name);
  if (!tool) return text(`Unknown tool "${req.params.name}".`, true);
  const args = (req.params.arguments ?? {}) as Record<string, unknown>;

  if (STRICT) {
    const problem = validate(tool.inputSchema, args);
    if (problem) return text(problem, true);
  }

  switch (tool.name) {
    case 'search_issues': {
      let state = args.state as string | undefined;
      if (STRICT && state === 'all') state = undefined;
      const repo = args.repo as string | undefined;
      if (STRICT && repo && !repo.includes('/')) return text(`"repo" must be "owner/name", e.g. "acme/pipelines". Got "${repo}".`, true);
      const sameRepo = (r: string) => (STRICT ? r.toLowerCase() === repo!.toLowerCase() : r === repo);
      const hits = ISSUES.filter(
        (i) =>
          (!repo || sameRepo(i.repo)) &&
          (!state || i.state === state) &&
          i.title.toLowerCase().includes(String(args.query ?? '').toLowerCase()),
      );
      return text(hits.length ? hits.map((i) => `#${i.id} [${i.state}] ${i.repo}: ${i.title}`).join('\n') : 'No issues found for your query.');
    }
    case 'list_tickets': {
      const hits = TICKETS.filter((t) => !args.status || t.status === args.status);
      return text(hits.length ? hits.map((t) => `${t.id} [${t.status}] ${t.subject}`).join('\n') : 'No tickets found.');
    }
    case 'list_commits': {
      for (const key of ['page', 'perPage']) {
        if (args[key] !== undefined && typeof args[key] !== 'number') {
          // Mimics a raw Go decoder error leaking to the agent.
          return text(`json: cannot unmarshal string into Go struct field ListCommitsInput.${key} of type int`, true);
        }
      }
      const page = (args.page as number | undefined) ?? 1;
      const perPage = (args.perPage as number | undefined) ?? 30;
      const slice = COMMITS.slice((page - 1) * perPage, page * perPage);
      return text(JSON.stringify(slice));
    }
    case 'get_ticket': {
      const ticket = TICKETS.find((t) => t.id === args.id);
      if (!ticket) return text(`Ticket "${args.id}" not found.`, true);
      return text(`${ticket.id} [${ticket.status}] ${ticket.subject}`);
    }
    case 'get_account':
      // Fails before looking at any input, in both modes: must not produce findings.
      return text('Unauthorized: missing API key.', true);
    case 'get_user': {
      if (!STRICT && args.include !== undefined && args.include !== 'profile' && args.include !== 'activity') {
        // Buggy: a protocol error, which clients don't forward to the model.
        throw new McpError(ErrorCode.InvalidParams, `Invalid include: ${String(args.include)}`);
      }
      if (args.id !== 'u-1') {
        // Buggy: reads like an error but isn't flagged as one.
        return STRICT ? text(`No user with id "${args.id}".`, true) : text(`Error: no user with id "${args.id}"`);
      }
      return text('u-1: Ada (admin)');
    }
    case 'update_issue':
      return text(`Updated issue #${args.issue_number}.`);
  }
  return text('Not implemented.', true);
});

await server.connect(new StdioServerTransport());
