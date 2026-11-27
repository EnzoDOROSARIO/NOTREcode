/**
 * The command table: every `mao` command, what it calls and what `--json` prints. Help text, slash commands in the REPL,
 * shell completion (`mao __complete`), `mao guide commands` and the invariant tests all read this one list, so they
 * cannot disagree. Plain data: importing it costs nothing at startup.
 */

/** What a command calls. A command that changes or reads domain state names its operations; anything else is a documented local action. */
export type CommandTarget =
  | { readonly kind: 'operations'; readonly operations: ReadonlyArray<string> }
  /** `ops run` / `ops watch`: whichever operation the caller names. */
  | { readonly kind: 'any-operation' }
  | { readonly kind: 'local'; readonly action: string }

/**
 * Live candidates for the first positional argument, resolved by `mao __complete`. `{ list }`: the ids an exposed list
 * operation returns (generated commands).
 */
export type ArgumentCompletion = 'operation' | 'thread' | 'run' | 'agent' | 'shell' | 'chapter' | 'group' | { readonly list: string; readonly rows?: string }

export interface CommandEntry {
  /** Words after `mao`, space-separated (`threads list`). The root command is the empty path. */
  readonly path: string
  readonly summary: string
  readonly target: CommandTarget
  /** What stdout holds with `--json` (shape only; `mao ops describe <id>` has the exact schema). */
  readonly json: string
  readonly complete?: ArgumentCompletion
  /** Parsed but never listed (help, completion, guide). */
  readonly hidden?: boolean
  /** Long-running or process-owning commands cannot run as a REPL slash command. */
  readonly repl?: false
  /**
   * Exposed operations this hand-written command stands in for at another path, so no `mao <group> <verb>` is generated
   * for them (`wake` replaces `wake.me`). A hand-written command at the generated path overrides it without this.
   */
  readonly replaces?: ReadonlyArray<string>
  /** Generated from an exposed operation (`exposed/plan.ts`), never written in this file. */
  readonly generated?: true
  /**
   * How this command reaches another installation, or why it cannot leave this process. A command that calls operations
   * without a field is a known gap, listed in `apps/cli/test/remote-coverage.test.ts`.
   */
  readonly remote?:
    | /** `--url`: it calls a server that runs elsewhere for good (`mao fleet enroll`). */
      { readonly via: 'url' }
    /** Takes `--remote` / `--remote-url` like generated commands: this local command can make its calls on the server. */
    | { readonly via: 'remote' }
    /** Stays in this process, for this reason (a boot-time-only action, this machine's own identity, …). */
    | { readonly localOnly: string }
}

const ops = (...operations: ReadonlyArray<string>): CommandTarget => ({ kind: 'operations', operations })
const local = (action: string): CommandTarget => ({ kind: 'local', action })

/** Group nodes have no handler of their own (except `ops`, whose bare form lists the registry). */
export const commandGroups: Readonly<Record<string, string>> = {
  threads: 'Threads and their messages.',
  'threads remote': 'Threads another installation shared with a participant whose key lives here.',
  agents: 'Agents: the configured presets with their model, approval mode and tools.',
  models: 'Language models the installed providers offer.',
  runs: 'Durable runs: list, inspect, watch, approve, reject, cancel, pause, resume, retry.',
  server: 'The shared terminal server: one daemon per home, build and secret set, hosting one runtime per project. It starts on demand.',
  triggers: 'Triggers: what wakes an agent or starts work (timers, runs, threads, processes, tests, events, webhooks, polls, scripts, PRs) and why each fired.',
  review: 'Review gates: agent work held for your decision (diff, commands, summary); accept, request changes with line comments, or reject.',
  envelopes: 'Approval envelopes: approve a scope once for a thread or run; asking calls inside it run, the rest still ask.',
  plugins: 'Plugins: list, inspect, install (directory, git, npm), update, sync, remove, enable, disable, configure; hot plugin versions.',
  packs: 'Packs: plugins and config presets, agents, skills, triggers, MCP servers and prompts installed (and removed) in one step; Claude Code plugins too.',
  skills: 'Skills: SKILL.md folders installed by packs or kept in the project (.agents/skills), read on demand.',
  workspaces: "One JJ workspace per thread: create, inspect, snapshot, integrate a thread's work onto its base, remove.",
  memory: 'Durable notes and ranked search.',
  drafts: 'Shared drafts: several people and agents co-edit one document with a CRDT, with a resumable live feed.',
  drop: 'Drop: send one text, file or sealed secret to a paired device, a person in a thread or another installation.',
  spaces:
    'Spaces: a titled tree of Markdown pages a thread, a project or the team shares; people and agents edit a page at the same time, with a history and a rewind.',
  'spaces page': 'The pages of a space: create, read, write, append, patch, move, rename, remove, history, restore.',
  invites: 'Invitations into a thread: a browser link for one person or anyone, as a viewer or a member; list who joined and revoke access.',
  layout: "The web panel layout: this device's arrangement, reset to the default, named presets.",
  ui: 'The UI plugins contribute: panel kinds and slot items, with their order and where their code loads from.',
  budgets:
    'Budgets: limits on cost, tokens, calls, wall time or subscription quota per installation, project, thread, agent, participant, trigger or run tree.',
  config: 'Settings: what differs from the defaults and where each value comes from; set, unset, search, export, import, edit.',
  secrets:
    'Stored keys: put a pasted credential on this machine behind a backend (OS keyring, plain 0600 file, a vault), delete one, and see every store with the one command that makes it usable.',
  servers: 'Servers this CLI can reach: pair a remote `mao serve` with a one-time code so `--server <name>` sends its calls there with that server’s token.',
  checkpoints: 'Rewind points taken at every agent turn start: list them, see what changed, rewind files and conversation.',
  portals: 'A thread’s local dev server, opened to the people who may read the thread: list, open, close, extend, link, ticket, attach.',
  processes: 'Long-running processes (dev servers, watchers) under a supervisor that survives restarts.',
  code: 'Code intelligence: language-server diagnostics.',
  mcp: 'MCP: serve the exposed tools to MCP clients, and use MCP servers as operations.',
  tools: 'Tools exposed to agents and MCP clients: list, search, describe or call one.',
  page: 'An open maocode web page: list and call the WebMCP tools it registered, through the Chrome DevTools protocol.',
  fleet: "This installation's fleet coordinator (`mao config set fleet.enabled true`, hosted by `mao serve`).",
  worker: 'Fleet workers: dial out to a coordinator and serve its work.',
  compute: 'On-demand workers (fleet.compute): provision a machine with a provider (local, ssh, docker), list, show, release.',
  tests: 'Run test files through the fleet: planned here or sharded across workers.',
  federation: 'Share individual threads with another installation (`mao config set federation.enabled true`).',
  discovery: 'Public discovery over federation: opt-in signed entries for agents, skills, packs and compute offers; search peers.',
  devices: 'Phones and other devices paired through the relay: list them, confirm one by its match code, revoke one.',
  relay: 'The end-to-end encrypted relay this installation is reachable through.',
  artifacts: 'Stored files and images: attachments, tool screenshots; put, get, list, remove and prune them.',
  watchtower: 'Watch related harnesses (t3code, OpenCode, DSH, pi, Claude Code, Codex, dshfiles) and keep the comparison current.',
  sessions: 'Search archive of Claude Code, Codex, opencode and pi sessions and maocode threads: local, read only, redacted.',
  lkg: 'Last known good build: a pinned, health-gated copy of the CLI that `mao-lkg` runs when the main build is broken.',
  compositions: 'Compositions: how operations compose, as versioned data; history, diff, rollback, proposals a person approves, building blocks.',
  hooks: 'Claude Code / Codex hooks (hooks.json, .claude/settings.json) running as contributions: list, approve, revoke, history.',
  backup: 'Back up the whole installation to one archive (database, config, plugins, lockfile, trust) and restore it into this or a fresh home.',
  traces: 'Traces the tracing plugin kept locally: list them, open one as a span tree; `mao traces list --run-id <run>` joins them with a run.',
  health: 'Background failures that would otherwise only be logged, each with a recovery hint; dismiss one once fixed.',
}

const turnOperations = [
  'threads.create',
  'threads.get',
  'threads.list',
  'messages.send',
  'agent.run',
  'agent.events',
  'runs.watch',
  'runs.get',
  'runs.approve',
  'runs.reject',
]

export const commandTable: ReadonlyArray<CommandEntry> = [
  {
    path: '',
    summary: 'On a terminal: the interactive REPL. With -p/--print: one headless turn (prompt from the argument or stdin). Otherwise: this help.',
    target: ops(...turnOperations, 'runs.cancel', 'usage.report', 'approvals.setMode', 'agent.interrupt'),
    json: '-p --output-format json: {type:"result", subtype, is_error, result, session_id, threadId, runId, state, num_turns, usage, total_cost_usd, duration_ms, structured_output?}; stream-json: JSONL events (`mao guide headless`)',
    repl: false,
    remote: { localOnly: "the REPL and a headless turn drive this machine's own agent loop" },
  },
  {
    path: 'repl',
    summary: 'Open the interactive REPL even when stdin is not a terminal (line mode).',
    target: ops(...turnOperations, 'agent.interrupt', 'context.compact', 'agents.list', 'models.list', 'runtime.info'),
    json: 'not applicable (interactive)',
    repl: false,
    remote: { localOnly: "the REPL is this machine's editor over its own runtime" },
  },
  {
    path: 'tui',
    summary:
      'The full-screen terminal UI: threads, the timeline, approvals, the palette of every exposed operation. `cli.defaultInterface: tui` makes bare `mao` open it.',
    target: local('Full-screen terminal UI over the kernel operations'),
    json: 'not applicable (interactive)',
    repl: false,
  },
  {
    path: 'status',
    summary: 'What the runtime booted: profile, home, participant, project, database, plugins, approvals, trust, inbox counts, context variables.',
    target: ops('runtime.info', 'inbox.counts'),
    replaces: ['runtime.info'],
    json: 'RuntimeInfo & {inbox: InboxCounts|null}: {profile, home, project, participant, sqlite, plugins, approvals, trust, bootMillis, server, inbox}',
    remote: { via: 'remote' },
  },
  {
    path: 'ops',
    summary: 'List the operations the CLI can call (same as `ops list`).',
    target: local('registry listing (contracts only, no runtime boot)'),
    json: '[{id, kind, description}]',
  },
  {
    path: 'ops list',
    summary: 'List operation contracts; filter by kind.',
    target: local('registry listing (contracts only, no runtime boot)'),
    json: '[{id, kind, description}]',
  },
  {
    path: 'ops describe',
    summary: 'One operation: kind, version, description and the JSON Schema of its input, output and error.',
    target: local('registry + Schema.toJsonSchemaDocument'),
    json: '{id, kind, version, description, streaming, resumable, input, output, error}',
    complete: 'operation',
  },
  {
    path: 'ops run',
    summary: 'Invoke a unary operation with JSON input (argument, --input, or `-` for stdin) and print its encoded output.',
    target: { kind: 'any-operation' },
    json: "the operation's encoded output",
    complete: 'operation',
    remote: { via: 'remote' },
  },
  {
    path: 'ops watch',
    summary: 'Follow a streaming operation, one JSON element per line.',
    target: { kind: 'any-operation' },
    json: "JSONL: the operation's encoded elements",
    complete: 'operation',
    repl: false,
    remote: { via: 'remote' },
  },
  {
    path: 'ops explain',
    summary: 'The plan an operation resolves to: winning implementation, shadowed ones, guards and decorators in order, and why.',
    target: ops('operations.explain'),
    json: 'PlanExplanation: {operationId, generation, planHash, direct, steps[], impl{winner, shadowed[]}, skipped[]}',
    complete: 'operation',
    remote: { via: 'remote' },
  },
  {
    path: 'ops exposed',
    summary:
      'The exposed operations `mao` turns into `<group> <verb>` commands, from the cached manifest; --refresh boots the runtime and rewrites it (after editing a plugin in a checkout).',
    target: ops('tools.list'),
    json: '{file, fresh, commands: [{path, operation, destructive, flags}], overridden: [{operation, by}]}',
    remote: { localOnly: 'lists the commands this CLI generates from its own cached manifest' },
  },
  {
    // Not generated: a message line joins its parts with a marker per part kind (`[tool fs_read]`), which no `render`
    // template expresses; the handler takes `--remote` instead.
    path: 'threads messages',
    summary: "One page of a thread's messages, oldest first (--order desc: newest first); --cursor is the previous page's `next`.",
    target: ops('messages.list'),
    replaces: ['messages.list'],
    json: '{messages: Message[], next: number|null}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'threads send',
    summary: 'Post a message to a thread as you without starting a turn (- reads the text from stdin).',
    target: ops('messages.send'),
    replaces: ['messages.send'],
    json: 'Message',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'threads tail',
    summary: 'Follow a thread: the messages after --cursor, then each new one as it is posted, until Ctrl-C.',
    target: ops('threads.get', 'messages.watch'),
    json: 'JSONL: Message (its seq is the --cursor to resume from)',
    complete: 'thread',
    repl: false,
    remote: { via: 'remote' },
  },
  {
    path: 'threads steer',
    summary: "Post a message the thread's running turn reads at its next model call, or with --now at once, interrupting the step in flight (- reads stdin).",
    target: ops('threads.get', 'runs.list', 'agent.steer'),
    json: "{runId, messageSeq, messageId, mode: 'next-step'|'now', delivered: 'next-step'|'new-run'}",
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'threads interrupt',
    summary: "Stop the thread's running turn: a parked or paused one at once, a running one at its next step.",
    target: ops('threads.get', 'runs.list', 'agent.interrupt'),
    json: '{runId, state}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'threads digest',
    summary: 'A compact Markdown digest: participants, one line per turn, tool and file counts, final state, attention (no model call).',
    target: ops('threads.get', 'messages.list', 'runs.list'),
    json: 'ThreadDigest {thread, participants[], turns[], tools[], files[], state{messages, lastSeq, lastAt, lastAuthor, run, unansweredCalls}, attention[], truncated}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'threads new',
    summary: 'Create a thread and print its id.',
    target: ops('threads.create'),
    json: 'Thread',
    replaces: ['threads.create'],
    remote: { via: 'remote' },
  },
  {
    path: 'threads show',
    summary: 'Show one thread and its newest messages (default: $MAO_THREAD_ID).',
    target: ops('threads.get', 'messages.list'),
    replaces: ['threads.get'],
    json: '{thread: Thread, messages: Message[], next: number|null}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'threads import',
    summary: 'Import an export document (file or - for stdin) as a new thread.',
    target: ops('threads.import'),
    json: 'Thread',
    remote: { via: 'remote' },
  },
  {
    path: 'threads remote list',
    summary: 'Remote threads and their current hosts, from the capabilities this installation holds.',
    target: ops('capabilities.list'),
    json: 'HeldCapability[]',
    remote: { via: 'remote' },
  },
  {
    path: 'chat',
    summary: 'Send a message and run one agent turn, streaming its text; asks before tool calls. --remote runs the turn on a server.',
    target: ops(...turnOperations),
    json: 'RunSummary of the settled turn',
    complete: 'thread',
    repl: false,
    remote: { via: 'remote' },
  },
  {
    path: 'runs watch',
    summary: 'Follow a run (or every run) from its journal: lifecycle and activity events.',
    target: ops('runs.watch'),
    json: 'JSONL: RunEvent {cursor, runId, at, event}',
    complete: 'run',
    repl: false,
    remote: { via: 'remote' },
  },
  {
    // A subscription, so it is not a generated command (a tool is a unary call); it prints the same DraftEvent stream.
    path: 'drafts watch',
    summary: 'Follow one shared draft: a snapshot, then one event per co-editing edit, resuming with --after <seq>.',
    target: ops('drafts.watch'),
    json: 'JSONL: DraftEvent {_tag, draft, seq, text, state|update}',
    complete: { list: 'drafts.list', rows: 'drafts' },
    repl: false,
    remote: { via: 'remote' },
  },
  {
    path: 'wake',
    summary:
      'Wake a thread’s agent when something happens: `mao wake <thread> on timer 30m`, `on pr owner/repo#12 --event merged`, `on script ./check.sh`, `on run <id>`, `on thread <id>`, `on process <name>`, `on tests`, `on event mcp:github`, `on poll "<cmd>"`, `on webhook github --secret secret:GH`.',
    target: ops('wake.me'),
    replaces: ['wake.me'],
    json: '{trigger, summary}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'triggers run',
    summary: 'Run every enabled trigger in the foreground (what `mao serve` does) and print each fire.',
    target: ops('triggers.run'),
    json: 'Fire (JSONL)',
    repl: false,
    remote: { localOnly: 'runs the trigger supervisor in this process; a server already runs it under `mao serve`' },
  },
  {
    path: 'usage',
    summary: 'Tokens and cost consumed, grouped by participant, thread or model, over an optional time range.',
    target: ops('usage.report'),
    json: 'UsageReport {groups: UsageGroup[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'usage report',
    summary: 'Tokens and cost consumed, grouped by participant, thread or model, over an optional time range.',
    target: ops('usage.report'),
    json: 'UsageReport {groups: UsageGroup[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'decisions',
    summary: 'The guard verdicts this process recorded: which call was asked, deferred or denied, and by which contribution.',
    target: ops('decisions.recent'),
    json: '{entries: DecisionEntry[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'activity',
    summary:
      'One timeline of what happened recently: runs, guard decisions, traces, background failures, trigger fires, plugin generations and server sessions, newest first, with the kinds that could not be read or that you may not read.',
    target: ops('activity.list'),
    // The one flag the generated command cannot carry: following by cursor (`activity.list` has none of its own).
    replaces: ['activity.list'],
    json: '{entries: ActivityEntry[], kinds: KindReport[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets',
    summary: 'Spent, remaining and forecast per budget and subject, fullest first; held runs and unused overrides.',
    target: ops('budgets.status'),
    json: 'BudgetStatus[]',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets status',
    summary: 'Spent, remaining and forecast per budget and subject, fullest first; held runs and unused overrides.',
    target: ops('budgets.status'),
    json: 'BudgetStatus[]',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets list',
    summary: 'Every budget definition: scope, metric, window, limit, thresholds, config or stored.',
    target: ops('budgets.list'),
    json: 'BudgetEntry[]',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets show',
    summary: 'One budget and its status per subject.',
    target: ops('budgets.get'),
    json: '{entry: BudgetEntry, statuses: BudgetStatus[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets set',
    summary: 'Create a budget, or change one (flags override its current fields); raising a limit resumes the runs it held.',
    target: ops('budgets.get', 'budgets.set'),
    json: '{entry: BudgetEntry, previous: BudgetEntry|null, resumed: string[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets remove',
    summary: 'Delete a stored budget (needs --confirm); its spend history stays.',
    target: ops('budgets.remove'),
    json: '{removed: BudgetEntry}',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets override',
    summary: 'Let one (or --calls n) refused call through a budget, then resume the runs it held.',
    target: ops('budgets.override'),
    json: '{granted, resumed: string[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'budgets resume',
    summary: 'Resume the runs a budget held: paused ones continue, refused ones retry.',
    target: ops('budgets.resume'),
    json: '{resumed: string[], released: string[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'server run',
    summary: 'The shared terminal server daemon: one per home, build and secret set, started on demand by the first terminal.',
    target: local('shared server daemon (long-running): one runtime per project, started on first attach'),
    json: 'nothing on success: it runs until it is idle, its home is gone, or another daemon owns its slot',
    hidden: true,
    repl: false,
  },
  {
    path: 'server status',
    summary:
      'The shared server of this home: pid, build, uptime, whether it drains, and every project it hosts with its sessions, connections, driving runs, generation and pending restart.',
    target: local('reads the slot files and asks the shared server for server.info at its own address'),
    json: '{home, servers: [{pid, build, url, startedAt, uptimeMs, draining, reachable, log, projects: [{project, connections, sessions, driving, generation, pendingRestart, loadedAt, changedConfig, lastUsedAt}]}]}',
    repl: false,
  },
  {
    path: 'server stop',
    summary:
      'Drain the shared server of this home: it takes no new session and exits once idle. --now interrupts the turns it runs, asking first (--yes answers).',
    target: local('drains the running daemon and, with --now, signals only its own pid: SIGTERM, then SIGKILL ten seconds later'),
    json: 'not applicable (prints each daemon it drained or stopped)',
    repl: false,
  },
  {
    path: 'server restart',
    summary: 'Drain the shared server of this home, wait for it to exit, then start one from this shell.',
    target: local('drains the running daemon, waits for its slot to free, and starts a new one'),
    json: 'not applicable (prints the new pid and url)',
    repl: false,
  },
  {
    path: 'server reload',
    summary:
      "Reload one project's runtime from the configuration on disk (default: this project): it waits until that project is idle unless --now, which interrupts its runs (asks first, --yes answers).",
    target: local('asks the shared server to close and boot one project runtime again'),
    json: 'not applicable (prints the project and the pid that reloaded it)',
    repl: false,
  },
  {
    path: 'server unload',
    summary: 'Close one project runtime the shared server hosts; it boots again on the next attach, and the daemon keeps running.',
    target: local('asks the shared server to close one project runtime'),
    json: 'not applicable (prints the project and the pid that unloaded it)',
    repl: false,
  },
  {
    path: 'serve',
    summary:
      'Serve the transport (WebSocket + HTTP) and print its URL and the web login link. With no server.tokens, a loopback or tailnet bind mints the owner token itself; a public bind refuses with the one-line fix.',
    target: local('runtime server profile (long-running)'),
    json: '{url, wsUrl} once bound',
    repl: false,
  },
  {
    path: 'serve install',
    summary:
      'Install `mao serve` as a systemd user unit (a launchd agent on macOS) that runs this binary on the current host and port. --now enables and starts it, --remove disables and deletes it and stops the process supervisor, --dir writes the unit beside you instead of into the service directory. Prints whether linger is on and the one command to turn it on.',
    target: local('writes and (with --now) enables a user-level service unit on this machine'),
    json: 'not applicable (prints the unit path, the ExecStart line, linger and what it enabled or removed)',
    repl: false,
  },
  {
    path: 'plugins revert',
    summary: 'Serve a previous plugin version again.',
    target: ops('plugins.revert'),
    json: 'RevertOutcome',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins list',
    summary: 'Every plugin (built-in, installed, hot) with its status, version, source and what it exposes; a query filters.',
    target: ops('plugins.list'),
    json: 'PluginSummary[] {id, name, description, kind, status, version, source, exposes, calls, permissions, missing, configurable, onboarding, diagnostics}',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins info',
    summary: 'One plugin: config and its JSON Schema, settings per config file, requirements, lock entry, onboarding steps.',
    target: ops('plugins.info'),
    json: 'PluginDetail',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins permissions',
    summary: 'What each plugin may do: trust tier (in-process or isolated), requested, granted and missing permissions.',
    target: ops('plugins.permissions'),
    json: 'PluginPermissions[] {id, kind, tier, requested, granted, missing, note}',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins install',
    summary: 'Install a plugin from a directory, a git URL (#ref, --path) or npm:<package>, lock it and load it now.',
    target: ops('plugins.install'),
    json: 'InstallResult {id, version, lock, files, generation, onboarding}',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins add',
    summary: 'Install a plugin, then walk through its onboarding steps (accounts, keys, settings) on a terminal.',
    target: ops('plugins.install', 'onboarding.status'),
    json: 'InstallResult',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins update',
    summary: 'Fetch installed plugins again from their source (a branch moves, an npm range resolves anew) and load them.',
    target: ops('plugins.update'),
    json: '{id, from, to, changed}[]',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins remove',
    summary: 'Remove an installed plugin: files, lock entry and settings (asks first; --yes skips).',
    target: ops('plugins.remove'),
    json: 'ChangeResult {id, files, generation}',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins enable',
    summary: 'Enable a plugin (installation, or --project) and load it now; missing requirements say how to fix them.',
    target: ops('plugins.enable'),
    json: 'ChangeResult {id, files, generation}',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins disable',
    summary: 'Disable a plugin (installation, or --project) and unload it now.',
    target: ops('plugins.disable'),
    json: 'ChangeResult {id, files, generation}',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins configure',
    summary: "Validate a plugin's config against its Schema, write it (installation, or --project) and reload; --reset restores defaults.",
    target: ops('plugins.configure'),
    json: 'ChangeResult & {config}',
    remote: { via: 'remote' },
  },
  {
    path: 'plugins onboarding',
    summary: "One plugin's onboarding steps and whether each is done.",
    target: ops('onboarding.status'),
    replaces: ['onboarding.status'],
    json: 'OnboardingReport {complete, steps}',
    remote: { via: 'remote' },
  },
  {
    path: 'packs preview',
    summary: 'What installing or updating a pack (name, .json, directory, Claude Code plugin or marketplace, git URL) would add, change, remove or skip.',
    target: ops('packs.preview'),
    json: 'PackPlan {pack, origin, installed, items: [{kind, id, action, detail, operation, reason}], unmapped, warnings}',
    remote: { via: 'remote' },
  },
  {
    path: 'packs install',
    summary:
      'Install a pack (name, .json, directory, Claude Code plugin or marketplace, git URL): shows the preview, then applies each item through its operation.',
    target: ops('packs.preview', 'packs.install'),
    json: 'PackApplyResult {pack, installed, enabled, configured, items, unmapped, files, generation, record}',
    remote: { via: 'remote' },
  },
  {
    path: 'packs update',
    summary: 'Bring an installed pack to its new version (from where it was installed, or --from): shows the diff, then applies it.',
    target: ops('packs.preview', 'packs.update'),
    json: 'PackApplyResult {pack, installed, enabled, configured, items, unmapped, files, generation, record}',
    remote: { via: 'remote' },
  },
  {
    path: 'packs export',
    summary: 'The current setup as a pack document (schema 2: plugins, agents, skills, triggers, MCP servers, prompts), to stdout or --save.',
    target: ops('packs.export'),
    json: 'PackDocument {format, schema, name, description, plugins, agents, skills, triggers, mcpServers, prompts}',
    remote: { via: 'remote' },
  },
  {
    path: 'skills show',
    summary: "One skill's instructions (its SKILL.md body) and files.",
    target: ops('skills.get'),
    replaces: ['skills.get'],
    json: 'SkillDetail {name, description, origin, path, files, pack, instructions, contents}',
    remote: { via: 'remote' },
  },
  {
    path: 'setup',
    summary:
      "Guided setup: trust, a model account, a first thread and each plugin's onboarding; --json (or a pipe) prints the steps; --web serves the profile builder to pick, review and apply plugins and settings.",
    target: ops('onboarding.status'),
    json: 'OnboardingReport {complete, steps: [{plugin, id, title, status, optional, hint, command, action}]}',
    remote: { localOnly: "writes this machine's home" },
  },
  {
    path: 'workspaces create',
    summary: "Create the thread's JJ workspace beside the project, branched from --base (default: main).",
    target: ops('workspaces.create'),
    json: 'Workspace {thread, project, name, path, base, createdAt}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'workspaces recipe',
    summary: "A thread workspace's recipe: slot, ports, environment and copied files; without a thread, a preview for this project.",
    target: ops('workspaces.recipe'),
    json: 'WorkspaceRecipeView {thread, project, workspace, slot, source, setup, copy, ports, environment, files, applied}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'trust',
    summary: 'Trust this project so its .maocode/ config, plugins and hooks load: shows what would load and asks once (--yes skips).',
    target: ops('trust.status', 'trust.grant'),
    json: 'TrustReport {project, status, source, fingerprint, trustedFingerprint, reaskOnChange, loads, hint}',
    remote: { via: 'remote' },
  },
  {
    path: 'secrets',
    summary: 'The secret references this installation has: each alias, whether it is set and where it is used; store or delete one beside it.',
    target: ops('secrets.list'),
    json: 'SecretsReport {secrets[] {alias, variable, state, store, uses[]}, problems[]}',
    remote: { localOnly: "lists this machine's configuration and stores; `mao secrets set --remote` stores a key on a server" },
  },
  {
    path: 'servers add',
    summary:
      'Pair a remote `mao serve`: redeem the one-time code from its `mao web login` for a token stored through the secret store, recorded in web-app.servers.',
    target: local('redeem a server pairing code and store its token as a secret'),
    json: '{name, url, reference} (never the token)',
  },
  {
    path: 'servers list',
    summary: 'The servers `--server <name>` can reach, with their addresses; never their tokens.',
    target: local('list the paired servers in web-app.servers'),
    json: '{servers: [{name, url}]}',
  },
  {
    path: 'servers remove',
    summary: 'Forget a paired server and delete the secret its token lived in; asks first, or takes --yes.',
    target: local('forget a paired server and delete its stored token'),
    json: '{name, removed: true}',
  },
  {
    path: 'secrets set',
    summary: 'Store a pasted key on this machine: the value comes from a masked prompt or stdin, never a flag; says which store took it and where.',
    target: ops('secrets.set'),
    json: 'SetSecret {alias, reference, store, location}',
    remote: { via: 'remote' },
  },
  {
    path: 'secrets remove',
    summary: 'Delete a stored key from the store that holds it; asks unless --yes (a destructive removal fails closed).',
    target: ops('secrets.remove'),
    json: 'RemoveSecret {alias, store}',
    remote: { via: 'remote' },
  },
  {
    path: 'checkpoints rewind',
    summary: 'Restore the files and fork the conversation at a checkpoint (--files / --conversation for one half); asks unless --yes.',
    target: ops('checkpoints.rewind'),
    json: 'RewindResult {checkpointId, files, conversation}',
    remote: { via: 'remote' },
  },
  {
    path: 'review list',
    summary: 'Reviews waiting for a decision (--all for decided ones, --thread to narrow).',
    target: ops('reviews.list'),
    replaces: ['reviews.list'],
    json: 'ReviewSummary[] {id, runId, threadId, agent, mode, status, round, createdAt, files, comments}',
    remote: { via: 'remote' },
  },
  {
    path: 'review comment',
    summary: 'Comment on file:line of the reviewed diff (--old for a deleted line); it reaches the agent with the next message.',
    target: ops('reviews.comment'),
    replaces: ['reviews.comment'],
    json: 'ReviewComment {id, file, line, side, body, delivered}',
    remote: { via: 'remote' },
  },
  {
    path: 'envelopes list',
    summary: 'Active envelopes (--all for ended ones, --thread to narrow).',
    target: ops('envelopes.list'),
    json: 'Envelope[]',
    remote: { via: 'remote' },
  },
  {
    path: 'portals attach',
    summary: 'Serve a portal on this machine over the owner installation’s relay: http://<id>.portal.localhost:<port>, plus the loopback form.',
    target: ops('portals.attach'),
    json: 'not JSON: it prints the URL once, then streams until interrupted',
    remote: {
      localOnly: "the listener serves this machine's loopback, so running it on a server would serve the wrong machine; the browser it is for runs here",
    },
    repl: false,
  },
  {
    path: 'processes logs',
    summary: "A process's last output lines; -f follows it until the process stops.",
    target: ops('processes.logs', 'processes.follow'),
    json: '{process, text, cursor, truncated}; -f: JSONL ProcessLogEvent',
    remote: { via: 'remote' },
  },
  {
    path: 'logs',
    summary: 'Diagnostic logs: this home’s shared server log (redacted), or a process’s output with a name; -f follows, --level drops lines below one.',
    target: ops('processes.logs', 'processes.follow'),
    json: 'not JSON: it prints the log lines themselves',
    remote: { via: 'remote' },
  },
  {
    path: 'inbox',
    summary: 'What needs you: approvals, failures, mentions, finished runs and notifications, "needs you" first (--all: read ones too).',
    target: ops('inbox.list'),
    replaces: ['inbox.list'],
    json: '{items: AttentionItem[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'drop',
    summary: 'Drop: send one text, file or sealed secret, list or open what arrived; each verb takes `--remote`.',
    target: ops('drop.send'),
    replaces: ['drop.send'],
    json: '{drop: Drop}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    // The bare form sends, so it parses `drop send` under the group's own path; the table names that verb here so the tree
    // and the table agree in both directions.
    path: 'drop send',
    summary: 'The same send, named as a verb (`mao drop send <target> <file>`).',
    target: ops('drop.send', 'drop.targets'),
    replaces: ['drop.send'],
    json: '{drop: Drop}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'drop targets',
    summary: 'Who the caller may drop to, with whether each is online and can take a sealed secret.',
    target: ops('drop.targets'),
    json: '{targets: TargetCandidate[]}',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'drop list',
    summary: 'One page of the caller’s drops, newest first: `--box inbox` (default) or `--box outbox`.',
    target: ops('drop.list'),
    json: '{drops: Drop[]}',
    remote: { via: 'remote' },
  },
  {
    path: 'drop open',
    summary: 'Open one drop addressed to the caller: the text, a file saved with `--save <dir>`, or a secret envelope to decrypt here.',
    target: ops('drop.open'),
    json: 'OpenedDrop {drop, payload}',
    remote: { via: 'remote' },
  },
  {
    path: 'drop watch',
    summary: 'Follow the caller’s drops: the pending inbox, then one line per arrival.',
    target: ops('drop.watch'),
    json: 'JSONL: DropWatchEvent {kind, drops}',
    repl: false,
    remote: { via: 'remote' },
  },
  {
    path: 'drop accept',
    summary: 'Accept a secret into this installation’s secret store: decrypt it, store it, print only the `secret:ALIAS` reference.',
    target: ops('drop.accept'),
    json: '{drop, alias, reference, store, location}',
    remote: { via: 'remote' },
  },
  {
    path: 'drop decline',
    summary: 'Decline a drop addressed to the caller: its payload is cleared, its metadata kept.',
    target: ops('drop.decline'),
    json: '{drop: Drop}',
    remote: { via: 'remote' },
  },
  {
    path: 'drop revoke',
    summary: 'Revoke a drop the caller sent, before the recipient opened it.',
    target: ops('drop.revoke'),
    json: '{drop: Drop}',
    remote: { via: 'remote' },
  },
  {
    path: 'inbox read',
    summary: 'Mark inbox items read by id, or every unread item with --all.',
    target: ops('inbox.markRead', 'inbox.markAllRead'),
    json: '{marked: number}',
    remote: { via: 'remote' },
  },
  {
    path: 'page tools',
    summary:
      "The tools an open maocode page registered (WebMCP), listed over the Chrome DevTools protocol: --devtools <url|port>, or --launch <url> to open Playwright's Chromium with WebMCP.",
    target: ops('page.tools'),
    json: '{devtools, page: {id, title, url}, tools: {name, title, description, readOnly, consequential, inputSchema}[]}',
    remote: { localOnly: 'drives a local browser over CDP' },
  },
  {
    path: 'page call',
    summary: 'Call one tool an open maocode page registered (page.state, a page.layout.* action or an exposed operation): --input <json>.',
    target: ops('page.call'),
    json: '{devtools, page: {id, title, url}, tool, text, structuredContent?}',
    remote: { localOnly: 'drives a local browser over CDP' },
  },
  {
    path: 'tool',
    summary: 'Call an exposed tool: key=value and key:=<json> pairs from its input schema, or one JSON object (- for stdin).',
    target: { kind: 'any-operation' },
    json: "the tool operation's encoded output",
    complete: 'operation',
    remote: { via: 'remote' },
  },
  {
    path: 'mcp serve',
    summary: 'Serve the exposed tools and resources as an MCP server on stdin/stdout (for Claude Code, Codex, any MCP client).',
    target: ops('tools.list'),
    json: 'not applicable (MCP JSON-RPC on stdout)',
    repl: false,
    remote: { localOnly: 'serves stdio for a local MCP client' },
  },
  {
    path: 'mcp add',
    summary: 'Add an MCP server (`-- <command…>` or --url) whose tools become mcp.<name>.<tool> operations; --header/--env take secret:ALIAS.',
    target: ops('mcp.servers.add'),
    json: 'ServerStatus',
    remote: { via: 'remote' },
  },
  {
    path: 'acp',
    summary: 'Serve maocode as an Agent Client Protocol agent on stdin/stdout (Zed, Cursor, Goose: command "mao", args ["acp"]).',
    target: ops(...turnOperations, 'agent.interrupt'),
    json: 'not applicable (ACP JSON-RPC on stdout)',
    repl: false,
    remote: { localOnly: 'an editor spawns mao acp on its own machine and talks to it over stdio' },
  },
  {
    path: 'memory note',
    summary: 'Save a durable note.',
    target: ops('memory.note'),
    json: 'Note',
    remote: { via: 'remote' },
  },
  {
    path: 'fleet enroll',
    summary: 'Issue a short-lived token and print the `mao worker join` command for the other machine.',
    target: ops('fleet.enroll'),
    json: 'Enrollment',
    remote: { via: 'url' },
  },
  {
    path: 'fleet workers',
    summary: 'Workers connected to the coordinator, with capabilities and cached blobs.',
    target: ops('fleet.workers'),
    json: 'Worker[]',
    remote: { via: 'url' },
  },
  {
    path: 'compute providers',
    summary: 'Compute providers the enabled adapters offer: configured or not (with the fix), cost per hour, spec fields honoured.',
    target: ops('compute.providers'),
    json: 'ProviderInfo[]',
    remote: { via: 'url' },
  },
  {
    path: 'compute provision',
    summary: 'Provision a machine and wait until its worker joined (one-time token, durable run). Spends money or machine time.',
    target: ops('compute.provision'),
    json: 'Machine',
    remote: { via: 'url' },
  },
  {
    path: 'compute list',
    summary: 'Provisioned machines, newest first: state, labels, accrued cost.',
    target: ops('compute.list'),
    json: 'Machine[]',
    remote: { via: 'url' },
  },
  {
    path: 'compute show',
    summary: 'One machine: state, worker, provisioning run, reason, cost.',
    target: ops('compute.get'),
    json: 'Machine',
    remote: { via: 'url' },
  },
  {
    path: 'compute release',
    summary: 'Drain, destroy and record the cost of a machine (--confirm).',
    target: ops('compute.release'),
    json: 'Machine',
    remote: { via: 'url' },
  },
  {
    path: 'worker join',
    summary: 'Enroll with the coordinator and serve its snapshots, shards and commands; no inbound port.',
    target: local('fleet worker daemon (no kernel, no storage)'),
    json: 'not applicable (daemon; lines on stderr)',
    repl: false,
  },
  {
    path: 'tests run',
    summary: 'Plan, snapshot and run each test file as its own process; prints the placement and results as JSON.',
    target: ops('tests.plan', 'tests.run'),
    json: '{plan, results}',
    repl: false,
    remote: { via: 'url' },
  },
  {
    path: 'identity',
    summary: 'Who local calls run as: the configured participant, the federation did:key when federation is on, and project trust.',
    target: ops('runtime.info', 'installation.info'),
    json: '{participant: {id, kind}, federation: {enabled, did, url}, project, trust: TrustInfo|null}',
    remote: { localOnly: "who this machine's own calls run as; `mao status --remote` shows the server's runtime" },
  },
  {
    path: 'sessions enable',
    summary: 'Enable a source (claude, codex, opencode, pi, maocode) so its local session files are indexed; --off disables it and drops its sessions.',
    target: ops('sessions.enable'),
    json: 'SourceStatus',
    remote: { via: 'remote' },
  },
  {
    path: 'federation id',
    summary: "This installation's did:key and the URL peers reach it at; creates the key on first use.",
    target: ops('installation.info'),
    json: 'InstallationInfo',
    remote: { via: 'remote' },
  },
  {
    path: 'share',
    summary: 'Sign a capability for another installation and print the invitation as JSON.',
    target: ops('installation.info', 'capabilities.grant'),
    json: 'Invitation',
    complete: 'thread',
    remote: { via: 'remote' },
  },
  {
    path: 'accept',
    summary: 'Verify and store an invitation, so this installation can call the shared thread.',
    target: ops('capabilities.accept'),
    json: 'Invitation',
    remote: { via: 'remote' },
  },
  {
    path: 'pair',
    summary:
      'Print a single-use pairing link (the `link` pairing method) and its QR code; --scope picks the device grant, --expires its lifetime, --approve its run approvals, --confirm holds it until you compare the code both screens show.',
    target: ops('pairing.offer'),
    json: 'PairingOffer {id, method, expiresAt, present: [{kind, value}], reach}',
    remote: { via: 'remote' },
  },
  {
    path: 'join',
    summary:
      'Join a pairing someone started elsewhere: pass the `mao-door-1:` code `mao get-help --method code` printed (the owner decides) or a `mao pair` link, and compare the code with their screen.',
    target: ops('pairing.accept'),
    json: 'PairingAccepted {installation, deviceId, sas, path, credentials}',
    remote: {
      localOnly: 'joining makes this installation a device of another one, from this machine’s own key: it cannot be pointed at another server',
    },
  },
  {
    path: 'get-help',
    summary:
      'Start a help session on this machine: a scoped, expiring helper device pairs through this installation’s relay, you compare its match code, and every call it makes is logged (reads run, changes wait for your y / a / n). --scope read|files|shell (default files; shell only when asked for), --method link|code, --minutes, --trust-session. --join takes the line a helper printed with `mao assist` (nothing is printed to share; the helper’s request is the scope, narrowed only by --scope).',
    target: ops(
      'devices.pair',
      'devices.confirm',
      'devices.revoke',
      'relay.serve',
      'pairing.offer',
      'pairing.requests',
      'pairing.decide',
      'tools.list',
      'assist.deliver',
    ),
    json: 'nothing on stdout but the pairing link; the session screen and the live log are diagnostics (stderr)',
    remote: {
      localOnly:
        'a help session runs on the machine being helped: it both serves the helper through this installation’s relay and owns the consent, the approvals and the audit log, so it cannot be pointed at another server',
    },
  },
  {
    path: 'assist',
    summary:
      'Help someone else’s machine: mint a peer pairing on this installation, print one self-verifying line for the host to paste (it downloads the release binary into a temp dir, checks it against the SHA256 embedded in the line, and runs `get-help --join`; no install, no sudo), then join the pairing the host delivers back. --scope read|files|shell (default read), --minutes, --name, --release-url.',
    target: ops('devices.pair', 'relay.serve'),
    json: 'nothing on stdout but the one line; the session screen is diagnostics (stderr)',
    remote: {
      localOnly: 'a helper’s invite is minted on this installation’s own relay and holds its peer link, so it cannot be pointed at another server',
    },
  },
  {
    path: 'assist list',
    summary:
      'The live help sessions this installation helps in, with their scope, lifetime and granted tool count; each session removes its credentials when it ends.',
    target: { kind: 'local', action: 'assist list' },
    json: '{session, scope, lifetime, tools, state}[]',
  },
  {
    path: 'assist mcp',
    summary:
      'Serve one live help session’s granted operations as an MCP server on stdin/stdout, so an agent here can use the host’s tools; the list is exactly the host’s grant and the host’s refusal comes back as an MCP error.',
    target: { kind: 'local', action: 'assist mcp' },
    json: 'MCP over stdin/stdout',
    repl: false,
  },
  {
    path: 'devices list',
    summary:
      'Devices paired through the relay, newest first, with their exposure, expiry, approval grant, match code while they wait for you and last use; --all adds revoked ones.',
    target: ops('devices.list'),
    json: '{devices: Device[] {id, did, name, expose, expiresAt, approve, confirmedAt, sas, createdAt, lastSeenAt, revokedAt}}',
    remote: { via: 'remote' },
  },
  {
    path: 'devices confirm',
    summary: 'Confirm the 8-character match code both screens showed, so a device paired with `--confirm` starts reaching this installation.',
    target: ops('devices.confirm'),
    json: 'Device',
    remote: { via: 'remote' },
  },
  {
    path: 'devices revoke',
    summary: 'Revoke a paired device: its open relay sessions close and its key and token are refused.',
    target: ops('devices.revoke'),
    json: 'Device',
    remote: { via: 'remote' },
  },
  {
    path: 'devices self',
    summary: 'The paired device this command runs as (through the relay); --revoke cuts it off.',
    target: ops('devices.self'),
    json: 'Device',
    remote: { via: 'remote' },
  },
  {
    path: 'relay status',
    summary: 'The relay URL, rendezvous id, installation did, paired devices and open pairing links.',
    target: ops('relay.status'),
    json: 'RelayStatus {relay, rendezvous, installation, connection, sessions, devices, pendingPairings}',
    remote: { via: 'remote' },
  },
  {
    path: 'config get',
    summary: 'Effective settings with where each value comes from (default, installation, project, thread, env); one key shows every layer.',
    target: ops('config.get'),
    json: '{settings: EffectiveSetting[]} (one key: EffectiveSetting {key, value, source, default, modified, layers, apply, note})',
    remote: { via: 'remote' },
  },
  {
    path: 'config set',
    summary: 'Write one setting at a scope (installation by default), validated first; says whether it applies live or at the next start.',
    target: ops('config.set'),
    json: 'SetResult {key, scope, location, previous, value, apply, restartRequired, effective, note}',
    remote: { via: 'remote' },
  },
  {
    path: 'config unset',
    summary: 'Remove one setting from a scope so it inherits its default again.',
    target: ops('config.unset'),
    json: 'SetResult',
    remote: { via: 'remote' },
  },
  {
    path: 'config diff',
    summary: 'Everything that differs from the defaults, grouped by plugin, with its source.',
    target: ops('config.diff'),
    json: '{groups: [{plugin, settings: DiffEntry[]}], count}',
    remote: { via: 'remote' },
  },
  {
    path: 'config search',
    summary: 'Find settings by key, plugin or description; --modified (or @modified) keeps non-defaults only.',
    target: ops('config.search'),
    json: '{hits: [{setting: EffectiveSetting, score}], total}',
    remote: { via: 'remote' },
  },
  {
    path: 'config schema',
    summary: "The settings registry: every plugin's settings with JSON Schema, default, scopes, live or restart.",
    target: ops('config.schema'),
    json: '{plugins: [{id, description, settings: SettingInfo[]}]}',
    remote: { via: 'remote' },
  },
  {
    path: 'config export',
    summary:
      'A versioned, shareable document of the non-defaults (all, --plugin or --key); secrets only as secret:ALIAS references; --share for a mao1. string.',
    target: ops('config.export'),
    json: 'ConfigExport {format, version, exportedAt, selection, settings, plugins, secrets} (JSON in every mode; --share: the string)',
    remote: { via: 'remote' },
  },
  {
    path: 'config import',
    summary: 'Preview an export (file, mao1. string or -) as a diff; --apply writes it after asking (--yes skips), --replace unsets what it does not name.',
    target: ops('config.import'),
    json: 'ImportResult {applied, mode, changes, unknownPlugins, missingSecrets, restartRequired, hint}',
    remote: { via: 'remote' },
  },
  {
    path: 'config edit',
    summary: "Open a scope's config file in $VISUAL/$EDITOR; the edit is validated before it replaces the file.",
    target: ops('config.location', 'config.write'),
    json: 'WriteResult {scope, location, changes, restartRequired}',
    repl: false,
    remote: { localOnly: 'opens $EDITOR on a local file' },
  },
  {
    path: 'guide',
    summary: 'Concepts, one chapter at a time; `guide commands [group] [--json]` lists every command.',
    target: local('static documentation'),
    json: 'guide commands --json: CommandEntry[]',
    complete: 'chapter',
  },
  {
    path: 'completions',
    summary: 'Print a shell completion script (bash, zsh, fish) that asks `mao __complete` for live candidates.',
    target: local('completion script text'),
    json: 'not applicable (script text)',
    complete: 'shell',
    repl: false,
  },
  {
    path: 'lkg status',
    summary: 'The current last known good build: version, source revision, gate checks, whether the data is newer, launcher and fallback.',
    target: local('LKG store under $MAOCODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{root, current: LkgManifest | null, data: {database, migrations, newer} | null, settings, shim: {path, installed}, versions}',
  },
  {
    path: 'lkg list',
    summary: 'Every stored build, newest promotion first; * marks the one `mao-lkg` runs.',
    target: local('LKG store under $MAOCODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '(LkgManifest & {current})[]',
  },
  {
    path: 'lkg promote',
    summary: 'Build the checkout (or take --from <dist>), run the health gate on it, and only if it passes make it the last known good build.',
    target: local('LKG store under $MAOCODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{promoted, current: LkgManifest, previous, pruned}',
    repl: false,
  },
  {
    path: 'lkg rollback',
    summary: 'Point `mao-lkg` at the build promoted before the current one, or at <id>; refused when the data is newer than it unless --force.',
    target: local('LKG store under $MAOCODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{current: LkgManifest, previous, changed}',
  },
  {
    path: 'lkg install-shim',
    summary: 'Write the `mao-lkg` launcher into the store and into --dir (default ~/.local/bin); it runs the pinned build without the checkout.',
    target: local('LKG store under $MAOCODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{written: string[], onPath}',
  },
  {
    path: 'lkg config',
    summary: 'Show or change the LKG settings: --auto-fallback on|off (re-run the LKG when mao crashes before a command), --keep N, --gate-tests a,b.',
    target: local('LKG store under $MAOCODE_HOME/lkg (works without a kernel, so it works when the main build does not)'),
    json: '{autoFallback, keep, gateTests}',
  },
  {
    path: 'upgrade',
    summary:
      'How this mao was installed (source checkout, npm, Bun binary, nix) and the command that updates it; from a checkout or --from <dist>, preview the migrations the new build applies, refuse a downgrade and promote it through the LKG gate. --check changes nothing; --run prints the update command of this install (npm, pnpm, nix, binary rebuild) and --run --yes runs it.',
    target: local('Install-kind detection, a build of the checkout and the LKG gate (CLI-local: it acts on the running binary, not on installation state)'),
    json: '--check: {installation: {kind, evidence, update, builds}, current, candidate: {version, dist, pending, unknown}|null, downgrade, applied}; --run: {installation, current, command, ran, exitCode, output}; otherwise the `lkg promote` result',
    repl: false,
  },
  {
    path: '__complete',
    summary: 'Completion candidates for the words after `mao`, one per line (used by the completion scripts).',
    target: local('candidate listing from this table, the registry and live ids'),
    json: 'string[]',
    hidden: true,
    repl: false,
  },
]

/**
 * REPL slash commands beyond the table. Each names the operations it calls; any other `/<command …>` runs the table
 * entry with that path (`/runs list`, `/ops describe threads.list`), in the REPL's own runtime.
 */
export const replCommands: ReadonlyArray<{ readonly name: string; readonly usage: string; readonly summary: string; readonly target: CommandTarget }> = [
  {
    name: 'new',
    usage: '/new [title]',
    summary: 'Start a new thread (created with your next message unless a title is given).',
    target: ops('threads.create'),
  },
  { name: 'threads', usage: '/threads', summary: 'Threads in this project, newest first.', target: ops('threads.list') },
  { name: 'switch', usage: '/switch <threadId>', summary: 'Continue another thread.', target: ops('threads.get', 'messages.list') },
  { name: 'model', usage: '/model [id]', summary: 'Show the models, or use one for the next turns.', target: ops('models.list') },
  { name: 'agent', usage: '/agent [id]', summary: 'Show the agents, or use one for the next turns.', target: ops('agents.list') },
  { name: 'approve', usage: '/approve', summary: 'Approve the call the current run waits for.', target: ops('runs.get', 'runs.approve') },
  { name: 'reject', usage: '/reject [reason]', summary: 'Reject the call the current run waits for.', target: ops('runs.get', 'runs.reject') },
  { name: 'interrupt', usage: '/interrupt', summary: 'Stop the running turn (Ctrl-C does the same).', target: ops('agent.interrupt') },
  {
    name: 'steer',
    usage: '/steer [--now] <message>',
    summary: 'Steer the current turn: read at its next step, or with --now interrupt the step in flight. Typing while a turn runs does the same.',
    target: ops('agent.steer'),
  },
  { name: 'now', usage: '/now <message>', summary: 'Interrupt the step in flight and continue with this message.', target: ops('agent.steer') },
  {
    name: 'rewind',
    usage: '/rewind [checkpointId]',
    summary: "This thread's checkpoints; with an id, restore the files and continue in a fork at that point.",
    target: ops('checkpoints.list', 'checkpoints.rewind'),
  },
  {
    name: 'fork',
    usage: '/fork [seq]',
    summary: 'Branch this thread at a message seq (default: all of it) and continue in the branch; the source keeps its history.',
    target: ops('threads.fork'),
  },
  { name: 'tree', usage: '/tree', summary: "This thread's branches: forks, imports, subagents and handoffs as one tree.", target: ops('threads.tree') },
  {
    name: 'diff',
    usage: '/diff [otherThreadId]',
    summary: 'What this branch and its parent (or another thread) each have after the fork point.',
    target: ops('threads.diff'),
  },
  {
    name: 'handoff',
    usage: '/handoff <agent> [summarize|continue] [note]',
    summary: 'Hand the thread to another agent or runtime: a new thread from a brief (summarize), or this one with its history (continue).',
    target: ops('threads.handoff', 'agent.run'),
  },
  { name: 'compact', usage: '/compact', summary: "Shrink the thread's prompt now.", target: ops('context.compact') },
  {
    name: 'plan',
    usage: '/plan [off|approve]',
    summary: 'Plan mode: the agent only reads and answers with a plan; /plan approve switches back to build and runs it, /plan off just switches back.',
    target: ops('agent.mode', 'agent.plan.approve'),
  },
  {
    name: 'context',
    usage: '/context',
    summary: "Where this thread's prompt tokens go: sections, window, cache hit rate, what compaction would drop.",
    target: ops('agent.context'),
  },
  { name: 'status', usage: '/status', summary: 'Runtime, thread, run, model and agent of this session.', target: ops('runtime.info') },
  {
    name: 'project',
    usage: '/project [path]',
    summary: 'The projects the shared server hosts, or switch this REPL to one (a thin terminal only).',
    target: local('switch the session’s project on the shared server'),
  },
  {
    name: 'detach',
    usage: '/detach',
    summary: 'Leave and keep the runs this terminal started running (`mao runs watch <id>` follows one).',
    target: local('leave the REPL, keeping its runs'),
  },
  { name: 'help', usage: '/help', summary: 'This list, then every command you can run as /<command>.', target: local('command table') },
  {
    name: 'exit',
    usage: '/exit (or /quit, Ctrl-D)',
    summary: 'Leave. A running turn stays durable: `mao runs list` shows it.',
    target: local('leave the REPL'),
  },
  { name: 'quit', usage: '/quit', summary: 'Same as /exit.', target: local('leave the REPL') },
]

export const visibleCommands = commandTable.filter(entry => entry.hidden !== true)

export const commandEntry = (path: string): CommandEntry | undefined => commandTable.find(entry => entry.path === path)

/** The text effect/cli shows for a command: its summary, then the `--json` shape (BB pattern). */
export const describeCommand = (path: string): string => {
  const entry = commandEntry(path)
  if (entry === undefined) return commandGroups[path] ?? ''
  return `${entry.summary}\n\n--json: ${entry.json}`
}
