import { probeTool, serverChecks, staticChecks } from './probes.js';
import { readOnlyStatus } from './schema.js';
import type { CallFn, Finding, RunReport, Severity, ToolInfo, ToolResult } from './types.js';

export interface RunOptions {
  fixtures?: Record<string, Record<string, unknown>>;
  /** Only test these tools. */
  only?: string[];
  /** Also call tools that may write. Only for servers you own. */
  allowWrites?: boolean;
  onProgress?: (tool: string) => void;
}

const WEIGHT: Record<Severity, number> = { high: 15, medium: 8, low: 3 };
const ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

export async function runChecks(server: string, tools: ToolInfo[], call: CallFn, opts: RunOptions = {}): Promise<RunReport> {
  const results: ToolResult[] = [];
  const inScope = tools.filter((t) => !opts.only?.length || opts.only.includes(t.name));
  const findings: Finding[] = serverChecks(inScope);

  for (const tool of inScope) {
    findings.push(...staticChecks(tool));

    const ro = readOnlyStatus(tool);
    if (!ro.readOnly && !opts.allowWrites) {
      results.push({ tool: tool.name, tested: false, skipReason: `${ro.reason}; use --allow-writes on servers you own`, probes: 0 });
      continue;
    }

    opts.onProgress?.(tool.name);
    const r = await probeTool(tool, call, opts.fixtures?.[tool.name]);
    findings.push(...r.findings);
    results.push({
      tool: tool.name,
      tested: r.mode !== undefined,
      mode: r.mode,
      skipReason: r.mode ? undefined : `the server refused before looking at inputs (auth, network or empty error), so near-misses can't be judged. Add credentials or a fixture. Server said: ${r.baselineResponse}`,
      probes: r.probes,
    });
  }

  const grouped = groupServerWide(findings);
  grouped.sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.tool.localeCompare(b.tool));
  const score = Math.max(0, 100 - grouped.reduce((sum, f) => sum + WEIGHT[f.severity], 0));
  return { server, tools: results, findings: grouped, score, grade: grade(score) };
}

/**
 * Unknown-param findings on several tools almost always share one root cause
 * (e.g. the SDK's default schema handling), so report and score them once.
 */
function groupServerWide(findings: Finding[]): Finding[] {
  const unknown = findings.filter((f) => f.check === 'unknown-param');
  if (unknown.length < 2) return findings;
  const example = unknown[0];
  const tools = unknown.map((f) => f.tool);
  const merged: Finding = {
    ...example,
    title: `Misspelled options are silently dropped, changing the answer (${tools.length} tools)`,
    detail: `In each of these tools, a real option changes the answer, but a near-miss spelling of it is dropped without an error: ${tools.join(', ')}. Example: ${example.title}. This usually has one cause, so one fix covers all of them.`,
    affectedTools: tools,
  };
  return [merged, ...findings.filter((f) => f.check !== 'unknown-param')];
}

function grade(score: number): RunReport['grade'] {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 40) return 'D';
  return 'F';
}
