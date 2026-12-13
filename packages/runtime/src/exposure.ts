import type { AnyOperation, Audience } from '@notrecode/kernel/operation'
import { defaultExposure } from './config.ts'

/**
 * The operations a UI or CLI client needs. Internal (`runs.drive`, `runs.body`), boot-only (`runs.recover`) and
 * plugin-to-plugin (`usage.record`) operations stay local; add them to `server.expose` to serve them anyway.
 */
const listedDefault: ReadonlyArray<string> = [
  // Observe › Usage › Requests: the model-call log (models, projects, thread ids, timing), the same rows usage.report totals.
  'usage.requests',
  // Observe › Usage › Overview: every chart of one window in one read.
  'usage.dashboard',
  // Observe › Usage › Tools: calls, failures and p50/p95 per operation from the stored spans: ids and counts, never a payload.
  'analytics.operations',
  'decisions.recent',
  // The run inspector (tracing plugin) and background failures (health). `traces.list` and `traces.get` are @admin:
  // a stored span carries tool inputs, paths and payloads, so it is not a default client read (rule 11).
  'runs.inspect',
  'health.list',
  'health.dismiss',
]

/**
 * Operations that change which code runs: installing, enabling, configuring or reverting plugins. A plugin runs
 * with the installation's authority, so a client token gets these only when `server.expose` lists `@admin`.
 */
const listedAdmin: ReadonlyArray<string> = [
  // A stored trace holds the spans of a run: tool inputs, paths and payloads. Rule 11 keeps traces and run inspection
  // on @admin, and the Traces page asks as the owner.
  'traces.list',
  'traces.get',
  // The event bus carries every plugin's payloads across threads (parked landings, trigger fires, MCP notifications): the
  // owner's view, not a thread client's. `events.publish` stays in no group.
  'events.recent',
  'events.watch',
  // An MCP server is code this installation loads (like a pack install); removing a trigger ends work it would start.
  // Refreshing one reconnects it, which respawns a stdio server: the same decision as adding it. Removing one (Settings ›
  // MCP servers) unregisters its tools from the agent's registry.
  'mcp.servers.add',
  'mcp.servers.refresh',
  'mcp.servers.remove',
  // Switching a server off or on (its configuration kept) is the same owner decision as adding or removing it.
  'mcp.servers.disable',
  'mcp.servers.enable',
  // The Edit form reads one server's stored configuration: its command, URL, headers and env, credentials shown as
  // `secret:` references. The owner's setup like adding it, so never a guest read beside `mcp.servers.list`.
  'mcp.servers.config',
  // Signing in to a remote server stores its tokens as this installation's secrets: an owner decision like adding it.
  'mcp.servers.login',
  'mcp.servers.loginComplete',
  'mcp.servers.logout',
  // Team space (rule 11): a roster names every teammate's installation key and url, and the threads they see; a commit
  // link maps a public commit to a thread. Everything a person runs at the CLI, none of it for a paired device.
  // `team.peer.*` is deliberately absent: only the federation allowlist reaches it.
  // Chat bridge (`chatBridge.*`, `notre chat-bridge`): a mirror posts a thread's messages to a chat channel other people read, and its status names the
  // configured server and channel. Owner decisions, like the team roster.
  'chatBridge.bind',
  'chatBridge.bindings',
  'chatBridge.unbind',
  'chatBridge.status',
  'chatBridge.route',
  'chatBridge.move',
  'chatBridge.pause',
  'chatBridge.resume',
  'chatBridge.thread',
  'chatBridge.catchUp',
  'chatBridge.takeover',
  // Which channels the bot listens in, and what the bot can see in its servers: channel and server names of other people's spaces.
  'chatBridge.channels.list',
  'chatBridge.channels.available',
  'chatBridge.channels.add',
  'chatBridge.channels.remove',
  'chatBridge.channels.set',
  // Links posted in a links channel and their verdicts: what the owner braindumped, with reasons.
  'chatBridge.links.list',
  'chatBridge.links.verdict',
]

export const adminExposure = '@admin'

/**
 * What a full interactive client (the web app, the TUI) needs beyond `@default`: running and steering agent turns,
 * following their events, choosing an agent or model, searching threads and listing the exposed tools.
 */
const listedUi: ReadonlyArray<string> = [
  // Which notrecode this is (Settings › General's About): the version and the commit a bug report names.
  'tools.list',
  'tools.search',
  // What one channel lists as tools now (the WebMCP page registers its panel actions from it): a read of the same list.
  'tools.surface',
  // Settings › MCP servers and Settings › Improve: the configured servers with their state, and the open proposals.
  // Adding, refreshing, reviewing, applying and dismissing stay @admin.
  'mcp.servers.list',
  // The thread's meter line: turns, steps, tokens, cache hit and cost in one read, and its Token usage popover's split.
  'usage.thread',
  // The meter line's Thread statistics popover: model time, tool time, time to first token, output speed.
  'usage.threadTiming',
  // The thread header's model list: every account, model and effort the thread ran on, with its span and turns.
  'usage.threadRoutes',
]

export const uiExposure = '@ui'

/**
 * What a guest invited into one thread may call, and the most its credential can ever reach whatever the server
 * exposes: the transport refuses anything outside this list with the unexposed refusal. It is a subset of `@default` and
 * `@ui` by design, so a guest is never the only route to an operation and never reaches `@admin`, configuration, the
 * invite family or credentials. Adding a read here is a permission change: name the caller, and add it to
 * `guest-exposure.test.ts` in its own commit.
 */
const listedGuest: ReadonlyArray<string> = []

export const guestExposure = '@guest'

/**
 * Every operation `tools.list` offers in the current generation (agent tool, MCP tool, `notre` command), so a palette can
 * run each one. Resolved per generation by the server, not here; operations in the `admin` audience still need `@admin`.
 */
export const toolsExposure = '@tools'

interface Group {
  readonly audience: Audience
  readonly listed: ReadonlyArray<string>
}

const groups = new Map<string, Group>([
  [defaultExposure, { audience: 'default', listed: listedDefault }],
  [adminExposure, { audience: 'admin', listed: listedAdmin }],
  [uiExposure, { audience: 'ui', listed: listedUi }],
  // A guest credential carries this set as its ceiling: the server's exposure and the credential's ceiling both have to
  // name an operation, which is why a widened `server.expose` never widens a guest.
  [guestExposure, { audience: 'guest', listed: listedGuest }],
])

const expandEntry = (entry: string, operations: ReadonlyArray<AnyOperation>): ReadonlyArray<string> => {
  // `@tools` has no static ids: what it stands for depends on the kernel generation. The server profile resolves it
  // through `tools.ids` (`server.ts`); a paired device asking for it gets the same resolution through the relay plugin
  // (`plugins/relay/src/plugin.ts`). Expanding it to nothing here is the answer for every other caller.
  if (entry === toolsExposure) return []
  const group = groups.get(entry)
  if (group === undefined) return [entry]
  return [...group.listed, ...operations.filter(operation => operation.exposure?.includes(group.audience) === true).map(operation => operation.id)]
}

/**
 * `server.expose` with its groups expanded over the loaded operations (each declares its audiences in `exposure`), in
 * list order, deduplicated. Entry points that bind the transport use this, once per kernel generation.
 */
export const exposureOf = (options: { readonly expose: ReadonlyArray<string>; readonly operations: ReadonlyArray<AnyOperation> }): ReadonlyArray<string> => [
  ...new Set(options.expose.flatMap(entry => expandEntry(entry, options.operations))),
]
