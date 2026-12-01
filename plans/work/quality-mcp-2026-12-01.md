# Quality session — MCP and agent channel, Linux (CachyOS x86_64)

**Date** 2026-12-01. **Build** `0ed5dd560` (`gd4-dogfood-mcp`), built once with
`node apps/cli/build.ts --no-binaries` → `apps/cli/dist/mao.mjs` + `dist/isolation/`; rebuilt after each fix
(`945…`→`90120feca`) and each finding re-driven against the rebuilt bundle. **Surface** the MCP stdio server
(`mao mcp serve`) and the operation registry channel (`mao ops list` / `describe` / `run` / `explain`, `mao tools`).
**Transport** stdio only: no port was bound and no `mao serve` ran, so the HTTP MCP endpoint (`mcp.http`) is untested
(see Limits).

**Isolation.** `MAOCODE_HOME=~/fleet/tmp/qa-mcp-home.h5askc` (from `mktemp -d`), project `~/fleet/tmp/qa-mcp-proj`.
Verified before and after: `~/.maocode` untouched (same listing, no new entries), no `mao.mjs serve` process started,
port 7340 never contacted. Every command ran through `~/fleet/tmp/maoqa` (a wrapper that exports the scratch
`MAOCODE_HOME`) or the scratch driver `~/fleet/tmp/mcpdrive.mjs` — a 70-line node script that speaks newline-delimited
JSON-RPC to `mao mcp serve`, advertises elicitation or not on demand, and answers `elicitation/create`. Not product
code; deleted with the scratch tree. The one approval-mode change (`config set approvals.mode full-access`) was made on
the scratch home and restored to `ask`.

## Major

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | An MCP client calls a write with no elicitation capability: `tools/call {"name":"threads.create","arguments":{"title":"MCP dogfood"}}` (`approvals.mode ask`) | `threads.create needs a human's approval (...).`<br>`next: A person must approve this exact call of threads.create: approve the parked run (runs.approve) or retry with an approval grant, or relax the guard (approvals.setMode).` — then `mao runs list` → `no run matches here`, `mao inbox` → `nothing unread`, `mao runs approve` → `error: no run is waiting for approval` | The `next:` line names a recovery this caller has. Two of its three clauses cannot be done: nothing is parked (the boundary refuses the call instead of queueing it) and no channel mints "an approval grant" (`mao ops list` has `approvals.getMode`, `approvals.setMode`, `runs.approve`; the issuer is in-process). Only the third clause works, and only for a person at the terminal | `high` | `fixed — 35a01eb99, 2d771a385` |
| 2 | An MCP client calls a tool with a wrong-typed field: `tools/call {"name":"threads.list","arguments":{"limit":"many"}}` | `invalid input for threads.list: Expected number`<br>`  at ["limit"]`<br>`next: Pass input matching the threads.list input Schema; tools.list shows its JSON Schema.` | The same mistake in the CLI gets `hint: Run \`mao threads show --help\` … ; \`mao ops describe threads.get\` prints the exact input.` The MCP client is sent to `tools.list`, which is an operation no channel serves as a tool (this server lists 11 tools, and the registry's 419 contain no `tools.list`) | `medium` | `fixed — fcf62d12c, 90120feca` |
| 3 | The command #1's first wording told me to run: `mao threads create --help` | `error: Unknown subcommand "create" for "mao threads"` / `hint: Run \`mao threads --help\` for its arguments and flags` — while `mao threads new --help` works. `mao tools --json` shows `cli` on 249 of 419 exposed operations; `cliCommand('threads.create')` spells `mao threads create` for the other 170, which no install has | A hint names a command the reader has. `cliCommand` derives one from the id alone, ignoring the plugin's `cli` naming and the hand-written commands that actually cover those operations (`threads.create` → `mao threads new`) | `medium` | `fixed at the MCP boundary — 2d771a385` (`mao tool <id>`, which exists for every exposed tool); **open** for the other three call sites: `apps/cli/src/errors.ts:19`, `apps/web/src/web/views/palette-tools-body.ts:163`, `plugins/tools-core/src/context-env.ts:53`. Own: CLI/web hints. Failing-first: a test that iterates `mao tools --json` and asserts every hinted command resolves (`cliCommand` falls back to `mao tool <id>` when the descriptor has no `cli`) |

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 4 | Any MCP write, in the approval prompt and in the refusal: both spliced a guard reason that already ends in a period | `"message":"messages.send asks for approval: … set full access with \`mao config set approvals.mode full-access\`.. Approve this call?"` and `messages.send needs a human's approval (… full-access\`.).` | One sentence, one full stop. This is the text a person reads before approving an agent's write, in every MCP client | `low` | `fixed — 943bcd465` |
| 5 | `mao help tools` says `Exposed operations as tools … Calls tools.list (read-only)`, so: `mao tools list` | `error: Unknown subcommand "list" for "mao tools"` / `hint: Run \`mao tools --help\` for its arguments and flags; \`mao guide commands\` lists every command.` The bare `mao tools` does work (`mao tools --json` prints the registry) | A group whose help names the operation it calls takes that name as a verb, or the hint names the bare form. `mao ops list`, `mao runs list` and `mao threads list` all take `list` | `medium` | `open — Own: CLI help/parser (apps/cli/src/command-table.ts, the consumed-subcommand hint). Failing-first: apps/cli/test asserting `mao tools list` exits 0 with the output of `mao tools`, or that the unknown-subcommand hint contains `mao tools` bare` |
| 6 | `mao guide mcp` — the natural lookup after the README's `claude mcp add maocode -- mao mcp serve` | `error: no guide chapter named mcp` / `hint: Chapters: commands, start, overview, profiles, threads, runs, agents, models, workspaces, plugins, ops, config, serve, page, fleet, federation, json, headless, repl, env, completions.` Neither `mao guide start` nor `mao guide serve` mentions MCP | A documented use case (use maocode from Claude Code or Codex) has one place to read how to connect it; the hint names `mao help mcp` rather than 21 chapters that do not cover it | `low` | `open — Own: apps/cli/src/commands/guide.ts. Failing-first: apps/cli/test asserting `mao guide mcp` exits 0 and prints the `claude mcp add` line` |
| 7 | `mao mcp serve --expose threads.nope` (a pattern that matches nothing), then a valid handshake | The server boots and serves the default surface; nothing on stderr, `tools/list` returns the same 11 tools. `mao mcp serve`'s stdout stays pure JSON-RPC (correct) | A `--expose` that selects nothing is worth one warning line on stderr: the flag exists to widen the surface and silently does not | `low` | `open — Own: plugins/mcp/src/cli/mcp.ts. Failing-first: plugins/mcp/test asserting one stderr line naming the unmatched pattern` |
| 8 | `tools/call {"name":"messages.send","arguments":{"thread":"…","parts":[{"type":"text","text":"hi"}]}}` — the content-block shape every MCP client uses | `invalid input for messages.send: Expected { readonly "_tag": "Text", ... } \| … \| { readonly "_tag": "Extension", ... }`<br>`  at ["parts"][0]` | A tool named `messages.send` on MCP either takes MCP content blocks or says in its description that its parts are `_tag`-tagged. Recoverable: the error names the tags | `low` | `open — Own: messages contracts vs the MCP exposure (plugins/sessions). Failing-first: plugins/mcp/test posting `{type:'text'}` through `tools/call` and getting a message back, or a `description` clause naming the `_tag` shape` |

Ranked worst first; #6–#8 are the first to drop if the list must shrink.

## Checked and NOT a problem

- **Progressive surface.** `mao tools surface mcp` → `mcp: progressive (419 tools, ~95182 tokens exceed maxTools 40 or maxTokens 10000)` / `lists 11 tools (~2039 tokens), 408 through tools.search/describe/call`. `tools/list` returns exactly those 11, meta-tools last.
- **Annotations.** Every listed tool carries `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`; reads say `readOnlyHint: true`, `threads.create`/`messages.send`/`tools.call` say `false`.
- **Reads over MCP.** `threads.list`, `threads.get`, `inbox.list`, `runtime.info` answer with `structuredContent` mirroring the text block; `tools.search "create a thread"` ranks `threads.create` first of 419; an unknown tool gets `threads.nope is not an exposed tool here. Did you mean threads.fork, threads.model, threads.mute?`
- **Writes with elicitation.** With `capabilities.elicitation` advertised, `threads.create` and `messages.send` produce exactly one `elicitation/create` (`requestedSchema {approve: boolean}`), approved once, run once; the message records `author {id:"mcp:qa-driver",kind:"mcp"}` with `onBehalfOf {id:"local",kind:"human"}`.
- **Decline.** `action:"decline"` writes nothing (thread list unchanged, `messages.list` empty) and returns `ApprovalRequired` with `isError: true`.
- **Approval escape hatch.** `mao config set approvals.mode full-access` reports `applies live, without a restart`; the same MCP write then succeeds with no prompt; restored to `ask`. Recorded against the fix for #1: the recovery the hint names works.
- **Resources.** `resources/list` → `maocode://threads`, `/runs`, `/inbox`, `/events`; `resources/read` returns the JSON as text; unknown uri → `-32002 Resource 'maocode://nope' not found`; `prompts/list` empty (nothing exposes prompts here).
- **Protocol version.** `2024-11-05`, `2025-06-18`, `2025-11-25` and a garbage string all get `2025-11-25` and continue.
- **Stdio hygiene.** `mao mcp serve` writes nothing but JSON-RPC to stdout for a whole session; no `[mao]` line leaked into the stream.
- **Startup cost.** initialize + tools/list, three runs, wall: 1595 ms, 1776 ms, 1609 ms (driver + server processes).
- **Registry channel.** `mao ops list` → 161 query / 200 mutation / 3 stream / 15 subscription; `mao ops describe threads.list` prints input/output/error JSON Schema; `--json` matches the documented shape; `mao ops explain threads.create` lists the winning impl, each admit/around contribution and `skipped mcp/caller-writes:threads.create: participant kind human`.
- **Did-you-mean on the registry.** `mao ops describe threads.lst` → exit 4 with `Did you mean threads.list, threads.get, threads.link?`; `describe zzz` → `Run \`mao ops list\` to see every operation.`
- **Outside server failure.** `mao mcp add bogus -- /nonexistent/mcp-server` → `bogus  failed  0 tools` with `error cannot spawn the MCP server: NotFound: … check the command, URL and secrets, then run mcp.servers.refresh`; `mao mcp list` renders the same state as a table.
- **`mao tool <id>` as the counterpart of a tool call.** `mao tool threads.create title='proving the hint'` creates the thread as a person with no approval — the command the fixed hint names.

## What worked (do not regress)

1. Handshake → `tools/list` → `tools/call` on a fresh, unconfigured home, with no model account and no plugin files (`mao status` says `! needs setup` at the same time).
2. `tools.search` → `tools.describe` → `tools.call` keeping all 419 operations reachable from an 11-tool surface.
3. The elicitation round trip: one question, one run, one recorded approval; a decline writes nothing.
4. `mao ops describe <id>` as the single place with input, output and error schema, with `--json` equal to the human text's content.
5. Channel parity where it counts: the same `threads.create` runs as a human from `mao threads new` / `mao tool` with no approval, and as an MCP caller with one.

## Open question I could not settle

Whether the `Ask` on every MCP write is right for a caller the person already trusts (`onBehalfOf: local`): the guard is `mcp/caller-writes:<id>` and fires on every mutation whatever the client. The check that would settle it: run `mao mcp serve` as a Claude Code tool for one session with `approvals.mode ask` and count the prompts a normal "create a thread and post a message" turn triggers — 2 of 2 actions means the mode needs an MCP-specific default or the docs must say "set `approvals.mode` before connecting a client".

## Limits (stated gaps, not passes)

- `mcp.http` (the Streamable HTTP endpoint, bearer tokens → participant + `CallerGrant`) was not exercised: no `mao serve` ran.
- No real third-party MCP client (Claude Code, Codex) connected; the driver advertises what I told it to, so how a client renders an approval prompt, and whether it defers tools, is unverified.
- The `apps/web` WebMCP channel and the TUI MCP were out of scope for this surface.
- One host (Linux, CachyOS x86_64). No macOS pass.

## Evidence

Post-fix output, same scratch home, rebuilt bundle (`dist/.source-commit 2d771a385f3f`):

```text
$ tools/call {"name":"threads.create","arguments":{"title":"after fix"}}      # client without elicitation
threads.create needs a human's approval (threads.create changes state and MCP callers ask first (approval mode ask).
Approve it, or set full access with `mao config set approvals.mode full-access`).
next: Approve it in your MCP client when that client supports elicitation, run `mao tool threads.create` yourself
(a person's own call is never asked), or set full access with `mao config set approvals.mode full-access`.

$ [server request] elicitation/create {"message":"threads.create asks for approval: threads.create changes state and
MCP callers ask first (approval mode ask). Approve it, or set full access with `mao config set approvals.mode
full-access`. Approve this call?", "requestedSchema":{"type":"object","properties":{"approve":{"type":"boolean"}},...}}

$ tools/call {"name":"threads.list","arguments":{"limit":"many"}}
invalid input for threads.list: Expected number
  at ["limit"]
next: Pass the fields the inputSchema lists for threads.list (tools/list carries it; `mao ops describe threads.list`
prints it).
```

Timings are in "Checked and NOT a problem" (three runs, same machine). No screenshots: this surface has no pixels.

## Fixes landed in this session

| Finding | Commits | What changed | Failing-first test |
| ------- | ------- | ------------ | ------------------ |
| 1 | `35a01eb99`, `2d771a385` | The MCP boundary's `ApprovalRequired` `next:` line is its own: approve in the client when it elicits, run `mao tool <id>` as yourself, or set full access. `2d771a385` replaces the generated command the first wording named, after `mao threads create` proved not to exist: `mao tool <id>` exists for every exposed tool (249 of 419 have a generated `mao` command; the rest do not) | `plugins/mcp/test/approval-hints.test.ts` |
| 2 | `fcf62d12c`, `90120feca` | The boundary's `InvalidInput` hint names the tool's `inputSchema` in `tools/list` and `mao ops describe <id>`, never `tools.list` | `plugins/mcp/test/approval-hints.test.ts`, plus `plugins/mcp/test/obvious.test.ts` moved to the new wording and given the negation that keeps the old one out |
| 4 | `943bcd465` | A guard reason is spliced without its own trailing full stop at both places the boundary writes the sentence, so a guard's wording cannot reintroduce `..` or `(.).` | `plugins/mcp/test/approval-hints.test.ts` |

Every assertion was run red against the unfixed code before its fix. Gates per commit, on this workspace:
`node --run typecheck`, `node --run lint` (0 errors, 556 warnings within caps), `node --run fmt:check`,
`pnpm exec vitest run plugins/mcp/test` (14 files, 60 tests), and `node verification/src/scratch/main.ts map --check`
(76 features cover all 761 operations). No operation was added or renamed, so the feature map did not move;
`node --run features:check` was run anyway at the end of the session.
