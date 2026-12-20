export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minItems?: number;
  items?: JsonSchema;
  format?: string;
  description?: string;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; [k: string]: unknown };
}

/** How the server answered a single tools/call. */
export type OutcomeKind =
  | 'ok' // looked like success
  | 'tool-error' // result.isError === true
  | 'soft-error' // isError false, but the text plainly says it is an error
  | 'protocol-error' // JSON-RPC error
  | 'timeout';

export interface CallOutcome {
  kind: OutcomeKind;
  text: string;
}

export type CallFn = (name: string, args: Record<string, unknown>) => Promise<CallOutcome>;

export type Severity = 'high' | 'medium' | 'low';

export type CheckId =
  | 'unknown-param'
  | 'invalid-enum'
  | 'case-variant'
  | 'format-variant'
  | 'inconsistent-names'
  | 'error-not-visible'
  | 'error-not-flagged'
  | 'out-of-range'
  | 'wrong-type'
  | 'unreadable-error'
  | 'undocumented-filter';

export interface Finding {
  tool: string;
  check: CheckId;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
  /** Arguments that reproduce the finding. */
  repro?: Record<string, unknown>;
  /** What the server answered (truncated). */
  response?: string;
  /** For server-wide findings: every tool with the same problem (`tool` is the example). */
  affectedTools?: string[];
}

export interface ToolResult {
  tool: string;
  tested: boolean;
  skipReason?: string;
  /** 'success': compared against a working call. 'failure': compared against a call that failed the same way (lower confidence). */
  mode?: 'success' | 'failure';
  probes: number;
}

export interface RunReport {
  server: string;
  tools: ToolResult[];
  findings: Finding[];
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
}
