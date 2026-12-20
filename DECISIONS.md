# Decisions

A log of product and technical choices, and what was deliberately cut. Newest first.

## 2026-12-20: a skill-only plugin for Anthropic's directory

**What happened:** Anthropic's [plugin directory](https://claude.com/docs/plugins/submit) refused the full plugin. For organizations that aren't Verified, it accepts only content (skills, Markdown, images) and remote MCP servers by URL. It refuses local MCP servers, `package.json` and lockfiles, and code files, and it advises submitting a subfolder.

**Decisions:**

1. **`claude-directory/` is a skill-only plugin**: `.claude-plugin/plugin.json` with no `mcpServers`, the same `SKILL.md`, the icon, a README that says what it runs and sends, and the LICENSE. Submit that folder as the plugin path. Tests keep its skill, icon and license byte-identical to the main plugin, and its version in step.
2. **The full plugin (skill + local `scan_mcp_server` tool) stays** on our own marketplace (repo root) and npm.
3. **Docs use `YOUR_TOKEN`, not `$TOKEN`.** The portal flags examples that read credentials from the user's machine.

## 2026-12-20: 0.2.1, Agent Plugins manifest

**Why:** the [awesome-copilot](https://github.com/github/awesome-copilot) intake ([#7372](https://github.com/github/awesome-copilot/issues/7372)) passed the Agent Skills lint but failed because [Agent Plugins v1.0.0](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json) expects `plugin.json` at the plugin root. Claude Code reads `.claude-plugin/plugin.json`.

**Decision:** keep both. Add a root `plugin.json` (Agent Plugins schema, strict fields; skills are found in `skills/`) next to `.claude-plugin/plugin.json` (Claude Code, which also declares the MCP tool). A test keeps all versions in sync. Claude Code's validator still passes with both present.

## 2026-12-20: 0.2.0, AI tool mode and Agent Skill

**Why:** AI assistants rarely discover new packages on their own (see `../07-ai-discoverability-plan.md`). The direct route is into the AI's workflow: a skill tells it *when* and *how* to check, and a tool lets it *do* the check.

**Decisions:**

1. **`mcp-nearmiss serve`** (called "AI tool mode" in docs, because "server" sounds like hosting) offers one tool, `scan_mcp_server`, over stdio. It runs on the user's machine and needs no hosting.
2. **Local scans are off by default** (`--allow-local` to enable). A local scan starts a program, and an AI app shouldn't be able to start arbitrary programs without the user opting in. Remote URL scans are always allowed. Write tools are never called from AI tool mode.
3. **It eats its own dog food.** The tool's input is `z.strictObject`, so misspelled arguments get a clear error. A test checks that `serve` passes its own scan.
4. **The plugin lives at the repo root** (`.claude-plugin/plugin.json` + `marketplace.json`, `skills/mcp-nearmiss/SKILL.md`). The MCP server is declared inline in `plugin.json` rather than in a root `.mcp.json`, so contributors opening the repo aren't prompted to enable it. The plugin doesn't pass `--allow-local`; local scans go through the CLI via the skill.
5. **The skill uses the open [Agent Skills](https://agentskills.io/specification) format** (name, description, license, compatibility), validated against the spec rules.
6. **Text output only, no `outputSchema`.** The research found `outputSchema` / structured-only results break some clients (Claude Desktop, Cursor).

## 2026-12-20: first scan of GitHub's hosted MCP server exposed false positives

**What happened:** scanning [GitHub's hosted MCP server](https://github.com/github/github-mcp-server) (read-only, 28 tools) produced 10 medium "bounds not enforced … came back as an empty answer" findings, and all were wrong. The "empty answer" detector matched phrases like "no … found" *inside* issue and PR bodies in long JSON responses. Also, GitHub treats `page: 0` as page 1, which is tolerant clamping and not harm.

**Decisions:**

1. **`looksEmpty` judges structure, not phrases:** an empty array, an empty `items`/`results`/`data` list, or a zero count. Phrases only count in short (≤ 200 char) plain-text replies. Covered by tests built from the false-positive pattern.
2. **A near-miss is "silently wrong" only if the normal answer was not empty to begin with.**
3. **No `out-of-range` in error-comparison mode:** an identical error can't tell "never validated" from "clamped to a valid value." The GitHub error showed `page=0` rewritten to `page=1`.
4. **Kept:** the high finding that misspelled options are silently dropped across 11 tools (e.g. `details` for `get_commit`'s `detail`). This is the class already reported in [github-mcp-server #3759](https://github.com/github/github-mcp-server/issues/3759), so the tool independently reproduced a known bug.

**Also observed (not a mcp-nearmiss check):** the MCP `search_issues` returns `total_count=0, incomplete_results=false` for `repo:github/github-mcp-server is:issue pagination`, while the REST search returns 37. This reproduces the open [github-mcp-server #3188](https://github.com/github/github-mcp-server/issues/3188). Possible future feature: cross-check a tool's answer against the underlying API.

## 2026-12-20: reposition around schema gaps; two new checks

**Why:** Claude's strict tool use (constrained decoding) makes misspelled field names rare. It does not fix schemas that are looser than what the server understands. See `../05-is-it-still-needed.md`.

**Decisions:**

1. **New `format-variant` check:** for free-text parameters, take a value that works (from fixtures, the schema, or an example in the description). Try near-miss forms (other casing, short form of `owner/name`) and flag only the ones that "succeed" with an empty answer. This is the Kubeflow #379 pattern, and it needs no model mistake.
2. **New `inconsistent-names` check:** the same parameter spelled differently across tools (`perPage` vs `per_page`, the GitHub MCP #3605 pattern). It is a static check and costs no calls.
3. **Harm rule extended:** `out-of-range` and `wrong-type` only flag values that come back as an *empty answer* instead of an error. Silent clamping (`perPage: 101` → 100) is tolerated.
4. **The misspelled-option probe uses realistic values** (examples from the description, e.g. 'Python') and requires a stable default answer. Context7's `language` option: the misspelling is provably dropped, but with a realistic value the answer doesn't change (it only reorders examples), so it is not reported. Correct under the harm rule.

## 2026-12-20: report harm, not style

**What happened:** the Context7 scan flagged "unknown parameter `nearmiss_unknown_param` silently ignored." Ignoring extra keys is a legitimate, common API design ("tolerant reader"). A maintainer would rightly close that as working as intended, and findings like it would make the tool look pedantic and get it ignored.

**Principle:** only report what makes an agent's answer silently wrong. Style preferences are not findings.

**Decisions:**

1. **The made-up extra-key probe is gone.**
2. **A misspelled real option is reported only with proof of harm.** The real option (`language: "x"`) must change the answer, and the near-miss (`languages: "x"`) must return the default answer with no error. Then the agent asked for something specific and silently got something else. Severity: high.
3. **It needs real results,** so it doesn't run in error-comparison mode. No proof means no finding.
4. **Result:** Context7 and DeepWiki are both clean. The demo server still flags `list_commits` (`pages` drops pagination) and `list_tickets` (`statu` drops the filter).
5. **To revisit with the same lens:** `out-of-range` (silently clamping `perPage: 101` to 100 is arguably fine; returning an empty page or a 500 is not), and `wrong-type`.

**Effect on strategy:** "most TypeScript servers drop unknown keys" is true but not a headline by itself. The headline has to come from servers where a near-miss provably changes the answer: filters, enums, pagination. Those are mostly SaaS servers (issue trackers, docs, databases).

## 2026-12-20: probe tools even when the valid call fails

**What happened:** on real servers most tools went unprobed, because a generated call like `path: "test"` fails ("file not found"). The filesystem server got 2 of 14 tools probed. A first-time user would see "not probed" everywhere and leave.

**Decision:** when the valid call fails with an ordinary error, still send the near-misses. If a near-miss fails with the *identical* error, the server never validated it, because a strict server complains about bad input before doing the work. Such findings are labeled "Inferred" and downgraded one severity level. Failures that happen before any input is read (auth, rate limits, network) are excluded, since comparing against them proves nothing. The case-variant check still needs real results, so it only runs when the valid call succeeds.

**Result:** filesystem server 2 → 10 of 14 tools probed (the other 4 are write tools, skipped on purpose). Context7 1 → 2 of 2. No new false positives: type checks that the servers do enforce were correctly not flagged.

## 2026-12-20: calibration after the first real-server scan

**What happened:** the official `@modelcontextprotocol/server-everything` produced 8 separate `unknown-param` findings and grade F. All 8 were real, but they share **one root cause**: the TypeScript SDK's `registerTool()` wraps a raw Zod shape in `z.object()`, and that silently strips unknown keys. Most TypeScript MCP servers therefore inherit this by default. `test/sdk-default.test.ts` proves both the cause and the fix (`z.strictObject`).

**Decisions:**

1. **Group `unknown-param` findings server-wide** into one finding that lists the affected tools, and score it once. One cause means one finding; anything else is noise and an unfair grade. The reference server moved from F (36) to A (92).
2. **A made-up parameter is `low`, a misspelled real option is `medium`.** Agents misspell real options. Adding a key that doesn't exist at all is weaker evidence of harm.
3. **The fix advice names the SDK cause and the one-line fix.** This makes findings actionable for most servers.
4. **Opportunity noted:** propose a strict-by-default option or a warning upstream in the TypeScript SDK. This could be the highest-impact open-source contribution of the project.

## 2026-12-20: v0.1 scope

**Problem (with evidence):** MCP servers silently accept slightly wrong inputs (misspelled fields, wrong case, out-of-range numbers, invalid values) and answer "OK" or "no results." The AI agent then reports something false with confidence. Real reports: github/github-mcp-server #3759 and #3762, kubeflow/docs-agent #379, cisco catc-mcp-oss #21, supabase/mcp #689. PagerDuty's 1,050-eval study found wrong arguments, not wrong tool choice, were the main agent failure.

**Decisions:**

1. **Narrow focus: silent acceptance only.** Existing fuzzers (mcp-server-fuzzer, wallfacer) cover crashes, protocol errors and security. MCPJam and mcp-evals cover model-driven test scenarios. We don't compete there.
2. **No LLM in the loop.** The probes are fixed and repeatable: the same server gives the same result every run, it costs nothing to run, and it is fast enough for CI. Probes imitate the near-misses agents actually make.
3. **Read-only tools by default.** A tool is tested only if it is annotated `readOnlyHint: true`, or its name looks read-only and it is not marked destructive. `--allow-writes` exists for servers you own. Reason: sending bad inputs to someone else's write tools could change their data.
4. **Raw `tools/call` requests, not `client.callTool()`.** The SDK's `callTool` validates output on the client side. That would blur "the server rejected it" with "the client rejected it."
5. **A finding needs a working baseline first.** Every probe is compared against a valid call that succeeded. If the baseline fails (e.g., it needs a real repo name), we say so and ask for `--fixtures`, instead of guessing.
6. **Different results are checked twice.** For the case-variant probe, the reference call runs twice. If its output isn't stable, the probe is skipped, to avoid false alarms.
7. **TypeScript + the official MCP SDK.** It is the ecosystem default and makes `npx mcp-nearmiss` possible with no install.

**Cut from v0.1 (on purpose):** the web UI (Day 4–6), the GitHub Action, the scorecard, nested-object probes, write-tool probes by default, and LLM-generated probes.
