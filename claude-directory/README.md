# mcp-nearmiss skill

This plugin adds one skill that helps Claude check MCP servers for **silent wrong answers**. AI agents often send almost-right arguments: `"Open"` instead of `"open"`, `"pipelines"` instead of `"acme/pipelines"`, or a misspelled option name. A well-built server answers with an error the agent can act on. A server that silently accepts the input answers "OK" or "no results", and the agent reports something false to the user.

## What the skill does

After you build or change an MCP server, or before you publish one, the skill tells Claude to run the open-source [mcp-nearmiss](https://github.com/MrMagicPickle/mcp-nearmiss) checker against it. It then explains how to read the findings and how to fix each kind, for example rejecting unknown argument names with `z.strictObject` in the TypeScript SDK, or `extra="forbid"` in Pydantic.

## What it runs, sends and fetches

- **This plugin contains only instructions** (a Markdown skill), an icon, this README and a license. It ships no code and starts no servers.
- **When you ask Claude to run a check,** Claude runs the published `mcp-nearmiss` package from npm in your terminal, with your normal permission prompts. You can review the package source in the [repository](https://github.com/MrMagicPickle/mcp-nearmiss) and its listing on [npm](https://www.npmjs.com/package/mcp-nearmiss).
- **The checker contacts only the MCP server you choose to scan.** It calls only that server's read-only tools. It calls no AI model, sends no telemetry, and stores nothing.

## License

MIT. See [LICENSE](LICENSE).
