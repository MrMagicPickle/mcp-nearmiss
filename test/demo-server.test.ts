import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Connection } from '../src/connect.js';
import { runChecks } from '../src/run.js';
import type { RunReport } from '../src/types.js';

const server = fileURLToPath(new URL('../examples/demo-server.ts', import.meta.url));

/** Real filter values, the way a user would supply them with --fixtures. */
const fixtures = { search_issues: { query: '', repo: 'acme/pipelines', state: 'open' } };

async function scan(strict: boolean): Promise<{ conn: Connection; report: RunReport }> {
  const args = ['--import', 'tsx', server, ...(strict ? ['--strict'] : [])];
  const conn = await connect({ command: process.execPath, args });
  const report = await runChecks('demo', conn.tools, conn.call, { fixtures });
  return { conn, report };
}

const has = (r: RunReport, tool: string, check: string) => r.findings.some((f) => f.tool === tool && f.check === check);

describe('buggy demo server', () => {
  let conn: Connection;
  let report: RunReport;
  beforeAll(async () => ({ conn, report } = await scan(false)));
  afterAll(() => conn?.close());

  it('flags the undocumented exact-match filter (kubeflow#379 pattern)', () => {
    expect(has(report, 'search_issues', 'undocumented-filter')).toBe(true);
  });
  it('flags free-text values written slightly differently that silently return nothing (kubeflow#379)', () => {
    const f = report.findings.filter((x) => x.tool === 'search_issues' && x.check === 'format-variant');
    expect(f.map((x) => x.title).join('\n')).toMatch(/repo=/);
    expect(f.map((x) => x.title).join('\n')).toMatch(/state=/);
    expect(f.find((x) => x.title.includes('repo='))?.detail).toContain('"pipelines"');
  });
  it('flags the same parameter spelled differently across tools (github-mcp-server#3605)', () => {
    const f = report.findings.find((x) => x.check === 'inconsistent-names');
    expect(f?.title).toMatch(/perPage|per_page/);
    expect(f?.affectedTools?.sort()).toEqual(['list_commits', 'list_tickets']);
  });
  it('flags a wrong-case enum value that silently returns nothing', () => {
    const f = report.findings.find((x) => x.tool === 'list_tickets' && x.check === 'case-variant');
    expect(f?.response).toBe('No tickets found.');
  });
  it('flags enum values that are not validated', () => {
    expect(has(report, 'list_tickets', 'invalid-enum')).toBe(true);
  });
  it('flags misspelled options only where dropping them changes the answer, grouped server-wide', () => {
    const f = report.findings.filter((x) => x.check === 'unknown-param');
    expect(f).toHaveLength(1);
    // search_issues: the option has no visible effect for the generated query, so no proof of harm.
    // get_ticket: the valid call failed, so harm can't be shown. Neither is reported.
    expect(f[0].affectedTools?.sort()).toEqual(['list_commits', 'list_tickets']);
    expect(f[0].severity).toBe('high');
  });
  it('still probes a tool whose valid call fails ("not found"), at lower confidence', () => {
    expect(report.tools.find((t) => t.tool === 'get_ticket')?.mode).toBe('failure');
    const f = report.findings.filter((x) => x.tool === 'get_ticket');
    // No out-of-range here: an identical error can't tell "never validated" from "clamped", and clamping is fine.
    expect(f.map((x) => x.check).sort()).toEqual(['invalid-enum', 'wrong-type']);
    expect(f.every((x) => x.severity !== 'high' && x.detail.includes('Inferred'))).toBe(true);
  });
  it('does not judge a tool that fails before reading inputs (auth)', () => {
    const t = report.tools.find((x) => x.tool === 'get_account');
    expect(t?.tested).toBe(false);
    expect(report.findings.some((x) => x.tool === 'get_account')).toBe(false);
  });
  it('flags advertised bounds that are not enforced (github-mcp-server#3762 pattern)', () => {
    const f = report.findings.filter((x) => x.tool === 'list_commits' && x.check === 'out-of-range');
    expect(f.map((x) => x.title).join(' ')).toMatch(/page.*perPage|perPage.*page/s);
  });
  it('flags raw decoder errors', () => {
    expect(has(report, 'list_commits', 'unreadable-error')).toBe(true);
  });
  it('flags bad input rejected as a protocol error the model never sees (SEP-1303)', () => {
    const f = report.findings.find((x) => x.check === 'error-not-visible');
    expect(f?.tool).toBe('get_user');
    expect(f?.response).toMatch(/MCP error -32602/);
  });
  it('flags errors returned without isError', () => {
    const f = report.findings.find((x) => x.check === 'error-not-flagged');
    expect(f?.tool).toBe('get_user');
  });
  it('does not call tools that may write', () => {
    const t = report.tools.find((x) => x.tool === 'update_issue');
    expect(t?.tested).toBe(false);
    expect(t?.probes).toBe(0);
  });
  it('grades the server poorly', () => {
    expect(['D', 'F']).toContain(report.grade);
  });
});

describe('strict demo server', () => {
  let conn: Connection;
  let report: RunReport;
  beforeAll(async () => ({ conn, report } = await scan(true)));
  afterAll(() => conn?.close());

  it('reports no findings', () => {
    expect(report.findings).toEqual([]);
    expect(report.grade).toBe('A');
  });
  it('still probed every read-only tool', () => {
    expect(report.tools.filter((t) => t.tested).map((t) => t.tool).sort()).toEqual(['get_ticket', 'get_user', 'list_commits', 'list_tickets', 'search_issues']);
  });
});
