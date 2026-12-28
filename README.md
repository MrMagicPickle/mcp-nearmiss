# mcp-nearmiss

[![npm](https://img.shields.io/npm/v/mcp-nearmiss)](https://www.npmjs.com/package/mcp-nearmiss) [![CI](https://github.com/MrMagicPickle/mcp-nearmiss/actions/workflows/ci.yml/badge.svg)](https://github.com/MrMagicPickle/mcp-nearmiss/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![M8ven Score](https://m8ven.ai/badge/mcp/mrmagicpickle-mcp-nearmiss-26a67m?v=63e90d271e9369b21210a4a0e88b3ebf)](https://m8ven.ai/mcp/mrmagicpickle-mcp-nearmiss-26a67m?s=readme)

**Test your MCP server for silent wrong answers.** One command, nothing to install, no AI calls, read-only by default:

```bash
npx mcp-nearmiss --url https://your-server.example.com/mcp
```

AI agents often call tools with *almost* right arguments: `"Open"` instead of `"open"`, `"pipelines"` instead of `"acme/pipelines"`, `per_page` instead of `perPage`. A good server answers with a clear error, and the agent retries. A server that silently accepts the input answers "OK" or "no results", and the agent tells your user something false.

**This is common.** In December 2026 we scanned 16 official MCP servers from well-known companies and the MCP project itself. **5 of them silently changed their answer for at least one near-miss input**, including searches that returned zero results instead of an error. Every finding was re-checked by hand. Publicly reported examples:

| Server | What happens | Report |
| --- | --- | --- |
| Kubeflow docs agent | `state="Open"` or `repo="pipelines"` returns "No issues found", when there are issues | [kubeflow/docs-agent#379](https://github.com/kubeflow/docs-agent/issues/379) |
| GitHub MCP server | Misspelled fields (e.g., `labelz`) return success and change nothing | [github/github-mcp-server#3759](https://github.com/github/github-mcp-server/issues/3759) |
| GitHub MCP server | Advertised `page`/`perPage` bounds aren't enforced; raw Go decoder errors leak out | [github/github-mcp-server#3762](https://github.com/github/github-mcp-server/issues/3762) |

`mcp-nearmiss` sends those near-misses on purpose and tells you which ones your server swallows.

**Better models don't make this go away.** Strict tool use guarantees an agent's input matches your *schema*. If your schema says `state: string` but your server only understands `"open"`, then `"Open"` and `"all"` are schema-valid, and they still get wrong answers. mcp-nearmiss finds the gaps between what your schema allows and what your server actually understands. It only reports cases where the agent's answer becomes silently wrong, not style preferences.

## Quick start

```bash
# A local server (stdio): put the server command after --
npx mcp-nearmiss -- npx -y @modelcontextprotocol/server-everything

# A remote server (Streamable HTTP)
npx mcp-nearmiss --url https://example.com/mcp --header "Authorization: Bearer YOUR_TOKEN"

# Full-confidence check: give one real, valid input per tool
npx mcp-nearmiss --url https://mcp.context7.com/mcp --fixtures examples/fixtures/context7.json
```

Example output (from the bundled demo server, which reproduces the Kubeflow bug above):

```
[HIGH] search_issues: `repo="Acme/pipelines"` silently returns nothing, while `"acme/pipelines"` returns results
       Near-miss forms of a working value ("Acme/pipelines", "ACME/PIPELINES", "pipelines") all "succeeded"
       with an empty answer. These values fit the schema, so even a strict-mode agent can send them.
       Repro: {"query":"","repo":"Acme/pipelines","state":"open"}
       Server said: No issues found for your query.
       Fix: Normalize the value (case, short vs full form) before matching, or reject unrecognized values
            with an error that shows the expected format.

[HIGH] list_commits: Misspelled `pages` is silently dropped, so the `page` option never applies
       With `page: 2` the answer changes. With the near-miss `pages: 2` the server returns the default
       answer as if nothing was sent, and no error.
       Fix: Reject unknown keys ... TypeScript SDK: pass `z.strictObject({...})` as `inputSchema`.
```

### Run it in CI

Add one step after your build. It exits with code 1 when it finds medium or high issues:

```yaml
- name: Check for silent wrong answers
  run: npx -y mcp-nearmiss -- node dist/server.js
```

## Let your AI assistant run it

Two ways, and both run on your own computer with nothing to host.

### Claude Code plugin (skill + tool)

```
/plugin marketplace add MrMagicPickle/mcp-nearmiss
/plugin install mcp-nearmiss@mcp-nearmiss
```

This installs:

- **A skill** ([`skills/mcp-nearmiss/SKILL.md`](skills/mcp-nearmiss/SKILL.md)): instructions that tell your AI to check an MCP server after building or changing it, and how to fix each kind of finding.
- **A `scan_mcp_server` tool** your AI can call to run the scan itself.

The skill follows the open [Agent Skills](https://agentskills.io/specification) format, so other assistants that support skills can use the same folder.

### AI tool mode (any MCP-capable AI app)

`mcp-nearmiss serve` offers a `scan_mcp_server` tool to your AI app. Add it once, for example in Claude Code:

```bash
claude mcp add nearmiss -- npx -y mcp-nearmiss serve
```

Then ask: *"scan https://my-server.example.com/mcp for silent wrong answers."*

Remote URLs can always be scanned. Scanning a **local** server means starting a program, so it is off unless you add `--allow-local` (`... mcp-nearmiss serve --allow-local`). Enable it only if you're comfortable with your AI starting the server command it names. Write tools are never called in AI tool mode.

### What the plugin runs, sends and fetches

- **Runs:** `npx -y mcp-nearmiss@<exact version> serve` on your computer, started by your AI app. npm downloads that exact published version of this package the first time. The skill may also suggest running `npx -y mcp-nearmiss ...` in your terminal.
- **Sends:** MCP requests only to the server you or your AI ask it to scan (a URL you give, or a local server command if you enabled `--allow-local`). It calls only that server's read-only tools, with deliberately near-miss arguments. Any headers you pass (e.g. an auth token) go only to that server.
- **Does not:** call any AI model, send telemetry or analytics, contact any other service, store data, or write files. Results are returned to your AI app and nowhere else.

## What it checks

| Check | Sends | Flags when | Severity |
| --- | --- | --- | --- |
| `format-variant` | Near-miss forms of a working free-text value: `"Acme/pipelines"`, `"pipelines"` for `"acme/pipelines"` | They "succeed" with an empty answer. These values fit the schema, so even strict-mode agents can send them. | high |
| `case-variant` | `"Open"` for an enum value `"open"` | The call "succeeds" but returns a different answer | high |
| `inconsistent-names` | Nothing (reads all schemas) | The same parameter is spelled differently across tools (`perPage` vs `per_page`) | medium |
| `invalid-enum` | A value outside the declared `enum` | It is accepted | high |
| `unknown-param` | A misspelled real option (`pages` for `page`) | The real option changes the answer but the misspelling is silently dropped. Extra keys alone are *not* reported, since ignoring them is a legitimate design. | high |
| `out-of-range` | `minimum - 1`, `maximum + 1` | It comes back as an empty answer instead of an error (silent clamping is fine) | medium |
| `wrong-type` | `"not-a-number"` for a number | It comes back as an empty answer instead of an error | medium |
| `undocumented-filter` | Nothing (reads the schema) | A filter-like string (`state`, `status`, `type`...) has no allowed values | medium |
| `unreadable-error` | Any of the above | The error is a stack trace or raw decoder dump, not a usable message | low |

Every probe is compared against a valid baseline call, and "different answer" checks run the reference twice to rule out non-determinism. No LLM is involved, so results are repeatable and free to run.

If the valid call itself fails with an ordinary error (e.g. "file not found" for a made-up path), near-misses are still sent. A near-miss that fails with the *identical* error was never validated, because a strict server complains about bad input first. These findings are marked **Inferred** and downgraded one level. Auth, rate-limit and network failures are never used this way. For full-confidence checks, pass real arguments with `--fixtures`.

## Safety

By default only **read-only** tools are called: tools annotated `readOnlyHint: true`, or whose names look read-only (`get_`, `list_`, `search_`...) and that aren't marked destructive. Tools that may write are skipped and listed. Use `--allow-writes` **only on servers you own**, ideally against test data.

## Options

| Option | Description |
| --- | --- |
| `--url <url>` / `--header "K: V"` | Remote server and its HTTP headers |
| `--env KEY=VALUE` | Environment variable for a local server (repeatable) |
| `--fixtures <file>` | Known-good arguments per tool: `{ "list_commits": { "owner": "acme", "repo": "api" } }`. Needed when a tool requires real IDs. |
| `--tool <name>` | Only check this tool (repeatable) |
| `--allow-writes` | Also call tools that may write |
| `--format text\|md\|json` | `md` gives an issue-ready report with reproductions |
| `--no-fail` | Exit 0 even with findings (default: exit 1 on medium/high, for CI) |

## Fixing the most common finding (TypeScript SDK)

`registerTool()` turns a raw Zod shape into `z.object()`, which **silently strips unknown keys**. Pass a strict object instead:

```ts
// Before: misspelled arguments are silently dropped
server.registerTool('search', { inputSchema: { query: z.string() } }, handler);

// After: misspelled arguments are rejected with an error the agent can act on
server.registerTool('search', { inputSchema: z.strictObject({ query: z.string() }) }, handler);
```

This is verified in [`test/sdk-default.test.ts`](test/sdk-default.test.ts).

## How it differs from other MCP testing tools

- **Fuzzers** (e.g. mcp-server-fuzzer, wallfacer) look for crashes, protocol errors and security issues.
- **Eval tools** (e.g. MCPJam, mcp-evals) run model-driven test scenarios.
- **mcp-nearmiss** targets one failure: inputs that are *slightly* wrong and silently accepted. It runs without a model and fits in CI.

## Development

```bash
npm install
npm test             # unit + end-to-end tests
npm run demo         # scan the buggy demo server
npm run demo:strict  # scan the well-behaved demo server
npm run demo:real    # scan the official MCP reference server
```

See [DECISIONS.md](DECISIONS.md) for design choices and what is deliberately out of scope.

## License

MIT
