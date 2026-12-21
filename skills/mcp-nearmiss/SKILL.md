---
name: mcp-nearmiss
description: Test an MCP server for silent wrong answers, i.e. near-miss inputs (wrong case, short names, misspelled options, out-of-range values) that the server accepts without error and answers wrongly. Use after building or changing an MCP server's tools, before publishing one, or when an MCP tool returns surprising empty or "not found" results.
license: MIT
compatibility: Needs Node.js 20+ and network access to npm. Works with MCP servers in any language.
---

# Check an MCP server for silent wrong answers

AI agents often send *almost* right arguments: `"Open"` for `"open"`, `"pipelines"` for `"acme/pipelines"`, `per_page` for `perPage`. A good server returns an error the agent can act on. A bad one silently ignores the input and answers anyway (often "no results"), so the agent reports something false. mcp-nearmiss finds these cases. It only calls the server's read-only tools and uses no AI.

## When to run it

- After adding or changing tools in an MCP server you are building
- Before publishing or deploying an MCP server
- When an MCP tool returns suspicious empty results and you want to know whether inputs are being dropped

Only scan servers the user owns or has asked you to check.

## Ask before the first run

mcp-nearmiss is an open-source npm package ([source](https://github.com/MrMagicPickle/mcp-nearmiss), [npm](https://www.npmjs.com/package/mcp-nearmiss)). Running it downloads that exact version from npm. The first time in a session, tell the user what you are about to run and against which server, and wait for their OK. It only calls the target server's read-only tools and sends nothing anywhere else.

## How to run it

Local server (stdio): put the command that starts the server after `--`.

```bash
npx mcp-nearmiss@0.2.2 -- node dist/index.js
npx mcp-nearmiss@0.2.2 -- uv run server.py
```

Remote server (Streamable HTTP):

```bash
npx mcp-nearmiss@0.2.2 --url https://example.com/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

If tools need real IDs to return data (a repo, a ticket, a user), write a fixtures file with one valid call per tool and pass `--fixtures fixtures.json`:

```json
{ "list_issues": { "owner": "acme", "repo": "api" }, "get_ticket": { "id": "T-1" } }
```

Useful flags: `--tool <name>` to check one tool, `--format md` for an issue-ready report. Exit code 1 means medium or high findings. **Never use `--allow-writes`** unless the user owns the server and it points at test data.

If a `scan_mcp_server` tool is available (mcp-nearmiss AI tool mode), you can call it instead with `{"url": "..."}` or, if the user enabled local scans, `{"command": "node", "args": ["dist/index.js"]}`.

## Reading the results

Each finding has a severity, the exact arguments that reproduce it, what the server answered, and a suggested fix. Findings marked **Inferred** come from comparing error messages (the valid call itself failed), so they are lower confidence; add fixtures to confirm them.

## Fixing each kind of finding

| Finding | Fix |
| --- | --- |
| `unknown-param` (misspelled option silently dropped) | Reject unknown argument names with an error that names them. **TypeScript SDK (v1 and v2):** pass `z.strictObject({...})` as `inputSchema`, not a raw shape or `z.object`, which both strip unknown keys. **Python SDK (`MCPServer` / FastMCP):** there is no strict switch (argument models ignore extra keys), so in the tool, compare the raw arguments (`ctx.request_context.params`) to the names you expect and raise `ToolError` naming the unknown ones, or do it for every tool in a [middleware](https://py.sdk.modelcontextprotocol.io/advanced/middleware/) ([maintainer guidance](https://github.com/modelcontextprotocol/python-sdk/issues/3067)). Your own Pydantic models: `ConfigDict(extra="forbid")`. |
| `format-variant`, `case-variant` | Normalize the value (case, short vs full form) before matching, or reject unrecognized values with an error showing the expected format. Prefer an `enum` or `pattern` in the schema so agents get it right first time. |
| `invalid-enum` | Validate against the enum and return an error listing the allowed values. |
| `out-of-range`, `wrong-type` | Enforce the declared bounds and types, and say what is allowed in the error. |
| `undocumented-filter` | Add an `enum`, or document the exact format with an example in the description. |
| `inconsistent-names` | Use one naming convention across tools. Accept the old spelling as an alias during a transition. |
| `unreadable-error` | Return `isError: true` with a short message naming the parameter and the accepted values, not a stack trace. |

After fixing, run the scan again until it is clean. Then tell the user what was found and fixed, and anything left that needs their decision.
