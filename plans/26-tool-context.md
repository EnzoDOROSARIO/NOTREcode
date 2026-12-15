# 26 — Tool context per channel

Question (user, 2026-11-25): every exposed operation becomes a tool, and every UI action is declared once as data.
Won't that pollute the context of whoever reads the tool list? Code mode, tool search, something else, or negligible?

Answer: not negligible on MCP and WebMCP (~55–60k tokens per connection), already solved for agents. Fix: one
operation, `tools.surface`, decides per channel what is listed; past a size every channel lists a small core plus
`tools.search` / `tools.describe` / `tools.call`, so every capability stays reachable (golden rule 3) while the default
context stays near 2k tokens. Status: `DECIDED` (user ratified 2026-11-25, [09](09-decisions.md)), built and tested.

## 1. Measured before (2026-11-25, M-series Mac)

Tokens counted with a real tokenizer: `o200k_base` (js-tiktoken 1.x; Claude's tokenizer is not public, o200k is the
closest public proxy, and JSON tool schemas came out at 4.1 characters per token). Each consumer's payload was captured
from the real CLI with a fresh `NOTRECODE_HOME`: `notre tools --json`, `notre ops run agent.tools`, `notre ops run code.api`
(codemode turned on in a scratch profile), and `tools/list` from a real `notre mcp serve` over stdio. `alex` is
`.notrecode/profiles/alex.json` copied to the scratch home (it `extends: full`; its extra built-ins expose no further
tools in this boot, so it measures the same as `full`).

| Profile | Consumer                                         |          Tools |      o200k tokens | Note                                             |
| ------- | ------------------------------------------------ | -------------: | ----------------: | ------------------------------------------------ |
| minimal | (a) agent loop: offered per model call           |             25 |             5 021 | already deferred: always-loaded + `tools_search` |
| minimal | (a) agent loop: deferred catalog                 |            237 | ~39 000 (chars/4) | not in context until a search loads a match      |
| minimal | (b) MCP `tools/list`                             |            259 |        **51 805** | 214 kB of JSON, every client, every connection   |
| minimal | (c) WebMCP `getTools` (operations)               |            259 |        **51 548** | + 19 page actions                                |
| full    | (a) agent loop: offered                          |             25 |             5 021 |                                                  |
| full    | (a) agent loop: deferred catalog                 |            280 | ~45 800 (chars/4) |                                                  |
| full    | (b) MCP `tools/list`                             |            302 |        **60 411** | 248 kB                                           |
| full    | (c) WebMCP `getTools` (operations)               |            302 |        **60 166** | + 19 page actions (~2 150 tokens)                |
| full    | (d) codemode declarations, agent's offered tools |             25 |             7 168 | what a `codemode` agent sees today               |
| full    | (d) codemode declarations, every exposed tool    |            302 |        **89 054** | code mode as the fix would cost more, not less   |
| alex    | (a)–(c)                                          | same as `full` |    same as `full` |                                                  |

The agent loop was fine (plan 03 tool discovery, agent-loop README "Tool discovery"). The other two channels sent the
whole catalog: an MCP client without its own tool search (Cursor, Zed, most agents) and Chrome's in-page agent paid
50–60k tokens before the first question, ~30 % of a 200k window, and more with every plugin.

## 2. State of the art (checked 2026-11-25)

1. **Anthropic tool search tool** ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool),
   [advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)): mark tools `defer_loading: true`; the
   model searches (regex or BM25) and matches are loaded as full definitions. Keep the few most used tools non-deferred.
   agent-loop already implements these semantics (`tools_search` loads its matches).
2. **Claude Code MCP tool search** ([Agent SDK docs](https://code.claude.com/docs/en/agent-sdk/tool-search),
   [write-up](https://www.matthewswong.com/en/blog/claude-code-tool-search-deferred-tools/)): on by default;
   `ENABLE_TOOL_SEARCH=auto` defers MCP tools once they pass 10 % of the context (`auto:N` for another share), `alwaysLoad`
   exempts a server. A flat list is right for Claude Code: it defers it itself and keeps real tool names.
3. **Cloudflare Code Mode MCP** ([blog](https://blog.cloudflare.com/code-mode-mcp/)): a server exports two tools,
   `search()` and `execute()`, and the model writes code against the API: the whole Cloudflare API in ~1 000 tokens. The
   lesson is search + execute, not "declare everything as types": our codemode declaring all 302 tools is 89k tokens.
4. **MCP progressive disclosure**: the [Progressive Disclosure working group](https://modelcontextprotocol.io/community/working-groups/progressive-disclosure)
   ([repo](https://github.com/modelcontextprotocol/progressive-disclosure-wg)) explores grouping beyond flat lists;
   [SEP #1888](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1888) proposes typed discovery and
   introspection; a [70k-tool case study](https://github.com/modelcontextprotocol/progressive-disclosure-wg/issues/18)
   warns that a generic search/execute pair loses per-tool annotations and approvals. Nothing is in the spec yet, so the
   meta-tools are ordinary tools and the core stays real tools with their annotations.
5. **OpenAI tool search and namespaces** ([guide](https://developers.openai.com/api/docs/guides/tools-tool-search),
   [Agents SDK](https://openai.github.io/openai-agents-python/tools/)): defer large tool surfaces, group related tools in
   namespaces, load a subset per turn. Our ids are already namespaced (`backlog.*`); the WebMCP view relevance and
   `core: ['reviews.*']` use those namespaces.
6. **WebMCP** ([explainer](https://github.com/webmachinelearning/webmcp)): no limit in the spec, but "mind the tool
   budget and context window" and "dynamically register tools relevant to the active page state, and unregister them
   when no longer applicable by aborting the AbortSignal passed to `registerTool()`". That is what the page now does.
7. **Codex CLI** ([knowledge base](https://codex.danielvaughan.com/2026/04/15/mcp-tool-namespace-unification/)): defers
   MCP tools past 10 % of the context. **opencode**: users asked for an MCP search tool ([#8625](https://github.com/anomalyco/opencode/issues/8625));
   a community plugin reports 69–85 % savings ([reddit](https://www.reddit.com/r/opencodeCLI/comments/1sowbx9/opencodetoolsearch_plugin_that_saves_6985_of_tool/)).
   **pi** (`~/.references/pi`, `pi docs/settings.md`): `codemode.inlineBudget` (3 000 tokens of declarations, the rest
   through `searchTools()`) and a `tool_search` extension. **t3code**: no tool search of its own; it drives providers that
   have one.

## 3. Decision

Best of both: one declaration (the exposure marks, `tools.list`) is still the only source; what each consumer _sees_
is a surface computed from it.

1. **`tools.surface { channel, surface?, client?, view? }`** (query, exposed; `notre tools surface mcp`): the listed tools,
   the mode and why, the deferred count, and token estimates for the listed and the flat list. Modes: `auto` (default:
   flat while ≤ `maxTools` 40 and ≤ `maxTokens` 10 000, progressive past either), `flat`, `progressive`.
2. **Progressive = meta-tools + core + view.** Always `tools.search`, `tools.describe` (new: full input schema of ids),
   `tools.call` (new: run an exposed tool by id); then `core` (default `runtime.info`, `threads.list/get/create`,
   `messages.list/send`, `inbox.list`, `runs.get`); then, for WebMCP, the tools whose id prefix names an open panel kind,
   while `maxTools` leaves room. If any meta-tool is not exposed the surface stays flat: nothing may become unreachable.
3. **MCP** (`plugins.builtin.mcp.config.surface`): every tool stays registered; `tools/list` hides the deferred ones per
   client (`EnabledWhen` gets `clientInfo`), so `flatClients` (default `claude-code`, `notrecode`) still get every tool and
   defer them themselves. `tools.call` is dispatched by the server to the named tool's own handler: same caller, same
   guards, same elicited approval for that tool and input. A surface change without a tool change still sends
   `tools/list_changed`.
4. **WebMCP** (`plugins.builtin.webmcp.config.surface`): `webmcp.page` hands the configured surface to the page, which
   asks `tools.surface` with its open panel kinds as `view` on every generation and after every page action, registers
   the result and aborts the signals of tools that left. Page actions (19, ~2k tokens) are always registered. The bridge
   turns `tools.call` into a call of the named operation on the page's own connection, so the server checks its exposure,
   guards and approvals exactly as for a registered tool.
5. **Agents** keep their deferred catalog (`deferredTools`); `tools.call` and `tools.surface` are left out of it by
   default (the loop already calls any catalog tool by name), `tools.describe` stays in it.
6. **Code mode** declares only the agent's offered tools (7k tokens) and now lets a program call its whole deferred
   catalog: the prompt says to find tools with `api.tools.search`, read them with `api.tools.describe` and call
   `api.<namespace>.<name>`. `code.api` without `operations` declares the offered tools, not the catalog.
7. Rejected: **ship it all** (55–60k tokens per MCP/WebMCP connection, growing with plugins); **code mode only** (89k
   tokens of declarations, and a client without code execution gets nothing); **a static per-channel allowlist** (a new
   plugin's tools would silently vanish from a channel, breaking golden rule 3).

## 4. Measured after (same machine, same tokenizer)

| Profile        | Consumer                                            |                           Tools |                   o200k tokens |          Before |
| -------------- | --------------------------------------------------- | ------------------------------: | -----------------------------: | --------------: |
| minimal / full | MCP `tools/list`, client without tool search        |                              11 |                      **1 927** | 51 805 / 60 411 |
| minimal / full | MCP `tools/list`, `claude-code`                     |                       262 / 305 | ~47k / ~55k (its own deferral) |            same |
| minimal / full | WebMCP operations, thread view (`tools.surface`)    |                              21 |                      **4 373** | 51 548 / 60 166 |
| default (dev)  | WebMCP `getTools` in Chromium, all registered tools | 41 (22 operations + 19 actions) |               ~6 200 (chars/4) |         ~54 000 |
| any            | agent loop, offered                                 |                              25 |                          5 021 |       unchanged |
| full           | codemode declarations                               |                              25 |                          7 168 |       unchanged |

Recorded: [`apps/cli/artifacts/tool-context-mcp.txt`](../apps/cli/artifacts/tool-context-mcp.txt),
[`tool-context-webmcp.txt`](../apps/cli/artifacts/tool-context-webmcp.txt),
[`tools-surface.txt`](../plugins/mcp/artifacts/tools-surface.txt).

## 5. Tests (each checked red without the change)

1. `plugins/mcp/test/surface.test.ts`: `selectSurface` (auto, view, `maxTools`, `core`, `flatClients`, flat when a
   meta-tool is missing); through an MCP client (`McpTest`) on a 120-tool catalog: `tools/list` ≤ 12 tools and ≤ 3 000
   tokens, `tools.search` finds a hidden tool, `tools.describe` gives its schema, `tools.call` runs it, a guarded tool
   still asks, an unexposed one is refused; `claude-code` gets every tool; `tools.describe` / `tools.call` through the
   kernel. Red with the server forced flat: 134 tools listed.
2. `plugins/webmcp/test/webmcp.test.ts`: the bridge's `tools.call` sends the named operation (correlation
   `webmcp:<tool>:<n>`); the registry follows the surface and aborts the signals of a closed view's tools.
3. `plugins/codemode/test/allowlist.test.ts`: a program may call the deferred catalog, `code.api` declares only the
   offered tools. Red without the catalog in the allowlist.
4. `apps/cli/test/tool-context.system.test.ts` (real processes): `notre mcp serve` with the `full` profile lists ≤ 15
   tools and ≤ 5 000 tokens to a client without tool search, ≥ 200 to `claude-code`; search → describe → call reaches
   `runs.list`. The dev app in Chromium with WebMCP registers ≤ 40 operations, `tools.search` and `tools.call` work
   through `notre page call`. Red with the page hook back on `tools.list`: 207 operations registered.

## 6. Open

1. **Codex's MCP client name** is not in `flatClients` (unverified: `codex-mcp-client`?); add it once checked against a
   real Codex (plans/17).
2. **Relevance by view** follows page actions and generations, not a person's clicks: opening a panel by hand
   registers its tools at the next generation or page action. A shell `view` stream would make it immediate (apps/web).
3. **Page actions** are always registered (19, ~2k tokens); a large plugin set of page actions would need the same
   surface treatment.
4. **Chrome's built-in agent and the MCP-B extension** are not driven in a test (webmcp README); the page channel test
   uses the same `getTools`/`executeTool` protocol.
5. **The agent loop's own threshold** (`deferThreshold`: 8 tools / 2 000 tokens) and the channels' (40 / 10 000) differ
   on purpose (an agent pays them every step; a connection pays once and caches), and are configured separately.
