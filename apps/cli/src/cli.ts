import { Argument, CliConfig, CliError, CliOutput, Command, Flag, GlobalFlag } from 'effect/cli'
import { Cause, Config, Effect, Layer, Logger, Option, Stdio } from 'effect'
import { commandEntry, describeCommand, visibleCommands } from './command-table.ts'
import { cliErrors, type CliFailure, type ErrorCode, errorCodes } from './errors.ts'
import type { CliRequirements } from './runtime.ts'
import { Output } from './output.ts'
import { CliSettings, type SettingsEnvironment, settingsFromArgs } from './settings.ts'

export const version = '0.0.1'

/**
 * Every command imports its implementation on demand, so a command never pays for the others' modules.
 * The runtime already renders an expected failure; this only makes the handler's error type explicit for `Command`.
 */
const run = <Module>(
  load: () => Promise<Module>,
  use: (module: Module) => Effect.Effect<unknown, unknown, CliRequirements>,
): Effect.Effect<void, CliFailure, CliRequirements> => Effect.asVoid(Effect.flatMap(Effect.promise(load), use)).pipe(Effect.mapError(cliErrors.renderError))

/** Description from the command table, so `--help`, `mao guide commands` and completion read one source. */
const described =
  (path: string) =>
  <Name extends string, Input, ContextInput, E, R>(command: Command.Command<Name, Input, ContextInput, E, R>) =>
    command.pipe(Command.withDescription(describeCommand(path)), Command.withShortDescription(commandEntry(path)?.summary ?? describeCommand(path)))

/** Mirrors the memory contract literals; the operation schemas stay the source of truth. */
const memoryScopes = ['personal', 'project', 'team'] as const
const memoryKinds = ['user', 'feedback', 'project', 'reference'] as const
const operationKinds = ['query', 'mutation', 'stream', 'subscription'] as const
const outputFormats = ['text', 'json', 'stream-json'] as const
const permissionModes = ['ask', 'auto-edit', 'full-auto'] as const
const shells = ['bash', 'zsh', 'fish'] as const
/** Mirrors `runStates` in `@maocode/runs`; the contract's `RunState` schema stays the source of truth. */
const runStates = ['queued', 'running', 'waitingApproval', 'paused', 'completed', 'failed', 'cancelled'] as const
/** Mirrors `UsageGroupBy` in `@maocode/observability`. */
const usageGroupBys = ['participant', 'thread', 'model'] as const

/** Global settings, accepted before or after any command. Their values are read from argv before parsing (`settings.ts`). */
const jsonSetting = GlobalFlag.Setting('json')({
  flag: Flag.Boolean('json').pipe(
    Flag.withDefault(false),
    Flag.withDescription('Results as JSON on stdout (the bare operation output; JSONL for streams); failures as a JSON envelope on stderr.'),
  ),
})
const quietSetting = GlobalFlag.Setting('quiet')({
  flag: Flag.Boolean('quiet').pipe(Flag.withAlias('q'), Flag.withDefault(false), Flag.withDescription('No human success output; JSON and errors unchanged.')),
})
const noColorSetting = GlobalFlag.Setting('no-color')({
  flag: Flag.Boolean('no-color').pipe(Flag.withDefault(false), Flag.withDescription('No ANSI styling (also NO_COLOR or TERM=dumb).')),
})

/** JSON input for an operation: the positional argument, `--input`, or `-` for stdin. Absent means `{}`. */
const operationInput = {
  operation: Argument.String('operation').pipe(Argument.withDescription('Operation id, e.g. threads.list (`mao ops list`).')),
  input: Argument.optional(Argument.String('input')).pipe(Argument.withDescription('JSON input, or - to read it from stdin. Defaults to {}.')),
  inputFlag: Flag.optional(Flag.String('input')).pipe(Flag.withDescription('JSON input (same as the argument); - reads stdin.')),
}

const inputOf = (config: { readonly input: Option.Option<string>; readonly inputFlag: Option.Option<string> }) =>
  Option.getOrElse(
    Option.orElse(config.inputFlag, () => config.input),
    () => '{}',
  )

const opsCall = (name: 'run' | 'watch' | 'explain') =>
  Command.make(name, operationInput, config =>
    run(
      () => import('./commands/ops.ts'),
      module => module.ops[name]({ operation: config.operation, input: inputOf(config) }),
    ),
  ).pipe(described(`ops ${name}`))

const kindFlag = Flag.optional(Flag.Literals('kind', operationKinds)).pipe(Flag.withDescription('query | mutation | stream | subscription.'))

const ops = Command.make('ops', { kind: kindFlag }, config =>
  run(
    () => import('./commands/ops.ts'),
    module => module.ops.list({ kind: Option.getOrUndefined(config.kind) }),
  ),
).pipe(
  described('ops'),
  Command.withAlias('op'),
  Command.withSubcommands([
    Command.make('list', { kind: kindFlag }, config =>
      run(
        () => import('./commands/ops.ts'),
        module => module.ops.list({ kind: Option.getOrUndefined(config.kind) }),
      ),
    ).pipe(described('ops list')),
    Command.make('describe', { operation: operationInput.operation }, config =>
      run(
        () => import('./commands/ops.ts'),
        module => module.ops.describe(config.operation),
      ),
    ).pipe(described('ops describe')),
    opsCall('run'),
    opsCall('watch'),
    opsCall('explain'),
  ]),
)

/** `MAO_THREAD_ID` / `MAO_RUN_ID` come from an agent turn's shell, so a nested call targets the turn without flags. */
const threadArgument = Argument.String('thread').pipe(
  Argument.withDescription('Thread id (default: $MAO_THREAD_ID).'),
  Argument.withFallbackConfig(Config.String('MAO_THREAD_ID')),
)
const runArgument = Argument.String('id').pipe(
  Argument.withDescription('Run id (default: $MAO_RUN_ID).'),
  Argument.withFallbackConfig(Config.String('MAO_RUN_ID')),
)

const threads = Command.make('threads').pipe(
  described('threads'),
  Command.withSubcommands([
    Command.make(
      'list',
      {
        limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Threads per page (1–200).')),
        cursor: Flag.optional(Flag.String('cursor')).pipe(Flag.withDescription('The `next` of the previous page.')),
        all: Flag.Boolean('all').pipe(Flag.withDefault(false), Flag.withDescription('Include archived threads.')),
      },
      config =>
        run(
          () => import('./commands/threads.ts'),
          module =>
            module.threads.list({
              limit: Option.getOrUndefined(config.limit),
              cursor: Option.getOrUndefined(config.cursor),
              all: config.all,
            }),
        ),
    ).pipe(described('threads list')),
    Command.make('new', { title: Argument.String('title').pipe(Argument.withDescription('Thread title.')) }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.create(config.title),
      ),
    ).pipe(described('threads new')),
    Command.make('show', { thread: threadArgument }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.show(config.thread),
      ),
    ).pipe(described('threads show')),
    Command.make(
      'search',
      {
        query: Argument.String('query').pipe(Argument.withDescription('Words to find in titles and messages.')),
        limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Maximum hits (1–100).')),
      },
      config =>
        run(
          () => import('./commands/threads.ts'),
          module => module.threads.search({ query: config.query, limit: Option.getOrUndefined(config.limit) }),
        ),
    ).pipe(described('threads search')),
    Command.make('export', { thread: threadArgument }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.export(config.thread),
      ),
    ).pipe(described('threads export')),
    Command.make('import', { source: Argument.String('file').pipe(Argument.withDescription('An export document, or - for stdin.')) }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.import(config.source),
      ),
    ).pipe(described('threads import')),
    Command.make(
      'fork',
      { thread: threadArgument, atSeq: Flag.optional(Flag.Int('at-seq')).pipe(Flag.withDescription('Keep messages up to this seq (default: all).')) },
      config =>
        run(
          () => import('./commands/threads.ts'),
          module => module.threads.fork({ thread: config.thread, atSeq: Option.getOrUndefined(config.atSeq) }),
        ),
    ).pipe(described('threads fork')),
    Command.make('remote').pipe(
      described('threads remote'),
      Command.withSubcommands([
        Command.make('list', {}, () =>
          run(
            () => import('./commands/threads.ts'),
            module => module.threads.remoteList(),
          ),
        ).pipe(described('threads remote list')),
      ]),
    ),
    Command.make(
      'rename',
      {
        thread: threadArgument,
        title: Argument.String('title').pipe(Argument.withDescription('The new title (1–200 characters).')),
      },
      config =>
        run(
          () => import('./commands/threads.ts'),
          module => module.threads.rename({ thread: config.thread, title: config.title }),
        ),
    ).pipe(described('threads rename')),
    Command.make('archive', { thread: threadArgument }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.archive(config.thread),
      ),
    ).pipe(described('threads archive')),
    Command.make('unarchive', { thread: threadArgument }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.unarchive(config.thread),
      ),
    ).pipe(described('threads unarchive')),
  ]),
)

const agentFlag = Flag.optional(Flag.String('agent')).pipe(Flag.withDescription('Agent id (default: the configured default agent).'))
const modelFlag = Flag.optional(Flag.String('model')).pipe(Flag.withDescription('Model id, e.g. anthropic/claude-sonnet-4-5 or scripted/default.'))
const yesFlag = Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Approve every parked tool call without asking.'))
const workspaceFlag = Flag.Boolean('workspace').pipe(Flag.withDefault(false), Flag.withDescription("Create the new thread's JJ workspace together with it."))

const chat = Command.make(
  'chat',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('Thread id, or "new" to create one titled from the message.')),
    message: Argument.String('message').pipe(Argument.withDescription('The message to post before the turn starts.')),
    agent: agentFlag,
    model: modelFlag,
    yes: yesFlag,
    workspace: workspaceFlag,
  },
  config =>
    run(
      () => import('./commands/chat.ts'),
      module =>
        module.runChat({
          thread: config.thread,
          message: config.message,
          agent: Option.getOrUndefined(config.agent),
          model: Option.getOrUndefined(config.model),
          yes: config.yes,
          workspace: config.workspace,
        }),
    ),
).pipe(described('chat'))

const runs = Command.make('runs').pipe(
  described('runs'),
  Command.withSubcommands([
    Command.make(
      'list',
      {
        state: Flag.optional(Flag.atMost(Flag.Literals('state', runStates), runStates.length)).pipe(
          Flag.withDescription('Only runs in this state; repeat the flag for several.'),
        ),
        kind: Flag.optional(Flag.String('kind')).pipe(Flag.withDescription('Only runs of this kind (`mao runs kinds`).')),
        thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only runs of this thread.')),
        limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Maximum runs to show (1–1000).')),
      },
      config =>
        run(
          () => import('./commands/runs.ts'),
          module => {
            const states = Option.getOrUndefined(config.state)
            return module.runs.list({
              states: states === undefined || states.length === 0 ? undefined : states,
              kind: Option.getOrUndefined(config.kind),
              threadId: Option.getOrUndefined(config.thread),
              limit: Option.getOrUndefined(config.limit),
            })
          },
        ),
    ).pipe(described('runs list')),
    Command.make('show', { runId: runArgument }, config =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.show(config.runId),
      ),
    ).pipe(described('runs show')),
    Command.make(
      'watch',
      {
        runId: Argument.optional(Argument.String('id')).pipe(Argument.withDescription('Run id; omitted follows every run.')),
        after: Flag.optional(Flag.Int('after')).pipe(Flag.withDescription('Resume after this cursor (the last `cursor` you saw).')),
      },
      config =>
        run(
          () => import('./commands/runs.ts'),
          module => module.runs.watch({ runId: Option.getOrUndefined(config.runId), after: Option.getOrUndefined(config.after) }),
        ),
    ).pipe(described('runs watch')),
    Command.make('approve', { runId: runArgument }, config =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.approve(config.runId),
      ),
    ).pipe(described('runs approve')),
    Command.make(
      'reject',
      { runId: runArgument, reason: Flag.optional(Flag.String('reason')).pipe(Flag.withDescription('Why, recorded with the rejection.')) },
      config =>
        run(
          () => import('./commands/runs.ts'),
          module => module.runs.reject({ runId: config.runId, reason: Option.getOrUndefined(config.reason) }),
        ),
    ).pipe(described('runs reject')),
    Command.make('cancel', { runId: runArgument }, config =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.cancel(config.runId),
      ),
    ).pipe(described('runs cancel')),
    Command.make('pause', { runId: runArgument }, config =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.pause(config.runId),
      ),
    ).pipe(described('runs pause')),
    Command.make(
      'resume',
      {
        runId: runArgument,
        rePin: Flag.Boolean('re-pin').pipe(
          Flag.withDefault(false),
          Flag.withDescription('Resume on the current plugins even when the run was pinned to versions this installation no longer has.'),
        ),
      },
      config =>
        run(
          () => import('./commands/runs.ts'),
          module => module.runs.resume({ runId: config.runId, rePin: config.rePin }),
        ),
    ).pipe(described('runs resume')),
    Command.make(
      'retry',
      {
        runId: runArgument,
        rePin: Flag.Boolean('re-pin').pipe(
          Flag.withDefault(false),
          Flag.withDescription('Retry on the current plugins even when the run was pinned to versions this installation no longer has.'),
        ),
      },
      config =>
        run(
          () => import('./commands/runs.ts'),
          module => module.runs.retry({ runId: config.runId, rePin: config.rePin }),
        ),
    ).pipe(described('runs retry')),
    Command.make('kinds', {}, () =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.kinds(),
      ),
    ).pipe(described('runs kinds')),
  ]),
)

const agents = Command.make('agents').pipe(
  described('agents'),
  Command.withSubcommands([
    Command.make('list', {}, () =>
      run(
        () => import('./commands/agents.ts'),
        module => module.agents.list(),
      ),
    ).pipe(described('agents list')),
    Command.make('show', { id: Argument.String('id').pipe(Argument.withDescription('Agent id (`mao agents list`).')) }, config =>
      run(
        () => import('./commands/agents.ts'),
        module => module.agents.show(config.id),
      ),
    ).pipe(described('agents show')),
  ]),
)

const models = Command.make('models').pipe(
  described('models'),
  Command.withSubcommands([
    Command.make('list', { provider: Flag.optional(Flag.String('provider')).pipe(Flag.withDescription('Only models from this provider.')) }, config =>
      run(
        () => import('./commands/models.ts'),
        module => module.models.list({ provider: Option.getOrUndefined(config.provider) }),
      ),
    ).pipe(described('models list')),
  ]),
)

const usageFlags = {
  by: Flag.optional(Flag.Literals('by', usageGroupBys)).pipe(Flag.withDescription('Group by participant (default), thread or model.')),
  since: Flag.optional(Flag.String('since')).pipe(
    Flag.withDescription('Only calls since this moment: a duration (7d, 24h, 90m, 2w) or an ISO date such as 2026-11-01.'),
  ),
}

const usageReport = (config: { readonly by: Option.Option<(typeof usageGroupBys)[number]>; readonly since: Option.Option<string> }) =>
  run(
    () => import('./commands/usage.ts'),
    module => module.usage.report({ by: Option.getOrUndefined(config.by), since: Option.getOrUndefined(config.since) }),
  )

// The handler comes before `withSubcommands` (same rule as `ops`): `mao usage` and `mao usage report` are one command.
const usage = Command.make('usage', usageFlags, usageReport).pipe(
  described('usage'),
  Command.withSubcommands([Command.make('report', usageFlags, usageReport).pipe(described('usage report'))]),
)

const decisions = Command.make(
  'decisions',
  { limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Most recent verdicts to show (default 20, at most the ring capacity).')) },
  config =>
    run(
      () => import('./commands/decisions.ts'),
      module => module.decisions.recent(Option.getOrUndefined(config.limit)),
    ),
).pipe(described('decisions'))

const serve = Command.make(
  'serve',
  { port: Flag.optional(Flag.Int('port')).pipe(Flag.withDescription('Port to bind instead of server.port from config.')) },
  config =>
    run(
      () => import('./commands/serve.ts'),
      module => module.runServe({ port: Option.getOrUndefined(config.port) }),
    ),
).pipe(described('serve'))

const plugins = Command.make('plugins').pipe(
  described('plugins'),
  Command.withSubcommands([
    Command.make('history', {}, () =>
      run(
        () => import('./commands/plugins.ts'),
        module => module.runPluginsHistory(),
      ),
    ).pipe(described('plugins history')),
    Command.make(
      'revert',
      {
        id: Argument.Int('id').pipe(Argument.withDescription('History entry id from `mao plugins history`.')),
        restoreFiles: Flag.Boolean('restore-files').pipe(
          Flag.withDefault(false),
          Flag.withDescription('Overwrite the plugin files on disk with that version (needed after a restart).'),
        ),
      },
      config =>
        run(
          () => import('./commands/plugins.ts'),
          module => module.runPluginsRevert({ id: config.id, restoreFiles: config.restoreFiles }),
        ),
    ).pipe(described('plugins revert')),
  ]),
)

const workspaces = Command.make('workspaces').pipe(
  described('workspaces'),
  Command.withSubcommands([
    Command.make('list', {}, () =>
      run(
        () => import('./commands/workspaces.ts'),
        module => module.workspaces.list(),
      ),
    ).pipe(described('workspaces list')),
    Command.make('integrate', { thread: threadArgument }, config =>
      run(
        () => import('./commands/workspaces.ts'),
        module => module.workspaces.integrate(config.thread),
      ),
    ).pipe(described('workspaces integrate')),
    Command.make(
      'recipe',
      {
        thread: Argument.optional(Argument.String('thread')).pipe(
          Argument.withDescription('Thread id (default: $MAO_THREAD_ID; none previews a new workspace of this project).'),
        ),
      },
      config =>
        run(
          () => import('./commands/workspaces.ts'),
          module => module.workspaces.recipe(Option.getOrUndefined(config.thread)),
        ),
    ).pipe(described('workspaces recipe')),
  ]),
)

const yesTrustFlag = Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Trust without asking (scripts, CI).'))

const trust = Command.make('trust', { yes: yesTrustFlag }, config =>
  run(
    () => import('./commands/trust.ts'),
    module => module.trust.grant({ yes: config.yes }),
  ),
).pipe(
  described('trust'),
  Command.withSubcommands([
    Command.make('status', {}, () =>
      run(
        () => import('./commands/trust.ts'),
        module => module.trust.status(),
      ),
    ).pipe(described('trust status')),
    Command.make('revoke', {}, () =>
      run(
        () => import('./commands/trust.ts'),
        module => module.trust.revoke(),
      ),
    ).pipe(described('trust revoke')),
  ]),
)

const checkpointArgument = Argument.String('checkpoint').pipe(Argument.withDescription('Checkpoint id from `mao checkpoints list`.'))

const checkpoints = Command.make('checkpoints').pipe(
  described('checkpoints'),
  Command.withSubcommands([
    Command.make(
      'list',
      { thread: threadArgument, limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Most recent checkpoints to show (1–500).')) },
      config =>
        run(
          () => import('./commands/checkpoints.ts'),
          module => module.checkpoints.list({ thread: config.thread, limit: Option.getOrUndefined(config.limit) }),
        ),
    ).pipe(described('checkpoints list')),
    Command.make('diff', { checkpoint: checkpointArgument }, config =>
      run(
        () => import('./commands/checkpoints.ts'),
        module => module.checkpoints.diff(config.checkpoint),
      ),
    ).pipe(described('checkpoints diff')),
    Command.make(
      'rewind',
      {
        checkpoint: checkpointArgument,
        files: Flag.Boolean('files').pipe(Flag.withDefault(false), Flag.withDescription('Restore the files only (default: files and conversation).')),
        conversation: Flag.Boolean('conversation').pipe(
          Flag.withDefault(false),
          Flag.withDescription('Fork the thread at the checkpoint only (default: files and conversation).'),
        ),
        yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Rewind without asking; required without a terminal.')),
      },
      config =>
        run(
          () => import('./commands/checkpoints.ts'),
          module => module.checkpoints.rewind({ checkpointId: config.checkpoint, files: config.files, conversation: config.conversation, yes: config.yes }),
        ),
    ).pipe(described('checkpoints rewind')),
  ]),
)

const processName = Argument.String('name').pipe(Argument.withDescription('Process name (`mao ps` lists them).'))

const ps = Command.make('ps', {}, () =>
  run(
    () => import('./commands/processes.ts'),
    module => module.processes.list(),
  ),
).pipe(described('ps'))

const processes = Command.make('processes').pipe(
  described('processes'),
  Command.withSubcommands([
    Command.make('list', {}, () =>
      run(
        () => import('./commands/processes.ts'),
        module => module.processes.list(),
      ),
    ).pipe(described('processes list')),
    Command.make(
      'start',
      {
        name: processName,
        command: Argument.variadic(Argument.String('command')).pipe(Argument.withDescription('The command line, run with /bin/sh -c (quote it).')),
        cwd: Flag.optional(Flag.String('cwd')).pipe(Flag.withDescription('Working directory (default: the project).')),
      },
      config =>
        run(
          () => import('./commands/processes.ts'),
          module => module.processes.start({ name: config.name, command: config.command.join(' '), cwd: Option.getOrUndefined(config.cwd) }),
        ),
    ).pipe(described('processes start')),
    Command.make(
      'logs',
      {
        name: processName,
        follow: Flag.Boolean('follow').pipe(
          Flag.withAlias('f'),
          Flag.withDefault(false),
          Flag.withDescription('Keep printing new output until the process stops.'),
        ),
        tail: Flag.optional(Flag.Int('tail')).pipe(Flag.withDescription('Lines from the end (default 200).')),
      },
      config =>
        run(
          () => import('./commands/processes.ts'),
          module => module.processes.logs({ name: config.name, follow: config.follow, tail: Option.getOrUndefined(config.tail) }),
        ),
    ).pipe(described('processes logs')),
    Command.make('stop', { name: processName }, config =>
      run(
        () => import('./commands/processes.ts'),
        module => module.processes.stop(config.name),
      ),
    ).pipe(described('processes stop')),
    Command.make('restart', { name: processName }, config =>
      run(
        () => import('./commands/processes.ts'),
        module => module.processes.restart(config.name),
      ),
    ).pipe(described('processes restart')),
  ]),
)

const inbox = Command.make('inbox', { all: Flag.Boolean('all').pipe(Flag.withDefault(false), Flag.withDescription('Include read items.')) }, config =>
  run(
    () => import('./commands/inbox.ts'),
    module => module.inbox.list({ all: config.all }),
  ),
).pipe(
  described('inbox'),
  Command.withSubcommands([
    Command.make(
      'read',
      {
        ids: Argument.variadic(Argument.String('id')).pipe(Argument.withDescription('Item ids from `mao inbox`.')),
        all: Flag.Boolean('all').pipe(Flag.withDefault(false), Flag.withDescription('Mark every unread item read.')),
      },
      config =>
        run(
          () => import('./commands/inbox.ts'),
          module => module.inbox.read({ ids: config.ids, all: config.all }),
        ),
    ).pipe(described('inbox read')),
  ]),
)

const code = Command.make('code').pipe(
  described('code'),
  Command.withSubcommands([
    Command.make(
      'diagnostics',
      {
        paths: Argument.variadic(Argument.String('paths')).pipe(Argument.withDescription('Files to check, relative to the project.')),
        timeoutMs: Flag.optional(Flag.Int('timeout-ms')).pipe(Flag.withDescription('Wait per file for the language server (default 3000).')),
      },
      config =>
        run(
          () => import('./commands/code.ts'),
          module => module.code.diagnostics({ paths: config.paths, timeoutMs: Option.getOrUndefined(config.timeoutMs) }),
        ),
    ).pipe(described('code diagnostics')),
  ]),
)

const serverUrlFlag = Flag.optional(Flag.String('url')).pipe(
  Flag.withDescription('`mao serve` address when it is not server.host:server.port (for example after `mao serve --port 0`).'),
)

const fleet = Command.make('fleet').pipe(
  described('fleet'),
  Command.withSubcommands([
    Command.make('enroll', { url: serverUrlFlag }, config =>
      run(
        () => import('./commands/fleet.ts'),
        module => module.fleet.enroll({ url: Option.getOrUndefined(config.url) }),
      ),
    ).pipe(described('fleet enroll')),
    Command.make('workers', { url: serverUrlFlag }, config =>
      run(
        () => import('./commands/fleet.ts'),
        module => module.fleet.workers({ url: Option.getOrUndefined(config.url) }),
      ),
    ).pipe(described('fleet workers')),
  ]),
)

const commaList = (value: string) =>
  value
    .split(',')
    .map(item => item.trim())
    .filter(item => item.length > 0)

const worker = Command.make('worker').pipe(
  described('worker'),
  Command.withSubcommands([
    Command.make(
      'join',
      {
        url: Argument.String('url').pipe(Argument.withDescription('Coordinator WebSocket URL from `mao fleet enroll`.')),
        token: Flag.String('token').pipe(
          Flag.withDescription('Enrollment token from `mao fleet enroll`; falls back to MAOCODE_ENROLLMENT_TOKEN.'),
          Flag.withFallbackConfig(Config.String('MAOCODE_ENROLLMENT_TOKEN')),
        ),
        id: Flag.optional(Flag.String('id')).pipe(Flag.withDescription('Worker id, unique per coordinator (default: a random one).')),
        slots: Flag.Int('slots').pipe(Flag.withDefault(1), Flag.withDescription('Concurrent test processes this worker runs (default 1).')),
        home: Flag.optional(Flag.String('home')).pipe(Flag.withDescription('Blob cache and materialized snapshots (default: under TMPDIR).')),
        tools: Flag.optional(Flag.String('tools')).pipe(Flag.withDescription('Comma-separated advertised tools (default: node).')),
      },
      config =>
        run(
          () => import('./commands/worker.ts'),
          module =>
            module.join({
              url: config.url,
              token: config.token,
              id: Option.getOrUndefined(config.id),
              slots: config.slots,
              home: Option.getOrUndefined(config.home),
              tools: Option.getOrUndefined(Option.map(config.tools, commaList)),
            }),
        ),
    ).pipe(described('worker join')),
  ]),
)

const tests = Command.make('tests').pipe(
  described('tests'),
  Command.withSubcommands([
    Command.make(
      'run',
      {
        files: Argument.variadic(Argument.String('files')).pipe(Argument.withDescription('Test files, relative to --workspace (or the server project).')),
        workspace: Flag.optional(Flag.String('workspace')).pipe(Flag.withDescription('Snapshot root passed to tests.plan/tests.run.')),
        remote: Flag.Boolean('remote').pipe(Flag.withDefault(false), Flag.withDescription('Require worker placement instead of letting tests.plan decide.')),
        slots: Flag.Int('slots').pipe(Flag.withDefault(1), Flag.withDescription('Concurrent test processes when work falls back to the server.')),
        url: serverUrlFlag,
      },
      config =>
        run(
          () => import('./commands/tests.ts'),
          module =>
            module.run({
              files: config.files,
              workspace: Option.getOrUndefined(config.workspace),
              remote: config.remote,
              slots: config.slots,
              url: Option.getOrUndefined(config.url),
            }),
        ),
    ).pipe(described('tests run')),
  ]),
)

const federation = Command.make('federation').pipe(
  described('federation'),
  Command.withSubcommands([
    Command.make('id', {}, () =>
      run(
        () => import('./commands/federation.ts'),
        module => module.federation.id(),
      ),
    ).pipe(described('federation id')),
  ]),
)

const share = Command.make(
  'share',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('Thread id (or owner-keyed mao:// resource id) this installation hosts.')),
    grantee: Flag.String('with').pipe(Flag.withDescription("The other participant's did:key (mao ops run identities.ensure on their installation).")),
    ops: Flag.String('ops').pipe(Flag.withDefault('send,list,watch'), Flag.withDescription('Comma-separated operations: send, list, watch.')),
  },
  config =>
    run(
      () => import('./commands/federation.ts'),
      module => module.federation.share({ thread: config.thread, grantee: config.grantee, operations: commaList(config.ops) }),
    ),
).pipe(described('share'))

const accept = Command.make(
  'accept',
  { invitation: Argument.String('invitation').pipe(Argument.withDescription('The invitation JSON `mao share` printed.')) },
  config =>
    run(
      () => import('./commands/federation.ts'),
      module => module.federation.accept(config.invitation),
    ),
).pipe(described('accept'))

const memory = Command.make('memory').pipe(
  described('memory'),
  Command.withSubcommands([
    Command.make(
      'note',
      {
        text: Argument.String('text').pipe(Argument.withDescription('The note; credential shapes are redacted before storage.')),
        scope: Flag.Literals('scope', memoryScopes).pipe(Flag.withDefault('project'), Flag.withDescription('personal | project | team.')),
        kind: Flag.Literals('kind', memoryKinds).pipe(Flag.withDefault('project'), Flag.withDescription('user | feedback | project | reference.')),
        tags: Flag.String('tags').pipe(Flag.withDefault(''), Flag.withDescription('Comma-separated tags.')),
      },
      config =>
        run(
          () => import('./commands/memory.ts'),
          module => module.memory.note({ text: config.text, scope: config.scope, kind: config.kind, tags: commaList(config.tags) }),
        ),
    ).pipe(described('memory note')),
    Command.make(
      'search',
      {
        query: Argument.String('query').pipe(Argument.withDescription('Words to look for (an identifier, a file name, a few keywords).')),
        scope: Flag.optional(Flag.Literals('scope', memoryScopes)).pipe(Flag.withDescription('personal | project | team.')),
        limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Maximum hits (1–50).')),
      },
      config =>
        run(
          () => import('./commands/memory.ts'),
          module => module.memory.search({ query: config.query, scope: Option.getOrUndefined(config.scope), limit: Option.getOrUndefined(config.limit) }),
        ),
    ).pipe(described('memory search')),
  ]),
)

const status = Command.make('status', {}, () =>
  run(
    () => import('./commands/status.ts'),
    module => module.runStatus(),
  ),
).pipe(described('status'))

const guide = Command.make(
  'guide',
  {
    chapter: Argument.optional(Argument.String('chapter')).pipe(Argument.withDescription('A chapter, or `commands` for the command table.')),
    group: Argument.optional(Argument.String('group')).pipe(Argument.withDescription('With `commands`: one command group.')),
  },
  config =>
    run(
      () => import('./commands/guide.ts'),
      module => module.runGuide({ chapter: Option.getOrUndefined(config.chapter), group: Option.getOrUndefined(config.group) }),
    ),
).pipe(described('guide'))

const completions = Command.make('completions', { shell: Argument.Literals('shell', shells).pipe(Argument.withDescription('bash | zsh | fish.')) }, config =>
  run(
    () => import('./commands/completion-scripts.ts'),
    module => module.printScript(config.shell),
  ),
).pipe(described('completions'))

const repl = Command.make(
  'repl',
  { agent: agentFlag, model: modelFlag, resume: Flag.optional(Flag.String('resume')).pipe(Flag.withDescription('Open this thread.')) },
  config =>
    run(
      () => import('./commands/repl.ts'),
      module =>
        module.runRepl({
          agent: Option.getOrUndefined(config.agent),
          model: Option.getOrUndefined(config.model),
          thread: Option.getOrUndefined(config.resume),
          initialPrompt: undefined,
        }),
    ),
).pipe(described('repl'))

/** Bare `mao` and `mao -p`: the REPL on a terminal, one headless turn with -p, help otherwise (plan 13 decision 1). */
const root = {
  prompt: Argument.optional(Argument.String('prompt')).pipe(
    Argument.withDescription('With -p: the prompt (- or omitted: read stdin). On a terminal: the first REPL message.'),
  ),
  print: Flag.Boolean('print').pipe(Flag.withAlias('p'), Flag.withDefault(false), Flag.withDescription('Headless: run one turn and print the result.')),
  outputFormat: Flag.Literals('output-format', outputFormats).pipe(Flag.withDefault('text'), Flag.withDescription('-p output: text | json | stream-json.')),
  continueLast: Flag.Boolean('continue').pipe(
    Flag.withAlias('c'),
    Flag.withDefault(false),
    Flag.withDescription('Continue the most recent thread of this project.'),
  ),
  resume: Flag.optional(Flag.String('resume')).pipe(Flag.withAlias('r'), Flag.withDescription('Continue this thread id.')),
  agent: agentFlag,
  model: modelFlag,
  yes: yesFlag,
  permissionMode: Flag.optional(Flag.Literals('permission-mode', permissionModes)).pipe(
    Flag.withDescription("Set the thread's approval mode first (approvals.setMode): ask | auto-edit | full-auto."),
  ),
  workspace: workspaceFlag,
  jsonSchema: Flag.optional(Flag.String('json-schema')).pipe(
    Flag.withDescription('JSON Schema (inline or a file) the final answer must match: structured_output.'),
  ),
  includePartialMessages: Flag.Boolean('include-partial-messages').pipe(
    Flag.withDefault(false),
    Flag.withDescription('stream-json: also emit reasoning deltas and run activity events.'),
  ),
}

const visibleNames = [...new Set(visibleCommands.map(entry => entry.path.split(' ')[0] ?? '').filter(name => name.length > 0))]

/** A word that is neither a command nor a -p prompt: say what was probably meant instead of starting a turn. */
const unknownCommand = (word: string) => {
  const close = visibleNames.filter(name => name.startsWith(word.slice(0, 2)) || word.startsWith(name.slice(0, 3)))
  return cliErrors.failure(
    `unknown command ${word}`,
    `${close.length === 0 ? '' : `Did you mean ${close.join(', ')}? `}Run \`mao --help\` for the commands, or \`mao -p "${word}"\` to send it as a prompt.`,
    'unknown_command',
  )
}

const rootHandler = (config: {
  readonly prompt: Option.Option<string>
  readonly print: boolean
  readonly outputFormat: (typeof outputFormats)[number]
  readonly continueLast: boolean
  readonly resume: Option.Option<string>
  readonly agent: Option.Option<string>
  readonly model: Option.Option<string>
  readonly yes: boolean
  readonly permissionMode: Option.Option<(typeof permissionModes)[number]>
  readonly workspace: boolean
  readonly jsonSchema: Option.Option<string>
  readonly includePartialMessages: boolean
}) =>
  Effect.gen(function* () {
    const prompt = Option.getOrUndefined(config.prompt)
    if (config.print)
      return yield* run(
        () => import('./commands/headless.ts'),
        module =>
          module.runHeadless({
            prompt,
            outputFormat: config.outputFormat,
            continueLast: config.continueLast,
            resume: Option.getOrUndefined(config.resume),
            agent: Option.getOrUndefined(config.agent),
            model: Option.getOrUndefined(config.model),
            yes: config.yes,
            permissionMode: Option.getOrUndefined(config.permissionMode),
            workspace: config.workspace,
            jsonSchema: Option.getOrUndefined(config.jsonSchema),
            includePartialMessages: config.includePartialMessages,
          }),
      )
    const stdio = yield* Stdio.Stdio
    const interactive = (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal)
    if (!interactive) {
      if (prompt !== undefined) return yield* unknownCommand(prompt)
      return yield* new CliError.ShowHelp({ commandPath: ['mao'], errors: [] })
    }
    return yield* run(
      () => import('./commands/repl.ts'),
      module =>
        module.runRepl({
          agent: Option.getOrUndefined(config.agent),
          model: Option.getOrUndefined(config.model),
          thread: Option.getOrUndefined(config.resume),
          initialPrompt: prompt,
        }),
    )
  })

// `withHandler` must come before `withSubcommands`: the later combinator owns parsing, and a handler added after the
// subcommands would be the one that always runs (effect/cli 4.1.5).
export const cli = Command.make('mao', root, rootHandler).pipe(
  Command.withDescription(describeCommand('')),
  Command.withGlobalFlags([jsonSetting, quietSetting, noColorSetting]),
  Command.withSubcommands([
    status,
    ops,
    threads,
    chat,
    runs,
    agents,
    models,
    usage,
    decisions,
    repl,
    guide,
    completions,
    serve,
    plugins,
    workspaces,
    trust,
    checkpoints,
    ps,
    processes,
    inbox,
    code,
    memory,
    fleet,
    worker,
    tests,
    federation,
    share,
    accept,
  ]),
)

const usageCodes: Readonly<Record<string, ErrorCode>> = {
  UnrecognizedOption: 'unknown_option',
  DuplicateOption: 'invalid_value',
  MissingOption: 'missing_required',
  MissingArgument: 'missing_required',
  UnexpectedArgument: 'unexpected_argument',
  InvalidValue: 'invalid_value',
  UnknownSubcommand: 'unknown_command',
  ValidationError: 'invalid_value',
}

/** effect/cli's parse errors become the same `CliFailure` every other error is: one renderer, exit 2. */
const fromParseError = (error: CliError.ShowHelp) =>
  Effect.gen(function* () {
    const formatter = yield* CliOutput.Formatter
    const [first] = error.errors
    const path = error.commandPath.join(' ')
    const message = error.errors
      .map(each =>
        formatter
          .formatCliError(each)
          .replace(/^\s*(?:error:\s*)?/iu, '')
          .trim(),
      )
      .join('; ')
    return cliErrors.failure(
      message.length === 0 ? `invalid invocation of ${path}` : message,
      `Run \`${path} --help\` for its arguments and flags; \`mao guide commands\` lists every command.`,
      usageCodes[first?._tag ?? ''] ?? 'invalid_value',
    )
  })

/** Help and version go to stdout through `Output`; invalid invocations are rendered by `main` from the failure. */
const presenterFor = (out: typeof Output.Service) =>
  CliOutput.layerPresenter({
    present: event =>
      Effect.gen(function* () {
        const formatter = yield* CliOutput.Formatter
        if (event._tag === 'Help') return yield* out.line(formatter.formatHelpDoc(event.helpDoc))
        if (event._tag === 'Version') return yield* out.line(`${event.name} ${event.version}`)
      }),
  })

export interface RunCliOptions {
  /** Defaults: not a terminal, so no color (tests). `main.ts` passes the process's real answers. */
  readonly environment?: SettingsEnvironment
}

/**
 * The `mao` command line. Effect log records (plugin-load warnings, failed boot recovery) are diagnostics: stderr,
 * never results. Usage errors and help become a `CliFailure` / success here, so `main` owns every exit code.
 */
export const runCli = (args: ReadonlyArray<string>, options: RunCliOptions = {}) => {
  const settings = settingsFromArgs(args, options.environment ?? { stdoutIsTerminal: false, noColor: false, dumbTerminal: false })
  return Effect.gen(function* () {
    if (args[0] === '__complete') {
      const words = args[1] === '--' ? args.slice(2) : args.slice(1)
      const module = yield* Effect.promise(() => import('./commands/completions.ts'))
      return yield* module.completions.printCandidates({ command: cli, words })
    }
    const out = yield* Output
    const formatter = CliOutput.defaultFormatter({ colors: settings.color })
    return yield* Command.runWith(cli, { version })(args).pipe(
      Effect.catchIf(CliError.isCliError, error =>
        error._tag === 'ShowHelp' && error.errors.length === 0
          ? Effect.void
          : error._tag === 'ShowHelp'
            ? Effect.flatMap(fromParseError(error), Effect.fail)
            : Effect.fail(cliErrors.failure(error.message, 'Run `mao --help`.', 'invalid_value')),
      ),
      Effect.provide(Layer.mergeAll(presenterFor(out), CliOutput.layer(formatter), CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }))),
      Effect.provideService(CliOutput.Formatter, formatter),
    )
  }).pipe(Effect.provideService(Logger.LogToStderr, true), Effect.provideService(CliSettings, settings))
}

/**
 * Runs the CLI and returns the process exit code: 0, or the failure's code after rendering it on stderr — the JSON
 * envelope with `--json` (and headless json/stream-json), `error:`/`hint:` lines otherwise. stdout never holds an error.
 */
export const runMain = (args: ReadonlyArray<string>, options: RunCliOptions = {}): Effect.Effect<number, never, CliRequirements> =>
  Effect.gen(function* () {
    const settings = settingsFromArgs(args, options.environment ?? { stdoutIsTerminal: false, noColor: false, dumbTerminal: false })
    const out = yield* Output
    const exit = yield* Effect.exit(runCli(args, options))
    if (exit._tag === 'Success') return 0
    const failure = Cause.findErrorOption(exit.cause).pipe(Option.map(cliErrors.renderError))
    if (Option.isNone(failure)) {
      if (Cause.hasInterruptsOnly(exit.cause)) return errorCodes.cancelled
      yield* out.status(`error: ${Cause.pretty(exit.cause)}`)
      return 1
    }
    const error = failure.value
    if (settings.json) yield* out.status(JSON.stringify(cliErrors.envelope(error)))
    else yield* out.status(`error: ${error.message}\nhint: ${error.hint}`)
    return cliErrors.exitCodeOf(error)
  })
