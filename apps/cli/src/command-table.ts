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
export type ArgumentCompletion = 'operation' | 'thread' | 'run' | 'agent' | 'shell' | 'chapter' | 'group' | { readonly list: string }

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
  triggers: 'Triggers: what wakes an agent or starts work (timers, runs, threads, processes, tests, events, webhooks, polls, scripts, PRs) and why each fired.',
  review: 'Review gates: agent work held for your decision (diff, commands, summary); accept, request changes with line comments, or reject.',
  envelopes: 'Approval envelopes: approve a scope once for a thread or run; asking calls inside it run, the rest still ask.',
  plugins: 'Plugins: list, inspect, install (directory, git, npm), update, sync, remove, enable, disable, configure; hot plugin versions.',
  packs: 'Packs: plugins and config presets, agents, skills, triggers, MCP servers and prompts installed (and removed) in one step; Claude Code plugins too.',
  skills: 'Skills: SKILL.md folders installed by packs or kept in the project (.agents/skills), read on demand.',
  workspaces: "One JJ workspace per thread: create, inspect, snapshot, integrate a thread's work onto its base, remove.",
  memory: 'Durable notes and ranked search.',
  budgets:
    'Budgets: limits on cost, tokens, calls, wall time or subscription quota per installation, project, thread, agent, participant, trigger or run tree.',
  config: 'Settings: what differs from the defaults and where each value comes from; set, unset, search, export, import, edit.',
  checkpoints: 'Rewind points taken at every agent turn start: list them, see what changed, rewind files and conversation.',
  processes: 'Long-running processes (dev servers, watchers) under a supervisor that survives restarts.',
  code: 'Code intelligence: language-server diagnostics.',
  mcp: 'MCP: serve the exposed tools to MCP clients, and use MCP servers as operations.',
  fleet: "This installation's fleet coordinator (fleet.enabled in config.json, hosted by `mao serve`).",
  worker: 'Fleet workers: dial out to a coordinator and serve its work.',
  tests: 'Run test files through the fleet: planned here or sharded across workers.',
  federation: 'Share individual threads with another installation (federation.enabled in config.json).',
  devices: 'Phones and other devices paired through the relay: list them, revoke one.',
  relay: 'The end-to-end encrypted relay this installation is reachable through.',
  watchtower: 'Watch related harnesses (t3code, OpenCode, DSH, pi, Claude Code, Codex, dshfiles) and keep the comparison current.',
  sessions: 'Search archive of Claude Code, Codex, opencode and pi sessions and maocode threads: local, read only, redacted.',
  lkg: 'Last known good build: a pinned, health-gated copy of the CLI that `mao-lkg` runs when the main build is broken.',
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
  },
  {
    path: 'repl',
    summary: 'Open the interactive REPL even when stdin is not a terminal (line mode).',
    target: ops(...turnOperations, 'agent.interrupt', 'context.compact', 'agents.list', 'models.list', 'runtime.info'),
    json: 'not applicable (interactive)',
    repl: false,
  },
  {
    path: 'status',
    summary: 'What the runtime booted: profile, home, participant, project, database, plugins, approvals, trust, inbox counts, context variables.',
    target: ops('runtime.info', 'inbox.counts'),
    replaces: ['runtime.info'],
    json: 'RuntimeInfo & {inbox: InboxCounts|null}: {profile, home, project, participant, sqlite, plugins, approvals, trust, bootMillis, server, inbox}',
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
  },
  {
    path: 'ops watch',
    summary: 'Follow a streaming operation, one JSON element per line.',
    target: { kind: 'any-operation' },
    json: "JSONL: the operation's encoded elements",
    complete: 'operation',
    repl: false,
  },
  {
    path: 'ops explain',
    summary: 'The plan an operation resolves to: winning implementation, shadowed ones, guards and decorators in order, and why.',
    target: ops('operations.explain'),
    json: 'PlanExplanation: {operationId, generation, planHash, direct, steps[], impl{winner, shadowed[]}, skipped[]}',
    complete: 'operation',
  },
  {
    path: 'ops exposed',
    summary:
      'The exposed operations `mao` turns into `<group> <verb>` commands, from the cached manifest; --refresh boots the runtime and rewrites it (after editing a plugin in a checkout).',
    target: ops('tools.list'),
    json: '{file, fresh, commands: [{path, operation, destructive, flags}], overridden: [{operation, by}]}',
  },
  {
    path: 'threads list',
    summary: 'List threads, most recently updated first, one page at a time.',
    target: ops('threads.list'),
    json: '{threads: Thread[], next: string|null}',
  },
  {
    path: 'threads rename',
    summary: 'Rename a thread (default: $MAO_THREAD_ID).',
    target: ops('threads.rename'),
    json: 'Thread',
    complete: 'thread',
  },
  {
    path: 'threads archive',
    summary: 'Archive a thread: hidden from lists and read-only, nothing deleted; `threads unarchive` reverses it (default: $MAO_THREAD_ID).',
    target: ops('threads.archive'),
    json: 'Thread',
    complete: 'thread',
  },
  {
    path: 'threads messages',
    summary: "One page of a thread's messages, oldest first (--order desc: newest first); --cursor is the previous page's `next`.",
    target: ops('messages.list'),
    replaces: ['messages.list'],
    json: '{messages: Message[], next: number|null}',
    complete: 'thread',
  },
  {
    path: 'threads send',
    summary: 'Post a message to a thread as you without starting a turn (- reads the text from stdin).',
    target: ops('messages.send'),
    replaces: ['messages.send'],
    json: 'Message',
    complete: 'thread',
  },
  {
    path: 'threads tail',
    summary: 'Follow a thread: the messages after --cursor, then each new one as it is posted, until Ctrl-C.',
    target: ops('threads.get', 'messages.watch'),
    json: 'JSONL: Message (its seq is the --cursor to resume from)',
    complete: 'thread',
    repl: false,
  },
  {
    path: 'threads steer',
    summary: "Post a message the thread's running turn reads at its next model call, or with --now at once, interrupting the step in flight (- reads stdin).",
    target: ops('threads.get', 'runs.list', 'agent.steer'),
    json: "{runId, messageSeq, messageId, mode: 'next-step'|'now', delivered: 'next-step'|'new-run'}",
    complete: 'thread',
  },
  {
    path: 'threads interrupt',
    summary: "Stop the thread's running turn: a parked or paused one at once, a running one at its next step.",
    target: ops('threads.get', 'runs.list', 'agent.interrupt'),
    json: '{runId, state}',
    complete: 'thread',
  },
  {
    path: 'threads digest',
    summary: 'A compact Markdown digest: participants, one line per turn, tool and file counts, final state, attention (no model call).',
    target: ops('threads.get', 'messages.list', 'runs.list'),
    json: 'ThreadDigest {thread, participants[], turns[], tools[], files[], state{messages, lastSeq, lastAt, lastAuthor, run, unansweredCalls}, attention[], truncated}',
    complete: 'thread',
  },
  {
    path: 'threads unarchive',
    summary: 'Restore an archived thread (default: $MAO_THREAD_ID).',
    target: ops('threads.unarchive'),
    json: 'Thread',
    complete: 'thread',
  },
  { path: 'threads new', summary: 'Create a thread and print its id.', target: ops('threads.create'), json: 'Thread', replaces: ['threads.create'] },
  {
    path: 'threads show',
    summary: 'Show one thread and its newest messages (default: $MAO_THREAD_ID).',
    target: ops('threads.get', 'messages.list'),
    replaces: ['threads.get'],
    json: '{thread: Thread, messages: Message[], next: number|null}',
    complete: 'thread',
  },
  {
    path: 'threads search',
    summary: 'Full-text search over thread titles and messages, best match first.',
    target: ops('threads.search'),
    json: '{hits: [{thread, snippet, matches}]}',
  },
  {
    path: 'threads export',
    summary: 'Print a thread with all its messages as a versioned JSON document (default: $MAO_THREAD_ID).',
    target: ops('threads.export'),
    json: 'ThreadExport {format, version, exportedAt, thread, messages} (JSON in every mode)',
    complete: 'thread',
  },
  { path: 'threads import', summary: 'Import an export document (file or - for stdin) as a new thread.', target: ops('threads.import'), json: 'Thread' },
  {
    path: 'threads fork',
    summary: 'Copy a thread (up to --at-seq) into a new thread that records where it forked from.',
    target: ops('threads.fork'),
    json: 'Thread',
    complete: 'thread',
  },
  {
    path: 'threads remote list',
    summary: 'Remote threads and their current hosts, from the capabilities this installation holds.',
    target: ops('capabilities.list'),
    json: 'HeldCapability[]',
  },
  {
    path: 'chat',
    summary: 'Send a message and run one agent turn, streaming its text; asks before tool calls.',
    target: ops(...turnOperations),
    json: 'RunSummary of the settled turn',
    complete: 'thread',
    repl: false,
  },
  {
    path: 'runs list',
    summary: 'List runs, most recently updated first; filter by state, kind or thread.',
    target: ops('runs.list'),
    json: 'RunSummary[]',
  },
  {
    path: 'runs show',
    summary: 'Show one run: state, pending approval, input, output, committed activities (default: $MAO_RUN_ID).',
    target: ops('runs.get'),
    replaces: ['runs.get'],
    json: 'RunDetail',
    complete: 'run',
  },
  {
    path: 'runs watch',
    summary: 'Follow a run (or every run) from its journal: lifecycle and activity events.',
    target: ops('runs.watch'),
    json: 'JSONL: RunEvent {cursor, runId, at, event}',
    complete: 'run',
    repl: false,
  },
  {
    path: 'runs approve',
    summary: 'Approve the call a run waits for and resume it.',
    target: ops('runs.approve'),
    json: '{recorded, run: RunSummary}',
    complete: 'run',
  },
  { path: 'runs reject', summary: 'Reject the call a run waits for.', target: ops('runs.reject'), json: '{recorded, run: RunSummary}', complete: 'run' },
  {
    path: 'runs cancel',
    summary: 'Cancel a run (a parked run at once, a running one at its next boundary).',
    target: ops('runs.cancel'),
    json: '{recorded, run: RunSummary}',
    complete: 'run',
  },
  {
    path: 'runs pause',
    summary: 'Pause a running run at its next activity boundary; `runs resume` continues it.',
    target: ops('runs.pause'),
    json: '{recorded, run: RunSummary}',
    complete: 'run',
  },
  {
    path: 'runs resume',
    summary: 'Resume a paused or stranded run on the plugins it was pinned to (--re-pin to use the current ones).',
    target: ops('runs.resume'),
    json: 'RunSummary',
    complete: 'run',
  },
  {
    path: 'runs retry',
    summary: 'Retry a failed run: committed activities are skipped, the failed one runs again.',
    target: ops('runs.retry'),
    json: 'RunSummary',
    complete: 'run',
  },
  {
    path: 'runs kinds',
    summary: 'The run kinds plugins registered, which `runs.start` accepts.',
    target: ops('runs.kinds'),
    json: 'RunKindInfo[]',
  },
  {
    path: 'wake',
    summary:
      'Wake a thread’s agent when something happens: `mao wake <thread> on timer 30m`, `on pr owner/repo#12 --event merged`, `on script ./check.sh`, `on run <id>`, `on thread <id>`, `on process <name>`, `on tests`, `on event mcp:github`, `on poll "<cmd>"`, `on webhook github --secret secret:GH`.',
    target: ops('wake.me'),
    replaces: ['wake.me'],
    json: '{trigger, summary}',
    complete: 'thread',
  },
  { path: 'triggers list', summary: 'Every trigger: id, on/off, source, what it watches, fires, name.', target: ops('triggers.list'), json: 'Trigger[]' },
  {
    path: 'triggers show',
    summary: 'One trigger: source, filter, action, limits and counters.',
    target: ops('triggers.get'),
    json: 'Trigger',
    replaces: ['triggers.get'],
  },
  {
    path: 'triggers history',
    summary: 'Why each trigger fired or did not: fired, failed, deduped, rateLimited, loop, rejected, dryRun, newest first.',
    target: ops('triggers.history'),
    json: 'Fire[]',
  },
  { path: 'triggers sources', summary: 'The source types a trigger can watch (plugins add more).', target: ops('triggers.sources'), json: 'SourceInfo[]' },
  { path: 'triggers enable', summary: 'Turn a trigger back on.', target: ops('triggers.enable'), json: 'Trigger' },
  { path: 'triggers disable', summary: 'Turn a trigger off without deleting it or its history.', target: ops('triggers.disable'), json: 'Trigger' },
  { path: 'triggers remove', summary: 'Delete a trigger (needs --confirm); its history stays.', target: ops('triggers.remove'), json: '{removed, trigger}' },
  {
    path: 'triggers fire',
    summary: 'Fire a trigger now with a test event (--data JSON), through the same filter, dedup, rate limit and loop checks; --dry-run only reports.',
    target: ops('triggers.fire'),
    json: 'Fire',
  },
  {
    path: 'triggers run',
    summary: 'Run every enabled trigger in the foreground (what `mao serve` does) and print each fire.',
    target: ops('triggers.run'),
    json: 'Fire (JSONL)',
    repl: false,
  },
  {
    path: 'agents list',
    summary: 'The configured agents with their model, approval mode and tools.',
    target: ops('agents.list'),
    json: 'AgentInfo[]',
  },
  {
    path: 'agents show',
    summary: 'One configured agent: model, system prompt, approval mode and its tools.',
    target: ops('agents.get'),
    json: 'AgentInfo',
    complete: 'agent',
  },
  {
    path: 'models list',
    summary: 'Language models the installed providers offer, with prices and whether an account is configured.',
    target: ops('models.list'),
    json: 'ModelInfo[]',
  },
  {
    path: 'usage',
    summary: 'Tokens and cost consumed, grouped by participant, thread or model, over an optional time range.',
    target: ops('usage.report'),
    json: 'UsageReport {groups: UsageGroup[]}',
  },
  {
    path: 'usage report',
    summary: 'Tokens and cost consumed, grouped by participant, thread or model, over an optional time range.',
    target: ops('usage.report'),
    json: 'UsageReport {groups: UsageGroup[]}',
  },
  {
    path: 'decisions',
    summary: 'The guard verdicts this process recorded: which call was asked, deferred or denied, and by which contribution.',
    target: ops('decisions.recent'),
    json: '{entries: DecisionEntry[]}',
  },
  {
    path: 'budgets',
    summary: 'Spent, remaining and forecast per budget and subject, fullest first; held runs and unused overrides.',
    target: ops('budgets.status'),
    json: 'BudgetStatus[]',
  },
  {
    path: 'budgets status',
    summary: 'Spent, remaining and forecast per budget and subject, fullest first; held runs and unused overrides.',
    target: ops('budgets.status'),
    json: 'BudgetStatus[]',
  },
  {
    path: 'budgets list',
    summary: 'Every budget definition: scope, metric, window, limit, thresholds, config or stored.',
    target: ops('budgets.list'),
    json: 'BudgetEntry[]',
  },
  {
    path: 'budgets show',
    summary: 'One budget and its status per subject.',
    target: ops('budgets.get'),
    json: '{entry: BudgetEntry, statuses: BudgetStatus[]}',
  },
  {
    path: 'budgets set',
    summary: 'Create a budget, or change one (flags override its current fields); raising a limit resumes the runs it held.',
    target: ops('budgets.get', 'budgets.set'),
    json: '{entry: BudgetEntry, previous: BudgetEntry|null, resumed: string[]}',
  },
  {
    path: 'budgets remove',
    summary: 'Delete a stored budget (needs --confirm); its spend history stays.',
    target: ops('budgets.remove'),
    json: '{removed: BudgetEntry}',
  },
  {
    path: 'budgets override',
    summary: 'Let one (or --calls n) refused call through a budget, then resume the runs it held.',
    target: ops('budgets.override'),
    json: '{granted, resumed: string[]}',
  },
  {
    path: 'budgets resume',
    summary: 'Resume the runs a budget held: paused ones continue, refused ones retry.',
    target: ops('budgets.resume'),
    json: '{resumed: string[], released: string[]}',
  },
  {
    path: 'serve',
    summary: 'Serve the transport (WebSocket + HTTP) and print its URL. Needs server.tokens in config.',
    target: local('runtime server profile (long-running)'),
    json: '{url, wsUrl} once bound',
    repl: false,
  },
  {
    path: 'plugins history',
    summary: 'Every plugin version this installation tried to load, with its status.',
    target: ops('plugins.history'),
    json: 'PluginHistoryEntry[]',
  },
  { path: 'plugins revert', summary: 'Serve a previous plugin version again.', target: ops('plugins.revert'), json: 'RevertOutcome' },
  {
    path: 'plugins list',
    summary: 'Every plugin (built-in, installed, hot) with its status, version, source and what it exposes; a query filters.',
    target: ops('plugins.list'),
    json: 'PluginSummary[] {id, name, description, kind, status, version, source, exposes, permissions, missing, configurable, onboarding, diagnostics}',
  },
  {
    path: 'plugins info',
    summary: 'One plugin: config and its JSON Schema, settings per config file, requirements, lock entry, onboarding steps.',
    target: ops('plugins.info'),
    json: 'PluginDetail',
  },
  {
    path: 'plugins permissions',
    summary: 'What each plugin may do: trust tier (in-process or isolated), requested, granted and missing permissions.',
    target: ops('plugins.permissions'),
    json: 'PluginPermissions[] {id, kind, tier, requested, granted, missing, note}',
  },
  {
    path: 'plugins install',
    summary: 'Install a plugin from a directory, a git URL (#ref, --path) or npm:<package>, lock it and load it now.',
    target: ops('plugins.install'),
    json: 'InstallResult {id, version, lock, files, generation, onboarding}',
  },
  {
    path: 'plugins add',
    summary: 'Install a plugin, then walk through its onboarding steps (accounts, keys, settings) on a terminal.',
    target: ops('plugins.install', 'onboarding.status'),
    json: 'InstallResult',
  },
  {
    path: 'plugins update',
    summary: 'Fetch installed plugins again from their source (a branch moves, an npm range resolves anew) and load them.',
    target: ops('plugins.update'),
    json: '{id, from, to, changed}[]',
  },
  {
    path: 'plugins sync',
    summary: 'Make the installed plugins match plugins.lock.json: fetch each at its locked commit or version, verify its hash.',
    target: ops('plugins.sync'),
    json: '{id, integrity, fetched}[]',
  },
  {
    path: 'plugins remove',
    summary: 'Remove an installed plugin: files, lock entry and settings (asks first; --yes skips).',
    target: ops('plugins.remove'),
    json: 'ChangeResult {id, files, generation}',
  },
  {
    path: 'plugins enable',
    summary: 'Enable a plugin (installation, or --project) and load it now; missing requirements say how to fix them.',
    target: ops('plugins.enable'),
    json: 'ChangeResult {id, files, generation}',
  },
  {
    path: 'plugins disable',
    summary: 'Disable a plugin (installation, or --project) and unload it now.',
    target: ops('plugins.disable'),
    json: 'ChangeResult {id, files, generation}',
  },
  {
    path: 'plugins configure',
    summary: "Validate a plugin's config against its Schema, write it (installation, or --project) and reload; --reset restores defaults.",
    target: ops('plugins.configure'),
    json: 'ChangeResult & {config}',
  },
  {
    path: 'plugins onboarding',
    summary: "One plugin's onboarding steps and whether each is done.",
    target: ops('onboarding.status'),
    replaces: ['onboarding.status'],
    json: 'OnboardingReport {complete, steps}',
  },
  {
    path: 'packs list',
    summary: 'Built-in, saved and installed packs with their contents, whether each is applied and when it was installed.',
    target: ops('packs.list'),
    json: 'PackSummary[] {name, version, contents, origin, applied, installed, readme}',
  },
  {
    path: 'packs preview',
    summary: 'What installing or updating a pack (name, .json, directory, Claude Code plugin or marketplace, git URL) would add, change, remove or skip.',
    target: ops('packs.preview'),
    json: 'PackPlan {pack, origin, installed, items: [{kind, id, action, detail, operation, reason}], unmapped, warnings}',
  },
  {
    path: 'packs install',
    summary:
      'Install a pack (name, .json, directory, Claude Code plugin or marketplace, git URL): shows the preview, then applies each item through its operation.',
    target: ops('packs.preview', 'packs.install'),
    json: 'PackApplyResult {pack, installed, enabled, configured, items, unmapped, files, generation, record}',
  },
  {
    path: 'packs remove',
    summary: 'Undo an installed pack: remove what it added and restore what it changed, item by item.',
    target: ops('packs.remove'),
    json: '{pack, items: [{kind, id, outcome, reason}], files, generation}',
  },
  {
    path: 'packs update',
    summary: 'Bring an installed pack to its new version (from where it was installed, or --from): shows the diff, then applies it.',
    target: ops('packs.preview', 'packs.update'),
    json: 'PackApplyResult {pack, installed, enabled, configured, items, unmapped, files, generation, record}',
  },
  {
    path: 'packs export',
    summary: 'The current setup as a pack document (schema 2: plugins, agents, skills, triggers, MCP servers, prompts), to stdout or --save.',
    target: ops('packs.export'),
    json: 'PackDocument {format, schema, name, description, plugins, agents, skills, triggers, mcpServers, prompts}',
  },
  { path: 'skills list', summary: 'Installed and project skills with their description and origin.', target: ops('skills.list'), json: 'SkillSummary[]' },
  {
    path: 'skills show',
    summary: "One skill's instructions (its SKILL.md body) and files.",
    target: ops('skills.get'),
    replaces: ['skills.get'],
    json: 'SkillDetail {name, description, origin, path, files, pack, instructions, contents}',
  },
  {
    path: 'setup',
    summary: "Guided setup: trust, a model account, a first thread and each plugin's onboarding; --json (or a pipe) prints the steps.",
    target: ops('onboarding.status'),
    json: 'OnboardingReport {complete, steps: [{plugin, id, title, status, optional, hint, command, action}]}',
  },
  {
    path: 'workspaces list',
    summary: 'Every recorded thread workspace: thread, base revision and directory.',
    target: ops('workspaces.list'),
    json: 'ThreadWorkspace[]',
  },
  {
    path: 'workspaces integrate',
    summary: 'Rebase the workspace onto its base and advance the base bookmark when clean (default: $MAO_THREAD_ID).',
    target: ops('workspaces.integrate'),
    json: 'IntegrateResult',
    complete: 'thread',
  },
  {
    path: 'workspaces create',
    summary: "Create the thread's JJ workspace beside the project, branched from --base (default: main).",
    target: ops('workspaces.create'),
    json: 'Workspace {thread, project, name, path, base, createdAt}',
    complete: 'thread',
  },
  {
    path: 'workspaces status',
    summary: "The workspace's `jj status` and the revisions it holds above its base (default: $MAO_THREAD_ID).",
    target: ops('workspaces.status'),
    json: 'WorkspaceStatus {workspace, status, revisions: Revision[]}',
    complete: 'thread',
  },
  {
    path: 'workspaces snapshot',
    summary: "Describe the workspace's current change with -m and start a new one on top: what integrate will land.",
    target: ops('workspaces.snapshot'),
    json: '{changeId, description}',
    complete: 'thread',
  },
  {
    path: 'workspaces path',
    summary: 'Print the workspace directory, for `cd "$(mao workspaces path <thread>)"` (default: $MAO_THREAD_ID).',
    target: ops('workspaces.get'),
    json: 'Workspace',
    complete: 'thread',
  },
  {
    path: 'workspaces remove',
    summary: 'Forget the workspace and delete its directory; asks unless --yes, refuses unintegrated work unless --force.',
    target: ops('workspaces.remove'),
    json: '{thread, name, path}',
    complete: 'thread',
  },
  {
    path: 'workspaces recipe',
    summary: "A thread workspace's recipe: slot, ports, environment and copied files; without a thread, a preview for this project.",
    target: ops('workspaces.recipe'),
    json: 'WorkspaceRecipeView {thread, project, workspace, slot, source, setup, copy, ports, environment, files, applied}',
    complete: 'thread',
  },
  {
    path: 'trust',
    summary: 'Trust this project so its .maocode/ config, plugins and hooks load: shows what would load and asks once (--yes skips).',
    target: ops('trust.status', 'trust.grant'),
    json: 'TrustReport {project, status, source, fingerprint, trustedFingerprint, reaskOnChange, loads, hint}',
  },
  {
    path: 'trust status',
    summary: 'Whether this project is trusted, untrusted or changed since the grant, and what its .maocode/ would load.',
    target: ops('trust.status'),
    json: 'TrustReport',
  },
  { path: 'trust revoke', summary: "Forget this project's trust grant; its .maocode/ stops loading.", target: ops('trust.revoke'), json: 'TrustReport' },
  {
    path: 'checkpoints list',
    summary: "A thread's checkpoints, newest first (default: $MAO_THREAD_ID).",
    target: ops('checkpoints.list'),
    json: 'Checkpoint[]',
    complete: 'thread',
  },
  {
    path: 'checkpoints diff',
    summary: 'Files changed and messages posted since a checkpoint.',
    target: ops('checkpoints.diff'),
    json: 'CheckpointDiffResult {checkpointId, threadId, messageSeq, files, truncated, conversation}',
  },
  {
    path: 'checkpoints rewind',
    summary: 'Restore the files and fork the conversation at a checkpoint (--files / --conversation for one half); asks unless --yes.',
    target: ops('checkpoints.rewind'),
    json: 'RewindResult {checkpointId, files, conversation}',
  },
  {
    path: 'review list',
    summary: 'Reviews waiting for a decision (--all for decided ones, --thread to narrow).',
    target: ops('reviews.list'),
    replaces: ['reviews.list'],
    json: 'ReviewSummary[] {id, runId, threadId, agent, mode, status, round, createdAt, files, comments}',
  },
  {
    path: 'review show',
    summary: 'One review: summary, commands and tests run, the diff with line numbers, comments, decision.',
    target: ops('reviews.get'),
    replaces: ['reviews.get'],
    json: 'Review {id, runId, threadId, status, summary, changes, commands, comments, agentVerdict, integration}',
  },
  {
    path: 'review accept',
    summary: 'Accept the work: the held run completes; --integrate also lands the thread workspace on its base.',
    target: ops('reviews.accept'),
    replaces: ['reviews.accept'],
    json: 'Review',
  },
  {
    path: 'review changes',
    summary: 'Request changes: --text and the pending line comments go to the agent, whose turn continues.',
    target: ops('reviews.requestChanges'),
    replaces: ['reviews.requestChanges'],
    json: 'Review',
  },
  {
    path: 'review reject',
    summary: 'Reject the work: the held turn ends, nothing is integrated.',
    target: ops('reviews.reject'),
    json: 'Review',
    replaces: ['reviews.reject'],
  },
  {
    path: 'review comment',
    summary: 'Comment on file:line of the reviewed diff (--old for a deleted line); it reaches the agent with the next message.',
    target: ops('reviews.comment'),
    replaces: ['reviews.comment'],
    json: 'ReviewComment {id, file, line, side, body, delivered}',
  },
  {
    path: 'envelopes create',
    summary: 'Approve a scope once for a thread (or --run): --op patterns, --path and --command globs, --max-calls, --for a duration.',
    target: ops('envelopes.create'),
    json: 'Envelope {id, threadId, runId, scope, approvedBy, expiresAt, uses}',
  },
  { path: 'envelopes list', summary: 'Active envelopes (--all for ended ones, --thread to narrow).', target: ops('envelopes.list'), json: 'Envelope[]' },
  { path: 'envelopes show', summary: 'One envelope with every call it admitted.', target: ops('envelopes.get'), json: 'Envelope', replaces: ['envelopes.get'] },
  { path: 'envelopes revoke', summary: 'End an envelope now; later calls ask again.', target: ops('envelopes.revoke'), json: 'Envelope' },
  { path: 'ps', summary: 'Every managed process: name, status, pid, command (same as `processes list`).', target: ops('processes.list'), json: 'Process[]' },
  { path: 'processes list', summary: 'Every managed process, running first.', target: ops('processes.list'), json: 'Process[]' },
  {
    path: 'processes start',
    summary: 'Start a named long-running command under the supervisor; idempotent by name.',
    target: ops('processes.start'),
    json: 'Process',
  },
  {
    path: 'processes logs',
    summary: "A process's last output lines; -f follows it until the process stops.",
    target: ops('processes.logs', 'processes.follow'),
    json: '{process, text, cursor, truncated}; -f: JSONL ProcessLogEvent',
  },
  { path: 'processes stop', summary: 'Stop a process and its process group; the record and log stay.', target: ops('processes.stop'), json: 'Process' },
  {
    path: 'processes restart',
    summary: 'Stop a process if it runs and start it again with the same settings.',
    target: ops('processes.restart'),
    json: 'Process',
  },
  {
    path: 'inbox',
    summary: 'What needs you: approvals, failures, mentions, finished runs and notifications, "needs you" first (--all: read ones too).',
    target: ops('inbox.list'),
    replaces: ['inbox.list'],
    json: '{items: AttentionItem[]}',
  },
  {
    path: 'inbox read',
    summary: 'Mark inbox items read by id, or every unread item with --all.',
    target: ops('inbox.markRead', 'inbox.markAllRead'),
    json: '{marked: number}',
  },
  {
    path: 'tools',
    summary: 'Exposed tools and resources: what plugins mark, the same list agents and MCP clients get (--include adds ids or prefix.*).',
    target: ops('tools.list'),
    replaces: ['tools.list'],
    json: '{tools: ToolDescriptor[], resources: ResourceDescriptor[]}',
  },
  {
    path: 'tool',
    summary: 'Call an exposed tool: key=value and key:=<json> pairs from its input schema, or one JSON object (- for stdin).',
    target: { kind: 'any-operation' },
    json: "the tool operation's encoded output",
    complete: 'operation',
  },
  {
    path: 'mcp serve',
    summary: 'Serve the exposed tools and resources as an MCP server on stdin/stdout (for Claude Code, Codex, any MCP client).',
    target: ops('tools.list'),
    json: 'not applicable (MCP JSON-RPC on stdout)',
    repl: false,
  },
  {
    path: 'mcp list',
    summary: 'Configured MCP servers: state, registered tool operations, last error.',
    target: ops('mcp.servers.list'),
    replaces: ['mcp.servers.list'],
    json: 'ServerStatus[]: {name, transport, target, state, error, operations, serverInfo}',
  },
  {
    path: 'mcp add',
    summary: 'Add an MCP server (`-- <command…>` or --url) whose tools become mcp.<name>.<tool> operations; --header/--env take secret:ALIAS.',
    target: ops('mcp.servers.add'),
    json: 'ServerStatus',
  },
  {
    path: 'mcp remove',
    summary: 'Remove an MCP server and unregister its tool operations (`mcp add` again to undo).',
    target: ops('mcp.servers.remove'),
    json: '{name, removed}',
  },
  {
    path: 'mcp refresh',
    summary: 'Reconnect MCP servers and re-register their tools (one server, or all).',
    target: ops('mcp.servers.refresh'),
    json: 'ServerStatus[]',
  },
  {
    path: 'code diagnostics',
    summary: 'Language-server diagnostics for the named files, errors first; files no server answered for are listed on stderr.',
    target: ops('code.diagnostics'),
    json: '{diagnostics: Diagnostic[], checked, unchecked, truncated}',
  },
  { path: 'memory note', summary: 'Save a durable note.', target: ops('memory.note'), json: 'Note' },
  { path: 'memory search', summary: 'Search notes by words, ranked by match, recency and kind.', target: ops('memory.search'), json: 'NoteHit[]' },
  {
    path: 'fleet enroll',
    summary: 'Issue a short-lived token and print the `mao worker join` command for the other machine.',
    target: ops('fleet.enroll'),
    json: 'Enrollment',
  },
  {
    path: 'fleet workers',
    summary: 'Workers connected to the coordinator, with capabilities and cached blobs.',
    target: ops('fleet.workers'),
    json: 'Worker[]',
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
  },
  {
    path: 'identity',
    summary: 'Who local calls run as: the configured participant, the federation did:key when federation is on, and project trust.',
    target: ops('runtime.info', 'installation.info'),
    json: '{participant: {id, kind}, federation: {enabled, did, url}, project, trust: TrustInfo|null}',
  },
  {
    path: 'watchtower scan',
    summary: 'Scan the watched projects (git fetch unless --offline) and print new commits and detected features per project.',
    target: ops('watchtower.scan'),
    json: 'ScanResult {scanId, at, sources: SourceScan[]}',
    repl: false,
  },
  {
    path: 'watchtower report',
    summary: 'Render the comparison (COMPARISON.md) from the current feature map: Markdown on stdout, or --write <path>.',
    target: ops('watchtower.report'),
    json: 'Report {reportId, at, markdown, written}',
  },
  {
    path: 'watchtower diff',
    summary: 'What changed since the last recorded report: commits, detected features and status changes per project.',
    target: ops('watchtower.diff'),
    json: 'WatchDiff {sinceReportId, sinceAt, sources[], statusChanges[]}',
  },
  {
    path: 'sessions sources',
    summary: 'Each archive source: enabled or not, the directories it reads (account profiles too), indexed sessions, what to do next.',
    target: ops('sessions.sources'),
    json: '{sources: SourceStatus[], enabledExternal}',
  },
  {
    path: 'sessions enable',
    summary: 'Enable a source (claude, codex, opencode, pi, maocode) so its local session files are indexed; --off disables it and drops its sessions.',
    target: ops('sessions.enable'),
    json: 'SourceStatus',
  },
  {
    path: 'sessions index',
    summary: 'Bring the index up to date: only changed files are read again (by modification time and size); --rebuild reads everything.',
    target: ops('sessions.index'),
    json: '{scanned, indexed, unchanged, removed, unsupported, failed[]}',
  },
  {
    path: 'sessions search',
    summary: 'Full-text search across archived sessions, most query words first, with redacted snippets.',
    target: ops('sessions.search'),
    json: '{hits: [{session, snippet, matches, words}], indexing}',
  },
  {
    path: 'sessions show',
    summary: 'One archived session read from its raw file: its summary and a page of redacted messages.',
    target: ops('sessions.show'),
    json: '{session, messages[], next}',
  },
  {
    path: 'sessions import',
    summary: 'Import an external session as a new maocode thread (threads.import); the raw file is not changed.',
    target: ops('sessions.import'),
    json: 'Thread',
  },
  {
    path: 'federation id',
    summary: "This installation's did:key and the URL peers reach it at; creates the key on first use.",
    target: ops('installation.info'),
    json: 'InstallationInfo',
  },
  {
    path: 'share',
    summary: 'Sign a capability for another installation and print the invitation as JSON.',
    target: ops('installation.info', 'capabilities.grant'),
    json: 'Invitation',
    complete: 'thread',
  },
  {
    path: 'accept',
    summary: 'Verify and store an invitation, so this installation can call the shared thread.',
    target: ops('capabilities.accept'),
    json: 'Invitation',
  },
  {
    path: 'pair',
    summary: 'Print a single-use pairing link and its QR code; a phone opens it and pairs through the end-to-end encrypted relay.',
    target: ops('devices.pair'),
    json: 'Pairing {id, link, qr, expiresAt, relay, rendezvous, installation, expose}',
  },
  {
    path: 'devices list',
    summary: 'Devices paired through the relay, newest first, with their exposure and last use; --all adds revoked ones.',
    target: ops('devices.list'),
    json: '{devices: Device[] {id, did, name, expose, createdAt, lastSeenAt, revokedAt}}',
  },
  {
    path: 'devices revoke',
    summary: 'Revoke a paired device: its open relay sessions close and its key and token are refused.',
    target: ops('devices.revoke'),
    json: 'Device',
  },
  {
    path: 'devices self',
    summary: 'The paired device this command runs as (through the relay); --revoke cuts it off.',
    target: ops('devices.self'),
    json: 'Device',
  },
  {
    path: 'relay status',
    summary: 'The relay URL, rendezvous id, installation did, paired devices and open pairing links.',
    target: ops('relay.status'),
    json: 'RelayStatus {relay, rendezvous, installation, connection, sessions, devices, pendingPairings}',
  },
  {
    path: 'config get',
    summary: 'Effective settings with where each value comes from (default, installation, project, thread, env); one key shows every layer.',
    target: ops('config.get'),
    json: '{settings: EffectiveSetting[]} (one key: EffectiveSetting {key, value, source, default, modified, layers, apply, note})',
  },
  {
    path: 'config set',
    summary: 'Write one setting at a scope (installation by default), validated first; says whether it applies live or at the next start.',
    target: ops('config.set'),
    json: 'SetResult {key, scope, location, previous, value, apply, restartRequired, effective, note}',
  },
  {
    path: 'config unset',
    summary: 'Remove one setting from a scope so it inherits its default again.',
    target: ops('config.unset'),
    json: 'SetResult',
  },
  {
    path: 'config diff',
    summary: 'Everything that differs from the defaults, grouped by plugin, with its source.',
    target: ops('config.diff'),
    json: '{groups: [{plugin, settings: DiffEntry[]}], count}',
  },
  {
    path: 'config search',
    summary: 'Find settings by key, plugin or description; --modified (or @modified) keeps non-defaults only.',
    target: ops('config.search'),
    json: '{hits: [{setting: EffectiveSetting, score}], total}',
  },
  {
    path: 'config schema',
    summary: "The settings registry: every plugin's settings with JSON Schema, default, scopes, live or restart.",
    target: ops('config.schema'),
    json: '{plugins: [{id, description, settings: SettingInfo[]}]}',
  },
  {
    path: 'config export',
    summary:
      'A versioned, shareable document of the non-defaults (all, --plugin or --key); secrets only as secret:ALIAS references; --share for a mao1. string.',
    target: ops('config.export'),
    json: 'ConfigExport {format, version, exportedAt, selection, settings, plugins, secrets} (JSON in every mode; --share: the string)',
  },
  {
    path: 'config import',
    summary: 'Preview an export (file, mao1. string or -) as a diff; --apply writes it after asking (--yes skips), --replace unsets what it does not name.',
    target: ops('config.import'),
    json: 'ImportResult {applied, mode, changes, unknownPlugins, missingSecrets, restartRequired, hint}',
  },
  {
    path: 'config edit',
    summary: "Open a scope's config file in $VISUAL/$EDITOR; the edit is validated before it replaces the file.",
    target: ops('config.location', 'config.write'),
    json: 'WriteResult {scope, location, changes, restartRequired}',
    repl: false,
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
  { name: 'compact', usage: '/compact', summary: "Shrink the thread's prompt now.", target: ops('context.compact') },
  { name: 'status', usage: '/status', summary: 'Runtime, thread, run, model and agent of this session.', target: ops('runtime.info') },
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
