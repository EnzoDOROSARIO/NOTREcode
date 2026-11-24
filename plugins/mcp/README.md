# @maocode/mcp

One declaration exposes an operation everywhere: plugins mark operations as **exposed tools** (and live state as
**resources**); `tools.list` resolves the marks against the registry with JSON Schemas, and every channel reads it: the
built-in **MCP server** (`mao mcp serve`, and a Streamable HTTP endpoint on the server profile), the `mao tools` / `mao tool`
CLI commands, and agents. The same plugin is an **MCP client**: each configured server's tools become kernel operations
`mcp.<server>.<tool>`, so agents and plugins call them like any operation. Server notifications become **events**
(`events.watch`), the seam automations react to.

Built on Effect's `effect/ai` MCP modules (`McpServer`, `McpClient`, `McpSchema`, `McpTest`) at Effect 4.1.5, protocol
revisions `2025-11-25` (stateful: stdio, sessions, `resources/subscribe`) and `2026-07-28` (stateless HTTP, MCP spec
[changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)).

## Operations

| Operation             | Kind         | What                                                                                                                                                                         |
| --------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools.exposed`       | query        | The exposure marks plugins contribute (`exposeTools`, a `finalize` on this operation).                                                                                       |
| `tools.list`          | query        | Marked (plus `include` ids or `prefix.*`) unary operations as tools with input/output JSON Schema, and resources.                                                            |
| `tools.search`        | query        | `tools.list` ranked by `query` (BM25 over ids and descriptions, `/regex/`, `select:id,id`): ids and short descriptions.                                                      |
| `mcp.servers.add`     | mutation     | Register a stdio command or HTTP URL server; header/env values may be `secret:ALIAS`; `replace: true` to change.                                                             |
| `mcp.servers.list`    | query        | State (`connected` / `failed` / `disconnected`), registered operations, server info, last error with a hint.                                                                 |
| `mcp.servers.remove`  | mutation     | Disconnect and unregister its tools (add again to undo).                                                                                                                     |
| `mcp.servers.config`  | query        | The stored configs (all, or `name`); credential-looking header/env values (by name or token shape) shown only as `secret:<KEY>`, listed in `redacted`. Pack export reads it. |
| `mcp.servers.refresh` | mutation     | Reconnect (one or all) and re-list tools.                                                                                                                                    |
| `mcp.<server>.<tool>` | query/mut.   | One per remote tool: `query` when the tool says `readOnlyHint`; output `{ text, content, structured }`; error `McpToolFailed`.                                               |
| `events.watch`        | subscription | Live events filtered by `sources` (`mcp:*`) and `types`; `after: <seq>` replays retained events first (gap-free).                                                            |
| `events.recent`       | query        | The last retained events, filtered the same way.                                                                                                                             |
| `events.publish`      | mutation     | Publish an event (any plugin or user).                                                                                                                                       |

Default marks (`defaultExposures`, on by default): `runtime.info`, `threads.list/get/search`, `messages.list`,
`runs.list/get`, `inbox.list/counts`, `tools.list`, `mcp.servers.list`, `events.recent`, `threads.create`,
`messages.send`; resources `maocode://threads|runs|inbox|events` (read with the list query, updated by the watch
subscription). Marks naming operations that are not loaded are skipped.

## Use it

```ts
import { exposeTools } from '@maocode/mcp/contracts'

// In a plugin's setup: offer two operations and a live list on every channel.
return [
  ...contributions,
  exposeTools({
    name: 'notes',
    entries: [
      { _tag: 'Tool', operation: 'notes.list' },
      { _tag: 'Tool', operation: 'notes.delete', destructive: true },
      { _tag: 'Resource', uri: 'maocode://notes', name: 'notes', read: 'notes.list', watch: 'notes.watch' },
    ],
  }),
]
```

```sh
mao tools                                   # what is exposed (same list as MCP tools/list)
mao tool threads.create title="Fix login"   # key=value strings, key:=<json> for other types, or one JSON object
mao mcp serve                               # stdio MCP server: claude mcp add maocode -- mao mcp serve
mao mcp add github --env GITHUB_TOKEN=secret:GITHUB -- npx -y @modelcontextprotocol/server-github
mao mcp add docs --url https://example.com/mcp --header authorization=secret:DOCS_TOKEN
mao mcp list | mao mcp refresh [name] | mao mcp remove <name>
```

Runtime built-in `mcp` (on by default), configured under `plugins.builtin.mcp.config`: `connectTimeoutSeconds` (10),
`retainEvents` (256), `defaultExposures` (true), `callerWrites` (`ask`: every mutation an MCP caller runs asks unless
`approvals.mode` is `full-access`, alias `full-auto`, which `approvals.getMode` resolves per thread and project; `guards`
leaves it to the other guards), `http: { enabled, path }` (off; `/mcp`): the Streamable HTTP endpoint
`mao serve` mounts beside the transport, authenticated by the same `server.tokens` bearer tokens.

## Design

1. **Exposure is a contribution, not a kernel field.** `exposeTools` returns a `finalize` on `tools.exposed`, so marks follow
   plugin generations, are explainable (`ops explain tools.exposed`) and need no kernel change. Input schemas are the
   `Schema.toJsonSchemaDocument` documents `mao ops describe` prints (byte-identical, tested). MCP requires an object
   schema: an input that accepts `{}` but is not described as an object (`Schema.Struct({})`) is served as
   `{ type: 'object', properties: {} }`; other non-object inputs and streaming operations are not tools.
2. **Same participants, guards and approvals.** The server never bypasses the kernel: stdio callers run as
   `{ kind: 'mcp', id: 'mcp:<client name>', onBehalfOf: <installation participant> }`, HTTP callers as their bearer
   token's participant. An `Ask` verdict becomes an MCP elicitation when the client supports it (an accepted answer
   re-runs the call with an `ApprovalGrant` for that exact input); otherwise the call returns `isError` with the reason
   and what to do. Denials, invalid input and operation failures are tool errors with the encoded `WireError`.
3. **The MCP server follows generations.** Tools and resources are re-synced on every `kernel.generations` change; added
   ones emit `tools/list_changed`, removed ones disappear from lists (`EnabledWhen`) and answer "not found".
4. **Client connections outlive generations.** `mcpPlugin`'s `operations` and `version` are getters over the tool lists
   its setup learned; connections are leased per generation from a pool that closes a server only when no generation
   holds it, so `Kernel.refresh` (added to the kernel for this) re-registers tools without restarting server processes
   (make-before-break). `tools/list_changed` from a server re-lists and refreshes the kernel from a fiber that reaches
   it through `KernelHandle.ready`.
5. **Own stdio transport.** Effect's `McpClient.stdio` drops server notifications; `stdio-transport.ts` is the same
   newline-delimited JSON-RPC transport but keeps them (and answers `ping`), so list changes and resource updates reach
   the harness. Configured `subscribe` URIs are subscribed after connecting.
6. **Fast path.** The runtime imports `@maocode/mcp/plugin` (~3–12 ms on this M-series Mac, `node` import timing); the
   client modules load only when a server is configured, and the server modules (~140 ms) only for `mao mcp serve` or
   an enabled HTTP endpoint.

## Events and automations

`events.watch` is the trigger seam: every MCP notification is an event `{ seq, at, source: 'mcp:<server>', type:
'notifications/…', subject: <uri or null>, data }`, and any plugin can `events.publish`. The hub outlives generations
and retains the last `retainEvents` events, so a watch passing `after` resumes gap-free across reloads.
[`@maocode/triggers`](../triggers/README.md)' `event` source subscribes with a filter (e.g.
`{ sources: ['mcp:github'], types: ['notifications/resources/updated'] }`) and owns dedup and loop protection (plan 14
D16/D17): `mao wake <thread> on event mcp:github --event notifications/resources/updated`. The hub's sequence restarts
with the process, so that source is live-only.

## Tests

1. [test/server.test.ts](test/server.test.ts) (in-process, `McpTest`): `tools/list` serves marked operations with the
   `ops describe` input schema; `tools/call` runs as the MCP caller, an `Ask` guard returns the approval hint; resource
   subscribe gets `resources/updated` when the watch emits; a reload adds a tool with `tools/list_changed`, removing it
   hides it and the call answers not found.
2. [test/client.system.test.ts](test/client.system.test.ts) (spawns [fixtures/fake-mcp-server.ts](test/fixtures/fake-mcp-server.ts),
   a real Effect `McpServer` over stdio): tools registered as `mcp.fake.*` operations, `tools/list_changed` re-registration
   after `add_tool`, `resources/updated` as an event, removal; an unstartable server is reported with a hint.
3. [test/http.system.test.ts](test/http.system.test.ts): one installation's HTTP endpoint consumed by another's MCP
   client with the bearer token from a `secret:` reference; the token's participant runs the call; missing or unknown
   tokens get 401.
4. CLI: `apps/cli/test/mcp.test.ts` (`mao tools`, `mao tool`, `mao mcp add/list/refresh/remove`) and
   `apps/cli/test/mcp.system.test.ts` (an MCP client spawns `mao mcp serve`, creates and lists a thread).

## Open

1. **Agents read `tools.list` through a deferred catalog**: agent-loop's `deferredTools` (`@exposed`, `mcp.*`) behind
   `tools.search` (see the agent-loop README, "Tool discovery").
2. **Web palette** action per exposed tool (golden rule 3) is not built; it should read `tools.list` like the CLI.
3. **CLI completions** for `mao tool` complete every operation id, not only exposed ones, and do not complete argument
   keys; both need a runtime boot that `__complete` avoids today.
4. **Elicitation approve path is untested**: `McpTest` and the client here refuse server-to-client requests. The deny
   path (hint) is tested.
5. **HTTP client notifications**: Effect's HTTP client transport has no GET/`subscriptions/listen` stream, so remote HTTP
   servers' `list_changed` is picked up only by `mcp.servers.refresh`.
6. **Resources are per server, not per caller**: a watched resource's `resources/updated` comes from one stream run as the
   server's caller (the inbox resource notifies on the serving participant's changes); reads run as the caller.
   Resource templates (parameterized subscriptions), prompts, `completion/complete` and `2026-07-28` input-required
   (MRTR) approvals are not served.
7. **Remote resources and prompts** of client servers are not operations yet (`mcp.<server>.resources.read` would be
   cheap: `McpClient.readResource`).
8. OAuth for remote MCP servers (`mao mcp login`) is deferred (plan 13).
