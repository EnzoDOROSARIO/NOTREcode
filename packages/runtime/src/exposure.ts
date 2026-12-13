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
  // Public discovery (discovery built-in, off by default): signed opt-in entries and peer search; peers call discovery.peerSearch.
  'discovery.publish',
  'discovery.list',
  'discovery.search',
  'discovery.revoke',
  // A paired phone sees itself and can revoke itself; listing or revoking other devices stays @admin.
  'devices.self',
  // Which resources peers shared with this participant.
  'capabilities.list',
  // The shared threads this installation already cached: resource id, title, owner and fetch time, read from the local
  // cache so a status or a picker names them with the owner unreachable. Titles the caller already holds a grant for;
  // messages still come from `messages.list`, which asks the owner.
  'federation.remoteThreads.cached',
  // Paired clients discover eligible targets and send or manage their own drops; the plugin enforces row and thread access.
  'drop.targets',
  'drop.send',
  'drop.list',
  'drop.watch',
  'drop.open',
  'drop.decline',
  'drop.revoke',
  'drop.keys.register',
  'drop.keys.get',
]

/**
 * Operations that change which code runs: installing, enabling, configuring or reverting plugins. A plugin runs
 * with the installation's authority, so a client token gets these only when `server.expose` lists `@admin`.
 */
const listedAdmin: ReadonlyArray<string> = [
  // Pairing reads the current browser tab and can dispatch actions. None of these belong to a default or guest token.
  'webmcp.tab',
  'webmcp.pairings',
  'page.tools',
  'page.call',
  // A terminal pairing reads a person’s screen and drives their composer: never a default, @ui or guest credential.
  'tui.pair',
  'tui.tools',
  'tui.call',
  // Exporting the whole configuration hands out every setting, secret references and share strings included: it is the
  // same decision as importing one. Signing a capability lets a peer act as this installation on a resource, and accepting
  // one lets it act here; neither was in a group, so a server that serves `@default` refused them while a local run worked.
  'capabilities.grant',
  'capabilities.accept',
  // Provisioning starts a machine that bills by the hour with the owner's provider credentials, and releasing it destroys
  // that machine and everything on it. Forking copies a ready machine into up to 16 more billed ones. All are money and
  // machine time: owner only, like the local process controls below.
  'compute.provision',
  'compute.release',
  'compute.fork',
  // Running a command on a machine, local or not: `fleet.run` starts `/bin/sh -c` in a caller-chosen workspace, and
  // `tests.run` spawns the project's test command the same way. Both are the decision `checks.run` is, so owner only.
  'fleet.run',
  'tests.run',
  // Enrolling a worker mints the token that machine joins with, and every workspace snapshot it is then handed: issuing
  // an identity is the same owner decision as `devices.pair`, below.
  'fleet.enroll',
  // The Fleet panel's name, weight, pause and note: they decide where every run is placed, an owner decision like
  // enrolling. Forgetting a host revokes the tokens it would rejoin with.
  'fleet.hostSet',
  'fleet.hostForget',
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
  // Who may reach this installation: pairing a device grants access, confirming its match code admits it, listing
  // reveals every device, revoking ends access. `devices.self` stays @default: a paired device sees itself.
  'devices.pair',
  'devices.list',
  'devices.confirm',
  'devices.revoke',
  'relay.status',
  // Pairing this installation into another one makes it that installation's device and hands its operations a paired
  // peer's reach: the same decision as `devices.pair`, seen from the side joining rather than the side admitting.
  'relay.pair',
  // Minting a browser login, listing and revoking browser sessions, and the servers this installation signs into: @admin.
  'web.servers',
  'web.open',
  // Calling a paired server with the token kept for it, and starting a thread there: the same reach as `web.open`.
  'web.serverInvoke',
  'web.serverStart',
  // The paired servers' turn steps, read with those same tokens: the reach of `web.serverInvoke`.
  'web.serverTurns',
  // Pairing another machine (the Runs on menu's Add a machine…): a health read, then a code redeemed into a stored token.
  'servers.check',
  'servers.add',
  // The machines it offers (a tailnet's peer names and addresses): the same reach as pairing them.
  'servers.suggest',
  // The same family through the pairing protocol: an offer mints a device grant, the requests/decide pair is the owner
  // admitting a helper, and `pairing.accept` — like `relay.pair` — decides that this machine joins a link, so it is the
  // owner's too: a `@tools` token must not join this installation to someone else's.
  'pairing.offer',
  'pairing.requests',
  'pairing.decide',
  'pairing.accept',
  // Who is connected, from which address and host, and which threads they touch: @admin (rule 11).
  'server.clients',
  'server.activity',
  'server.history',
  // Ending a connection or revoking the paired device behind it: owner decisions like devices.revoke.
  'clients.disconnect',
  'clients.revoke',
  // Naming the caller's own session: @admin with the reads that show the name.
  'clients.rename',
  // Portal audit names other viewers' connections and refusals: @admin, like every read of other people's sessions.
  'portals.audit',
  // A public URL puts this server on the internet: starting and stopping it is the owner's decision, and the status
  // names who started it. Guests arriving through it never reach these.
  'tunnel.status',
  'tunnel.start',
  'tunnel.stop',
  // Secret sharing: which machine may read which key, approving and revoking that, the audit of every read, and running
  // a program with a shared key are the owner's decisions. `secrets.share.*` is in no group: only the federation
  // allowlist reaches it.
  'secrets.grants.list',
  'secrets.grants.propose',
  'secrets.grants.approve',
  'secrets.grants.revoke',
  'secrets.audit',
  'secrets.machines',
  'secrets.run',
  // The installation's drop audit reveals other participants' activity; only an owner token may read it.
  'drop.audit',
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
  // The Fleet panel lists the machines and their state (a read).
  'fleet.hosts',
  // Add a machine lists the tailnet's computers that could join (a read).
  'fleet.candidates',
  // What this installation is: a full client names it, a `@default`-only token does not.
  'installation.info',
  // Which notrecode this is (Settings › General's About): the version and the commit a bug report names.
  'tools.list',
  'tools.search',
  // What one channel lists as tools now (the WebMCP page registers its panel actions from it): a read of the same list.
  'tools.surface',
  // D43: copy a kept link again, and reset it (which ends the old link's sessions): the same managers' header action.
  // Secret import writes the installation's secret store; a paired @default client or a guest cannot call it.
  'drop.accept',
  // Portals (portals built-in, off by default): the thread header's Portals panel lists a thread's portals, opens one in
  // a browser through the gateway, and mints the link another installation attaches with. Opening, closing and extending
  // need the thread's `manage` right, which the plugin itself checks; `portals.connect` and the audit are not here.
  'portals.open',
  'portals.list',
  'portals.close',
  'portals.extend',
  'portals.ticket',
  'portals.link',
  // WebMCP: whether this page's origin registers tools (plugins/webmcp).
  'webmcp.page',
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
const listedGuest: ReadonlyArray<string> = [
  // A thread's portals: the panel lists them, and a ticket opens one in the guest's browser through the gateway (the
  // portal's own read check decides). Opening, closing, extending, auditing and link minting stay with a full client.
  'portals.list',
  'portals.ticket',
  // An invited participant can send within the invited thread, read its own drops and manage its own public key.
  'drop.send',
  'drop.list',
  'drop.watch',
  'drop.open',
  'drop.keys.register',
  'drop.keys.get',
]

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
