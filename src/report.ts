import type { Finding, RunReport } from './types.js';

const LABEL = { high: 'HIGH', medium: 'MED ', low: 'LOW ' } as const;

export function formatText(r: RunReport): string {
  const tested = r.tools.filter((t) => t.tested).length;
  const skipped = r.tools.filter((t) => !t.tested);
  const lines: string[] = [];
  lines.push(`mcp-nearmiss  ${r.server}`);
  const inferred = r.tools.filter((t) => t.mode === 'failure').length;
  lines.push(
    `${r.tools.length} tools checked, ${tested} probed${inferred ? ` (${inferred} by comparing errors; add --fixtures for full checks)` : ''}, ${skipped.length} not probed`,
  );
  lines.push('');

  if (!r.findings.length) {
    lines.push('No silent near-miss acceptance found.');
  }
  for (const f of r.findings) {
    const where = f.affectedTools ? `${f.tool} (+${f.affectedTools.length - 1} more)` : f.tool;
    lines.push(`[${LABEL[f.severity]}] ${where}: ${f.title}`);
    lines.push(`       ${f.detail}`);
    if (f.repro) lines.push(`       Repro: ${JSON.stringify(f.repro)}`);
    if (f.response !== undefined) lines.push(`       Server said: ${oneLine(f.response) || '(empty)'}`);
    lines.push(`       Fix: ${f.fix}`);
    lines.push('');
  }

  if (skipped.length) {
    lines.push('Not probed:');
    for (const t of skipped) lines.push(`  - ${t.tool}: ${t.skipReason}`);
    lines.push('');
  }

  const counts = countBySeverity(r.findings);
  lines.push(`Grade ${r.grade} (${r.score}/100)  high ${counts.high}  medium ${counts.medium}  low ${counts.low}`);
  return lines.join('\n');
}

/** Issue-ready Markdown, one section per finding. */
export function formatMarkdown(r: RunReport): string {
  const counts = countBySeverity(r.findings);
  const out: string[] = [];
  out.push(`## mcp-nearmiss report`);
  out.push('');
  out.push(`Server: \`${r.server}\`  `);
  out.push(`Grade **${r.grade}** (${r.score}/100). High: ${counts.high}, medium: ${counts.medium}, low: ${counts.low}.`);
  out.push('');
  for (const f of r.findings) {
    out.push(`### \`${f.tool}\`: ${f.title} (${f.severity})`);
    out.push('');
    out.push(f.detail);
    out.push('');
    if (f.repro) {
      out.push('Reproduce:');
      out.push('```json');
      out.push(JSON.stringify({ name: f.tool, arguments: f.repro }, null, 2));
      out.push('```');
    }
    if (f.response !== undefined) {
      out.push('Server response:');
      out.push('```');
      out.push(f.response || '(empty)');
      out.push('```');
    }
    out.push(`**Suggested fix:** ${f.fix}`);
    out.push('');
  }
  return out.join('\n');
}

function countBySeverity(findings: Finding[]) {
  return {
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
  };
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
