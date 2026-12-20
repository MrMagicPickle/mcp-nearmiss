import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Connection } from '../src/connect.js';
import { runChecks } from '../src/run.js';
import { VERSION } from '../src/version.js';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const demo = fileURLToPath(new URL('../examples/demo-server.ts', import.meta.url));

const startServe = (...flags: string[]) => connect({ command: process.execPath, args: ['--import', 'tsx', cli, 'serve', ...flags] });

describe('AI tool mode (serve)', () => {
  let safe: Connection;
  let local: Connection;
  beforeAll(async () => {
    safe = await startServe();
    local = await startServe('--allow-local');
  });
  afterAll(async () => {
    await safe?.close();
    await local?.close();
  });

  it('offers one read-only scan_mcp_server tool with a strict input schema', () => {
    expect(safe.tools.map((t) => t.name)).toEqual(['scan_mcp_server']);
    expect(safe.tools[0].inputSchema.additionalProperties).toBe(false);
    expect(safe.tools[0].annotations?.readOnlyHint).toBe(true);
  });

  it('refuses to start local programs unless --allow-local was given', async () => {
    const out = await safe.call('scan_mcp_server', { command: process.execPath, args: ['--import', 'tsx', demo] });
    expect(out.kind).toBe('tool-error');
    expect(out.text).toContain('--allow-local');
  });

  it('rejects a misspelled argument with an error the agent can act on (eats its own dog food)', async () => {
    const out = await safe.call('scan_mcp_server', { urls: 'https://example.com/mcp' });
    expect(out.kind).not.toBe('ok');
    expect(out.text).toMatch(/urls/);
  });

  it('scans a local server when allowed, returning findings with fixes', async () => {
    const out = await local.call('scan_mcp_server', { command: process.execPath, args: ['--import', 'tsx', demo] });
    expect(out.kind).toBe('ok');
    expect(out.text).toContain('list_tickets');
    expect(out.text).toContain('Suggested fix');
    expect(out.text).toContain('Next: fix the findings');
  });

  it('passes its own scan', async () => {
    const report = await runChecks('mcp-nearmiss serve', safe.tools, safe.call);
    expect(report.findings).toEqual([]);
  });
});

describe('version', () => {
  it('matches package.json and both plugin manifests', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const plugin = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8'));
    const agentPlugin = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
    expect(plugin.version).toBe(pkg.version);
    expect(agentPlugin.version).toBe(pkg.version);
  });
  it('pins the plugin launcher to this exact version (Anthropic directory rule)', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const plugin = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8'));
    expect(plugin.mcpServers.nearmiss.args).toContain(`mcp-nearmiss@${pkg.version}`);
  });
});
