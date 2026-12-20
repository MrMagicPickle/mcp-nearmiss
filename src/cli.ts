#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { connect, describeTarget, type Target } from './connect.js';
import { formatMarkdown, formatText } from './report.js';
import { runChecks } from './run.js';
import { serve } from './serve.js';
import { VERSION } from './version.js';

const HELP = `mcp-nearmiss ${VERSION}: find where an MCP server silently accepts the near-miss inputs AI agents send.

Usage:
  mcp-nearmiss [options] -- <command> [args...]     local server (stdio)
  mcp-nearmiss [options] --url <https://.../mcp>     remote server (Streamable HTTP)
  mcp-nearmiss serve [--allow-local]                 AI tool mode: offer a scan_mcp_server tool to your AI app

AI tool mode runs on your computer (no hosting). Add it to your AI app, e.g.:
  claude mcp add nearmiss -- npx -y mcp-nearmiss serve
Remote URLs can always be scanned. --allow-local also lets the AI scan local servers,
which means starting a program you or it name, so only enable it if you are comfortable with that.

Options:
  --url <url>           Remote MCP server URL
  --header "K: V"       HTTP header for remote servers (repeatable)
  --env KEY=VALUE       Environment variable for a local server (repeatable)
  --fixtures <file>     JSON file of known-good arguments: { "tool_name": { ... } }
  --tool <name>         Only check this tool (repeatable)
  --allow-writes        Also call tools that may write. Only use on servers you own.
  --format <fmt>        text (default), md, or json
  --timeout <ms>        Per-call timeout (default 15000)
  --no-fail             Exit 0 even when findings are reported
  -h, --help            Show this help

Examples:
  npx mcp-nearmiss -- npx -y @modelcontextprotocol/server-everything
  npx mcp-nearmiss --url https://example.com/mcp --header "Authorization: Bearer YOUR_TOKEN"
`;

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv[0] === 'serve') {
    const extra = argv.slice(1).filter((a) => a !== '--allow-local');
    if (extra.length) throw new Error(`Unknown option for serve: ${extra.join(' ')}. Only --allow-local is supported.`);
    await serve({ allowLocal: argv.includes('--allow-local') });
    return -1; // keep running: the AI app talks to us over stdio until it closes the connection
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      header: { type: 'string', multiple: true },
      env: { type: 'string', multiple: true },
      fixtures: { type: 'string' },
      tool: { type: 'string', multiple: true },
      'allow-writes': { type: 'boolean', default: false },
      format: { type: 'string', default: 'text' },
      timeout: { type: 'string', default: '15000' },
      'no-fail': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help || (!values.url && !positionals.length)) {
    process.stdout.write(HELP);
    return values.help ? 0 : 2;
  }

  const target: Target = values.url
    ? { url: values.url, headers: pairs(values.header, ':') }
    : { command: positionals[0], args: positionals.slice(1), env: pairs(values.env, '=') };

  const fixtures = values.fixtures ? JSON.parse(readFileSync(values.fixtures, 'utf8')) : undefined;
  const format = values.format ?? 'text';
  const log = (msg: string) => format === 'text' && process.stderr.write(msg);

  log(`Connecting to ${describeTarget(target)} ...\n`);
  const conn = await connect(target, Number(values.timeout));
  try {
    const report = await runChecks(describeTarget(target), conn.tools, conn.call, {
      fixtures,
      only: values.tool,
      allowWrites: values['allow-writes'],
      onProgress: (t) => log(`  probing ${t}\n`),
    });
    log('\n');
    const body = format === 'json' ? JSON.stringify(report, null, 2) : format === 'md' ? formatMarkdown(report) : formatText(report);
    process.stdout.write(`${body}\n`);
    const serious = report.findings.some((f) => f.severity !== 'low');
    return serious && !values['no-fail'] ? 1 : 0;
  } finally {
    await conn.close();
  }
}

function pairs(items: string[] | undefined, sep: string): Record<string, string> | undefined {
  if (!items?.length) return undefined;
  const out: Record<string, string> = {};
  for (const item of items) {
    const i = item.indexOf(sep);
    if (i < 1) throw new Error(`Expected KEY${sep}VALUE, got "${item}"`);
    out[item.slice(0, i).trim()] = item.slice(i + 1).trim();
  }
  return out;
}

main().then(
  (code) => {
    if (code >= 0) process.exit(code); // -1: serve mode keeps the process alive
  },
  (err) => {
    process.stderr.write(`mcp-nearmiss: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  },
);
