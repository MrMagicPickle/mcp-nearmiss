import type { JsonSchema, ToolInfo } from './types.js';

/** The primary (non-null) type of a schema, resolving type arrays and anyOf/oneOf. */
export function primaryType(s: JsonSchema | undefined): string | undefined {
  if (!s) return undefined;
  if (typeof s.type === 'string') return s.type;
  if (Array.isArray(s.type)) return s.type.find((t) => t !== 'null');
  const alt = (s.anyOf ?? s.oneOf)?.find((a) => primaryType(a) !== 'null');
  if (alt) return primaryType(alt);
  if (s.enum?.length) return typeof s.enum[0];
  return undefined;
}

/** The schema that carries constraints (unwraps a nullable anyOf). */
export function effectiveSchema(s: JsonSchema): JsonSchema {
  if (s.type || s.enum) return s;
  const alt = (s.anyOf ?? s.oneOf)?.find((a) => primaryType(a) !== 'null');
  return alt ? { ...alt, description: s.description ?? alt.description } : s;
}

export function stringEnum(s: JsonSchema): string[] | undefined {
  const e = effectiveSchema(s).enum;
  if (!e?.length || !e.every((v) => typeof v === 'string')) return undefined;
  return e as string[];
}

/** A plausible valid value for a schema, used to build the baseline call. */
export function sampleValue(raw: JsonSchema, depth = 0): unknown {
  const s = effectiveSchema(raw);
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return s.default;
  if (s.examples?.length) return s.examples[0];
  if (s.enum?.length) return s.enum[0];
  switch (primaryType(s)) {
    case 'string':
      if (s.format === 'date-time') return '2026-01-01T00:00:00Z';
      if (s.format === 'date') return '2026-01-01';
      if (s.format === 'uri' || s.format === 'url') return 'https://example.com';
      if (s.format === 'email') return 'test@example.com';
      return 'test';
    case 'integer':
    case 'number': {
      const lo = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 1);
      return s.maximum !== undefined ? Math.min(lo, s.maximum) : lo;
    }
    case 'boolean':
      return false;
    case 'array':
      return s.minItems && s.items ? Array.from({ length: s.minItems }, () => sampleValue(s.items!, depth + 1)) : [];
    case 'object':
      return depth > 3 ? {} : buildRequired(s, depth + 1);
    default:
      return 'test';
  }
}

function buildRequired(s: JsonSchema, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of s.required ?? []) {
    const prop = s.properties?.[key];
    out[key] = prop ? sampleValue(prop, depth) : 'test';
  }
  return out;
}

/** Valid arguments for a tool: the user's fixture if given, else generated from required fields. */
export function buildBaseline(tool: ToolInfo, fixture?: Record<string, unknown>): Record<string, unknown> {
  if (fixture) return { ...fixture };
  return buildRequired(tool.inputSchema ?? {}, 0);
}

const READ_NAME = /^(get|list|search|read|fetch|find|describe|query|lookup|show|count|view|check|inspect)([_\-.A-Z]|$)/;

export function readOnlyStatus(tool: ToolInfo): { readOnly: boolean; reason: string } {
  const a = tool.annotations ?? {};
  if (a.readOnlyHint === true) return { readOnly: true, reason: 'annotated readOnlyHint' };
  if (a.destructiveHint === true) return { readOnly: false, reason: 'annotated destructiveHint' };
  if (a.readOnlyHint === false) return { readOnly: false, reason: 'annotated readOnlyHint: false' };
  const base = tool.name.split(/[./]/).pop() ?? tool.name;
  if (READ_NAME.test(base)) return { readOnly: true, reason: 'name looks read-only' };
  return { readOnly: false, reason: 'may write (not annotated read-only)' };
}

/** A different casing of an enum value that an agent might plausibly send. */
export function caseVariant(value: string, avoid: string[] = []): string | undefined {
  const candidates = [
    value.charAt(0).toUpperCase() + value.slice(1),
    value.charAt(0).toUpperCase() + value.slice(1).toLowerCase(),
    value.toUpperCase(),
    value.toLowerCase(),
  ];
  return candidates.find((c) => c !== value && !avoid.includes(c));
}

/** A near-miss spelling of a parameter name: camelCase <-> snake_case, else singular/plural. */
export function misspell(name: string, existing: string[]): string {
  const candidates: string[] = [];
  if (/[a-z][A-Z]/.test(name)) candidates.push(name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase());
  if (name.includes('_')) candidates.push(name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()));
  candidates.push(name.endsWith('s') ? name.slice(0, -1) : `${name}s`);
  return candidates.find((c) => c && !existing.includes(c)) ?? `${name}_x`;
}
