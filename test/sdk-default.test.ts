/**
 * Root cause behind most "unknown parameter silently ignored" findings:
 * the TypeScript SDK's registerTool() wraps a raw Zod shape in z.object(),
 * which strips unknown keys. Passing z.strictObject() fixes it.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { connectTransport } from '../src/connect.js';
import { runChecks } from '../src/run.js';

async function scanServer(strict: boolean) {
  const server = new McpServer({ name: 'sdk-default', version: '0.0.0' });
  const shape = { query: z.string(), limit: z.number().int().min(1).max(50).optional() };
  server.registerTool(
    'search_docs',
    { description: 'Search docs', inputSchema: strict ? z.strictObject(shape) : shape, annotations: { readOnlyHint: true } },
    async ({ query, limit }) => ({ content: [{ type: 'text', text: `results for ${query} (limit ${limit ?? 10})` }] }),
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const conn = await connectTransport(clientSide);
  try {
    return await runChecks('sdk-default', conn.tools, conn.call);
  } finally {
    await conn.close();
  }
}

describe('TypeScript SDK default', () => {
  it('raw Zod shape: misspelled params are silently dropped', async () => {
    const report = await scanServer(false);
    expect(report.findings.map((f) => f.check)).toContain('unknown-param');
  });

  it('z.strictObject: misspelled params are rejected, nothing else regresses', async () => {
    const report = await scanServer(true);
    expect(report.findings).toEqual([]);
  });
});
