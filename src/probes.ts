import { buildBaseline, caseVariant, effectiveSchema, misspell, primaryType, stringEnum } from './schema.js';
import type { CallFn, CallOutcome, Finding, JsonSchema, Severity, ToolInfo } from './types.js';

const MAX_RESPONSE = 300;

/** Error text that leaks internals instead of telling the agent what to fix. */
const UNREADABLE = [
  /ZodError/,
  /"code":\s*"invalid_type"/,
  /Traceback \(most recent call last\)/,
  /cannot unmarshal/,
  /\bpanic:/,
  /\bat [\w$.<>]+ \(.*:\d+:\d+\)/, // JS stack frame
  /Exception in thread/,
  /\b(TypeError|ReferenceError|NullPointerException|KeyError|AttributeError)\b/,
];

/** Failures that happen before any input is looked at; comparing against them proves nothing. */
const GATE_FAILURE = /unauthori[sz]ed|forbidden|\b40[13]\b|rate.?limit|too many requests|api[ _-]?key|access token|authenticat|permission denied|credentials|not logged in|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i;

/**
 * A JSON-RPC error *response* from the server for a tools/call (invalid params or internal error),
 * as opposed to a transport failure. Per SEP-1303, clients don't forward these to the model.
 */
const PROTOCOL_ERROR_RESPONSE = /MCP error -3260[23]\b/;

/** Parameter names that usually act as filters with a fixed set of valid values. */
const FILTER_NAME = /^(state|status|type|kind|sort|order|direction|category|level|severity|priority|visibility|role|scope|mode|stage|phase|environment|env)$|(_state|_status|_type|State|Status|Type)$/;
/** Parameters that carry free text or opaque tokens, where case/short-form variants mean nothing. */
const FREE_TEXT_NAME = /^(q|query|search|text|body|title|message|content|prompt|description|comment|path|sha|ref|after|before|cursor|since|until|url|uri|code|files?)$|(query|text|body|content|token|cursor|id|path|dir|file|url|uri)$/i;
const DOCUMENTED_VALUES = /one of|e\.g\.|for example|allowed|possible values|valid values|either|must be|["'`]|\||\bor\b/i;

export const UNKNOWN_PARAM_FIX =
  'Reject unknown keys with an error that names them, and set `additionalProperties: false` in the input schema. ' +
  'TypeScript SDK: `registerTool()` wraps a raw Zod shape in `z.object()`, which silently strips unknown keys. Pass `z.strictObject({...})` as `inputSchema` instead.';

const INFERRED_NOTE =
  ' (Inferred: a valid-looking call failed with exactly the same error, so the server never looked at this input. A strict server would have complained about it first.)';

const EMPTY_PHRASE = /\bno (results?|matches|items|records|data|entries)\b|\bno \w+( \w+)? (were )?found\b|\bnothing (was )?found\b|\b0 (results|items|matches)\b/i;
const LIST_KEYS = ['items', 'results', 'data', 'nodes', 'edges', 'records', 'entries'];
const COUNT_KEYS = ['total_count', 'totalCount', 'total', 'count'];

/**
 * Does this answer say "there is nothing"? Judged by structure (an empty list, a zero count),
 * never by phrases buried inside long content: an issue body that *mentions* "no results found"
 * is not an empty answer. Phrases only count in short plain-text replies.
 */
export function looksEmpty(text: string): boolean {
  const t = text.trim();
  if (!t || t === 'null' || t === '[]' || t === '{}') return true;
  if (t.startsWith('[') || t.startsWith('{')) {
    try {
      const v: unknown = JSON.parse(t);
      if (Array.isArray(v)) return v.length === 0;
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        for (const k of LIST_KEYS) if (Array.isArray(o[k])) return (o[k] as unknown[]).length === 0;
        for (const k of COUNT_KEYS) if (o[k] === 0) return true;
      }
      return false;
    } catch {
      // not JSON: fall through to the short-text rule
    }
  }
  return t.length <= 200 && EMPTY_PHRASE.test(t);
}

const accepted = (o: CallOutcome) => o.kind === 'ok';
const rejected = (o: CallOutcome) => o.kind === 'tool-error' || o.kind === 'soft-error' || o.kind === 'protocol-error';
const clip = (t: string) => (t.length > MAX_RESPONSE ? `${t.slice(0, MAX_RESPONSE)}…` : t);
const downgrade = (s: Severity): Severity => (s === 'high' ? 'medium' : 'low');

/** Checks that need no calls: run on every tool, including ones we don't call. */
export function staticChecks(tool: ToolInfo): Finding[] {
  const findings: Finding[] = [];
  for (const [name, raw] of Object.entries(tool.inputSchema?.properties ?? {})) {
    const s = effectiveSchema(raw);
    if (primaryType(s) !== 'string' || s.enum || s.const !== undefined || s.format) continue;
    if (!FILTER_NAME.test(name)) continue;
    if (s.description && DOCUMENTED_VALUES.test(s.description)) continue;
    findings.push({
      tool: tool.name,
      check: 'undocumented-filter',
      severity: 'medium',
      title: `\`${name}\` looks like a filter but its valid values aren't specified`,
      detail: `The schema only says \`${name}\` is a string${s.description ? ` ("${clip(s.description)}")` : ''}. An agent has to guess the exact value and casing. If the server matches exactly, a wrong guess silently returns nothing.`,
      fix: `Declare an \`enum\` of accepted values (or document the exact format), and normalize case on the server.`,
    });
  }
  return findings;
}

/** Cross-tool checks: the same parameter spelled differently in different tools of one server. */
export function serverChecks(tools: ToolInfo[]): Finding[] {
  const byConcept = new Map<string, Map<string, string[]>>();
  for (const tool of tools) {
    for (const name of Object.keys(tool.inputSchema?.properties ?? {})) {
      const concept = name.toLowerCase().replace(/[_\-]/g, '');
      const spellings = byConcept.get(concept) ?? new Map<string, string[]>();
      spellings.set(name, [...(spellings.get(name) ?? []), tool.name]);
      byConcept.set(concept, spellings);
    }
  }
  const groups = [...byConcept.values()].filter((s) => s.size > 1);
  if (!groups.length) return [];
  const describe = (s: Map<string, string[]>) => [...s.entries()].map(([n, t]) => `\`${n}\` (${t.join(', ')})`).join(' vs ');
  const involved = [...new Set(groups.flatMap((s) => [...s.values()].flat()))];
  const first = [...groups[0].keys()];
  return [
    {
      tool: involved[0],
      check: 'inconsistent-names',
      severity: 'medium',
      title: `Same parameter, different spellings across tools: ${first.map((n) => `\`${n}\``).join(' vs ')}${groups.length > 1 ? ` (+${groups.length - 1} more)` : ''}`,
      detail: `Agents learn a server's conventions from one tool and reuse them in the next. Here the same concept is spelled differently: ${groups.map(describe).join('; ')}. A schema-valid call to one tool, written in the other tool's style, can be silently ignored.`,
      fix: 'Use one naming convention across all tools. During a transition, accept the old spelling as an alias.',
      affectedTools: involved,
    },
  ];
}

/** Plausible near-miss forms of a working value: other casing, and the short form of "owner/name". */
function formatVariants(value: string): string[] {
  const out = new Set<string>([
    value.charAt(0).toUpperCase() + value.slice(1),
    value.toUpperCase(),
    value.toLowerCase(),
  ]);
  if (value.includes('/')) out.add(value.split('/').pop() ?? '');
  out.delete(value);
  out.delete('');
  return [...out].slice(0, 4);
}

/** A known-good value for a free-text parameter: from the fixture, the schema, or an example in its description. */
function referenceValue(name: string, raw: JsonSchema, fixture?: Record<string, unknown>): string | undefined {
  const fromFixture = fixture?.[name];
  if (typeof fromFixture === 'string' && fromFixture.trim()) return fromFixture;
  const s = effectiveSchema(raw);
  if (typeof s.default === 'string' && s.default) return s.default;
  if (typeof s.examples?.[0] === 'string') return s.examples[0];
  return descriptionExample(s.description);
}

/**
 * How probes are judged:
 *  - 'success': the valid call worked, so a near-miss that also "works" was silently accepted.
 *  - 'failure': the valid call failed (e.g. "file not found"). A near-miss that fails with the
 *    *identical* error was never validated. Lower confidence, so findings are downgraded.
 */
export type ProbeMode = 'success' | 'failure';

export interface ProbeResult {
  findings: Finding[];
  probes: number;
  /** Undefined when nothing could be probed. */
  mode?: ProbeMode;
  baselineResponse: string;
}

export async function probeTool(tool: ToolInfo, call: CallFn, fixture?: Record<string, unknown>): Promise<ProbeResult> {
  const findings: Finding[] = [];
  let probes = 0;
  let unreadableReported = false;

  let hiddenError: { args: Record<string, unknown>; text: string } | undefined;
  let unflaggedError: { args: Record<string, unknown>; text: string } | undefined;

  const run = async (args: Record<string, unknown>): Promise<CallOutcome> => {
    probes++;
    const out = await call(tool.name, args);
    // Error delivery: is the failure something the model can actually read and act on?
    if (!GATE_FAILURE.test(out.text)) {
      if (!hiddenError && out.kind === 'protocol-error' && PROTOCOL_ERROR_RESPONSE.test(out.text)) hiddenError = { args, text: out.text };
      if (!unflaggedError && out.kind === 'soft-error') unflaggedError = { args, text: out.text };
    }
    if (!unreadableReported && rejected(out) && UNREADABLE.some((r) => r.test(out.text))) {
      unreadableReported = true;
      findings.push({
        tool: tool.name,
        check: 'unreadable-error',
        severity: 'low',
        title: 'Error message exposes internals instead of saying what to fix',
        detail: 'When given a bad input, the server returned a raw internal error (stack trace, decoder or validation-library dump). An agent cannot tell which argument was wrong, so it is less likely to retry correctly.',
        fix: 'Catch validation errors and return a short message naming the parameter and the accepted values.',
        repro: args,
        response: clip(out.text),
      });
    }
    return out;
  };

  const schema = tool.inputSchema ?? {};
  const props = schema.properties ?? {};
  const names = Object.keys(props);
  const required = new Set(schema.required ?? []);
  const baseline = buildBaseline(tool, fixture);

  const base = await run(baseline);
  let mode: ProbeMode;
  if (accepted(base)) mode = 'success';
  else if (rejected(base) && !GATE_FAILURE.test(base.text) && base.text.trim()) mode = 'failure';
  else return { findings, probes, baselineResponse: clip(base.text) };

  /** Was this near-miss input silently let through? */
  const ignored = (o: CallOutcome) => (mode === 'success' ? accepted(o) : o.kind === base.kind && o.text === base.text);
  const sev = (s: Severity) => (mode === 'success' ? s : downgrade(s));
  const note = mode === 'failure' ? INFERRED_NOTE : '';

  // 1. Misspelled real option. Ignoring extra keys is a legitimate design choice ("tolerant reader"),
  //    so this is only a finding when we can show harm: the real option changes the answer, and the
  //    near-miss spelling silently doesn't. Needs real results, so it only runs when the valid call worked.
  const optional = names.filter((n) => !required.has(n) && !(n in baseline)).slice(0, 4);
  // "Same as the default answer" only means something if the default answer is stable.
  const baseStable = mode === 'success' && optional.length > 0 && (await run(baseline)).text === base.text;
  if (baseStable && schema.additionalProperties !== true) {
    search: for (const target of optional) {
      for (const value of effectValues(props[target])) {
        const realArgs = { ...baseline, [target]: value };
        const real = await run(realArgs);
        if (!accepted(real) || real.text === base.text) continue; // this value has no visible effect
        const bogus = misspell(target, names);
        const missArgs = { ...baseline, [bogus]: value };
        const miss = await run(missArgs);
        if (accepted(miss) && miss.text === base.text) {
          findings.push({
            tool: tool.name,
            check: 'unknown-param',
            severity: 'high',
            title: `Misspelled \`${bogus}\` is silently dropped, so the \`${target}\` option never applies`,
            detail: `With \`${target}: ${JSON.stringify(value)}\` the answer changes. With the near-miss \`${bogus}: ${JSON.stringify(value)}\` the server returns the default answer as if nothing was sent, and no error. An agent that misspells it gets an answer that looks valid but ignores what it asked for.`,
            fix: UNKNOWN_PARAM_FIX,
            repro: missArgs,
            response: clip(miss.text),
          });
        }
        break search; // one decisive comparison per tool is enough
      }
    }
  }

  /**
   * Number probes, judged by harm: silently clamping `perPage: 101` to 100 is fine (tolerant).
   * Silently answering "nothing" is not. In error-comparison mode, an identical error is the signal.
   */
  const silentlyWrong = (o: CallOutcome) =>
    mode === 'success' ? accepted(o) && looksEmpty(o.text) && !looksEmpty(base.text) : ignored(o);

  // 2. Per-parameter probes.
  let formatProbes = 0;
  for (const name of names) {
    const s = effectiveSchema(props[name]);
    const type = primaryType(s);
    const values = stringEnum(s);

    // 2-. Free-text value written slightly differently (the Kubeflow #379 pattern). Needs a value that
    //     really works, and only flags variants that "succeed" with an empty answer.
    if (mode === 'success' && type === 'string' && !values && s.const === undefined && !s.format && formatProbes < 4 && !FREE_TEXT_NAME.test(name)) {
      const refValue = referenceValue(name, props[name], fixture);
      // Identifiers and filter values only: free text ("repo:x is:open") has no meaningful near-miss form.
      if (refValue && !/\s/.test(refValue) && refValue.length <= 100) {
        formatProbes++;
        const refArgs = { ...baseline, [name]: refValue };
        const r1 = await run(refArgs);
        const r2 = await run(refArgs);
        if (accepted(r1) && r1.text === r2.text && !looksEmpty(r1.text)) {
          const failing: string[] = [];
          let lastArgs: Record<string, unknown> | undefined;
          let lastText = '';
          for (const variant of formatVariants(refValue)) {
            const args = { ...baseline, [name]: variant };
            const out = await run(args);
            if (accepted(out) && out.text !== r1.text && looksEmpty(out.text)) {
              failing.push(variant);
              lastArgs ??= args;
              lastText ||= out.text;
            }
          }
          if (failing.length) {
            findings.push({
              tool: tool.name,
              check: 'format-variant',
              severity: 'high',
              title: `\`${name}="${failing[0]}"\` silently returns nothing, while \`"${refValue}"\` returns results`,
              detail: `Near-miss forms of a working value (${failing.map((v) => `"${v}"`).join(', ')}) all "succeeded" with an empty answer. These values fit the schema, so even a strict-mode agent can send them. It is then told there is nothing, with no error to correct itself.`,
              fix: `Normalize the value (case, short vs full form) before matching, or reject unrecognized values with an error that shows the expected format. Declaring an \`enum\` or \`pattern\` lets agents get it right in the first place.`,
              repro: lastArgs,
              response: clip(lastText),
            });
          }
        }
      }
    }

    if (values) {
      // 2a. A value outside the enum.
      const invalidArgs = { ...baseline, [name]: 'nearmiss_not_a_valid_value' };
      const invalid = await run(invalidArgs);
      if (ignored(invalid)) {
        findings.push({
          tool: tool.name,
          check: 'invalid-enum',
          severity: sev('high'),
          title: `\`${name}\` accepts values outside its declared options`,
          detail: `\`${name}\` must be one of ${values.map((v) => `"${v}"`).join(', ')}, but "nearmiss_not_a_valid_value" was not rejected.${note}`,
          fix: `Validate \`${name}\` against its enum and return an error listing the accepted values.`,
          repro: invalidArgs,
          response: clip(invalid.text),
        });
      }

      // 2b. Same value, different case: does it silently change the answer? Needs real results.
      const reference = typeof baseline[name] === 'string' ? (baseline[name] as string) : values[0];
      const variant = caseVariant(reference, values);
      if (variant && mode === 'success') {
        const refArgs = { ...baseline, [name]: reference };
        const ref1 = await run(refArgs);
        const ref2 = await run(refArgs);
        const stable = accepted(ref1) && accepted(ref2) && ref1.text === ref2.text;
        if (stable) {
          const varArgs = { ...baseline, [name]: variant };
          const out = await run(varArgs);
          if (accepted(out) && out.text !== ref1.text) {
            findings.push({
              tool: tool.name,
              check: 'case-variant',
              severity: 'high',
              title: `\`${name}="${variant}"\` silently returns a different answer than \`"${reference}"\``,
              detail: `Both calls "succeeded", but the results differ. An agent that capitalizes differently gets a wrong answer (often "nothing found") with no error to warn it.`,
              fix: `Either normalize case before matching, or reject values that are not exactly in the enum.`,
              repro: varArgs,
              response: clip(out.text),
            });
          }
        }
      }
    }

    // 2c. Out-of-range numbers. Only with real results: in error-comparison mode, an identical error
    //     can't tell "never validated" from "silently clamped to a valid value", and clamping is fine.
    if ((type === 'integer' || type === 'number') && mode === 'success') {
      const outOfRange: number[] = [];
      const lo = s.minimum ?? s.exclusiveMinimum;
      const hi = s.maximum ?? s.exclusiveMaximum;
      const candidates = [
        lo !== undefined ? (s.minimum !== undefined ? lo - 1 : lo) : undefined,
        hi !== undefined ? (s.maximum !== undefined ? hi + 1 : hi) : undefined,
      ].filter((v): v is number => v !== undefined);
      let lastArgs: Record<string, unknown> | undefined;
      let lastText = '';
      for (const v of candidates) {
        const args = { ...baseline, [name]: v };
        const out = await run(args);
        if (silentlyWrong(out)) {
          outOfRange.push(v);
          lastArgs = args;
          lastText = out.text;
        }
      }
      if (outOfRange.length) {
        findings.push({
          tool: tool.name,
          check: 'out-of-range',
          severity: sev('medium'),
          title: `\`${name}\` bounds are advertised but not enforced`,
          detail: `The schema limits \`${name}\` to ${describeRange(s)}, but ${outOfRange.join(' and ')} ${outOfRange.length > 1 ? 'were' : 'was'} not rejected${mode === 'success' ? ' and came back as an empty answer instead of an error' : ''}. The advertised contract and the real behavior disagree.${note}`,
          fix: `Enforce the declared minimum/maximum and return an error naming the allowed range.`,
          repro: lastArgs,
          response: clip(lastText),
        });
      }
    }

    if (type === 'integer' || type === 'number') {
      // 2d. Wrong type.
      const typeArgs = { ...baseline, [name]: 'not-a-number' };
      const out = await run(typeArgs);
      if (silentlyWrong(out)) {
        findings.push({
          tool: tool.name,
          check: 'wrong-type',
          severity: sev('medium'),
          title: `\`${name}\` accepts a non-numeric value`,
          detail: `\`${name}\` is declared as ${type}, but the string "not-a-number" was not rejected${mode === 'success' ? ' and came back as an empty answer instead of an error' : ''}.${note}`,
          fix: `Validate argument types against the input schema before using them.`,
          repro: typeArgs,
          response: clip(out.text),
        });
      }
    }
  }

  if (hiddenError) {
    findings.push({
      tool: tool.name,
      check: 'error-not-visible',
      severity: 'medium',
      title: 'Invalid input is rejected with a protocol error the AI never sees',
      detail:
        'The server answered bad input with a JSON-RPC protocol error instead of a tool result with `isError: true`. ' +
        'Under the MCP spec (SEP-1303), clients catch protocol errors and don\'t forward them to the model, so the agent can\'t read why its call failed or correct it.',
      fix: 'Return validation failures as a tool result with `isError: true` and a message naming the parameter and the accepted values. Current MCP SDKs do this for schema validation; check custom validation and thrown errors.',
      repro: hiddenError.args,
      response: clip(hiddenError.text),
    });
  }
  if (unflaggedError) {
    findings.push({
      tool: tool.name,
      check: 'error-not-flagged',
      severity: 'low',
      title: 'Errors come back as normal results (`isError` not set)',
      detail:
        'The reply plainly reports an error, but `isError` is not set, so MCP clients and agent frameworks treat it as a successful answer. ' +
        'A model may still read the text, but anything that relies on `isError` (retries, error handling, logging) will not.',
      fix: 'Set `isError: true` on results that report a failure.',
      repro: unflaggedError.args,
      response: clip(unflaggedError.text),
    });
  }

  return { findings, probes, mode, baselineResponse: clip(base.text) };
}

/** Valid values for an optional parameter that are likely to change the answer (i.e. not the default). */
function effectValues(raw: JsonSchema | undefined): unknown[] {
  if (!raw) return [];
  const s = effectiveSchema(raw);
  const values = stringEnum(s);
  if (values) return values.filter((v) => v !== s.default).slice(0, 3);
  const t = primaryType(s);
  if (t === 'integer' || t === 'number') {
    const lo = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 0);
    return [lo + 1, lo + 2].filter((v) => v !== s.default && (s.maximum === undefined || v <= s.maximum));
  }
  if (t === 'boolean') return [!(s.default ?? false)];
  if (t === 'string' && !s.format) {
    if (s.examples?.length) return [s.examples[0]];
    const fromDescription = descriptionExample(s.description);
    return fromDescription ? [fromDescription] : ['test'];
  }
  return [];
}

/** The first example value named in a description: `such as 'Python'`, `e.g. "acme/api"`. */
function descriptionExample(description?: string): string | undefined {
  return description?.match(/(?:e\.g\.|for example|such as|like)[,:]?\s*["'`]([^"'`]+)["'`]/i)?.[1];
}

function describeRange(s: { minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number }): string {
  const parts: string[] = [];
  if (s.minimum !== undefined) parts.push(`>= ${s.minimum}`);
  if (s.exclusiveMinimum !== undefined) parts.push(`> ${s.exclusiveMinimum}`);
  if (s.maximum !== undefined) parts.push(`<= ${s.maximum}`);
  if (s.exclusiveMaximum !== undefined) parts.push(`< ${s.exclusiveMaximum}`);
  return parts.join(' and ');
}
