import { Argument, CliConfig, CliError, CliOutput, Command, Flag, GlobalFlag } from 'effect/cli'
import { Cause, Config, Effect, Layer, Logger, Option, Stdio } from 'effect'
import { commandEntry, describeCommand, visibleCommands } from './command-table.ts'
import { type Generated, generatedCommands } from './exposed/commands.ts'
import { generatedFor } from './exposed/load.ts'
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
const permissionModes = ['ask', 'auto-edit', 'full-access', 'full-auto'] as const
const shells = ['bash', 'zsh', 'fish'] as const
/** Mirrors `runStates` in `@maocode/runs`; the contract's `RunState` schema stays the source of truth. */
const runStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused', 'completed', 'failed', 'cancelled'] as const
/** Mirrors `wakeSources` in `@maocode/triggers`. */
const wakeSources = ['timer', 'cron', 'run', 'thread', 'process', 'tests', 'event', 'poll', 'script', 'pr', 'webhook'] as const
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
    Command.make(
      'exposed',
      {
        refresh: Flag.Boolean('refresh').pipe(
          Flag.withDefault(false),
          Flag.withDescription('Boot the runtime and rewrite the manifest now (it is rebuilt on its own when a config, trust or plugin file changes).'),
        ),
      },
      config =>
        run(
          () => import('./exposed/report.ts'),
          module => module.exposedReport({ refresh: config.refresh }),
        ),
    ).pipe(described('ops exposed')),
  ]),
)

/** `MAO_THREAD_ID` / `MAO_RUN_ID` come from an agent turn's shell, so a nested call targets the turn without flags. */
const threadArgument = Argument.String('thread').pipe(
  Argument.withDescription('Thread id (default: $MAO_THREAD_ID).'),
  Argument.withFallbackConfig(Config.String('MAO_THREAD_ID')),
)
/** Mirrors `messages.list`'s `order` literals; the contract stays the source of truth. */
const messageOrders = ['asc', 'desc'] as const
const messageTextArgument = Argument.String('text').pipe(Argument.withDescription('The message text, or - to read it from stdin.'))

const runArgument = Argument.String('id').pipe(
  Argument.withDescription('Run id (default: $MAO_RUN_ID).'),
  Argument.withFallbackConfig(Config.String('MAO_RUN_ID')),
)

const threads = (generated: Generated) =>
  Command.make('threads').pipe(
    described('threads'),
    generatedCommands.withGenerated(generated, 'threads', [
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
        generatedCommands.withGenerated(generated, 'threads remote', [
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
      Command.make(
        'messages',
        {
          thread: threadArgument,
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Messages per page (1–500, default 50).')),
          cursor: Flag.optional(Flag.Int('cursor')).pipe(Flag.withDescription('The `next` of the previous page (a message seq).')),
          order: Flag.optional(Flag.Literals('order', messageOrders)).pipe(Flag.withDescription('asc (oldest first, default) | desc (newest first).')),
        },
        config =>
          run(
            () => import('./commands/thread-messages.ts'),
            module =>
              module.threadMessages.messages({
                thread: config.thread,
                limit: Option.getOrUndefined(config.limit),
                cursor: Option.getOrUndefined(config.cursor),
                order: Option.getOrUndefined(config.order),
              }),
          ),
      ).pipe(described('threads messages')),
      Command.make('send', { thread: Argument.String('thread').pipe(Argument.withDescription('Thread id.')), text: messageTextArgument }, config =>
        run(
          () => import('./commands/thread-messages.ts'),
          module => module.threadMessages.send({ thread: config.thread, text: config.text }),
        ),
      ).pipe(described('threads send')),
      Command.make(
        'tail',
        {
          thread: threadArgument,
          cursor: Flag.optional(Flag.Int('cursor')).pipe(
            Flag.withDescription('Start after this message seq (the last one you saw); default: the whole thread.'),
          ),
          pollMs: Flag.Int('poll-ms').pipe(
            Flag.withDefault(1000),
            Flag.withDescription('How often to read messages other processes posted, in milliseconds (default 1000).'),
          ),
        },
        config =>
          run(
            () => import('./commands/thread-messages.ts'),
            module => module.threadMessages.tail({ thread: config.thread, cursor: Option.getOrUndefined(config.cursor), pollMs: config.pollMs }),
          ),
      ).pipe(described('threads tail')),
      Command.make(
        'steer',
        {
          thread: Argument.String('thread').pipe(Argument.withDescription('Thread id.')),
          text: messageTextArgument,
          now: Flag.Boolean('now').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Interrupt the model call (and an interruptible tool) in flight and start the next step with the message.'),
          ),
        },
        config =>
          run(
            () => import('./commands/thread-messages.ts'),
            module => module.threadMessages.steer({ thread: config.thread, text: config.text, now: config.now }),
          ),
      ).pipe(described('threads steer')),
      Command.make(
        'interrupt',
        { thread: threadArgument, reason: Flag.optional(Flag.String('reason')).pipe(Flag.withDescription('Why, recorded on the cancelled run.')) },
        config =>
          run(
            () => import('./commands/thread-messages.ts'),
            module => module.threadMessages.interrupt({ thread: config.thread, reason: Option.getOrUndefined(config.reason) }),
          ),
      ).pipe(described('threads interrupt')),
      Command.make('digest', { thread: threadArgument }, config =>
        run(
          () => import('./commands/thread-messages.ts'),
          module => module.threadMessages.digest(config.thread),
        ),
      ).pipe(described('threads digest')),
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

const runs = (generated: Generated) =>
  Command.make('runs').pipe(
    described('runs'),
    generatedCommands.withGenerated(generated, 'runs', [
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

const agents = (generated: Generated) =>
  Command.make('agents').pipe(
    described('agents'),
    generatedCommands.withGenerated(generated, 'agents', [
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

const models = (generated: Generated) =>
  Command.make('models').pipe(
    described('models'),
    generatedCommands.withGenerated(generated, 'models', [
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
const usage = (generated: Generated) =>
  Command.make('usage', usageFlags, usageReport).pipe(
    described('usage'),
    generatedCommands.withGenerated(generated, 'usage', [Command.make('report', usageFlags, usageReport).pipe(described('usage report'))]),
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

/** Mirrors the budgets contract literals; the operation schemas stay the source of truth. */
const budgetScopes = ['installation', 'project', 'thread', 'agent', 'participant', 'trigger', 'run'] as const
const budgetMetrics = ['costMicros', 'tokens', 'calls', 'wallMillis', 'quotaPercent'] as const
const budgetWindows = ['run', 'day', 'week', 'month', 'rolling', 'total'] as const
const budgetsModule = () => import('./commands/budgets.ts')
const budgetArgument = Argument.String('id').pipe(Argument.withDescription('Budget id (`mao budgets list`).'))
const budgetSubject = Flag.optional(Flag.String('subject')).pipe(
  Flag.withDescription('The project, thread, agent, participant, trigger or root run id; omitted: the budget applies to each one on its own.'),
)
const budgetStatusFlags = {
  id: Flag.optional(Flag.String('id')).pipe(Flag.withDescription('Only this budget.')),
  thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only the budgets a call on this thread counts against.')),
}
const budgetsStatusCommand = (config: { readonly id: Option.Option<string>; readonly thread: Option.Option<string> }) =>
  run(budgetsModule, module => module.budgets.status({ id: Option.getOrUndefined(config.id), thread: Option.getOrUndefined(config.thread) }))

// The handler comes before `withSubcommands` (same rule as `usage`): `mao budgets` and `mao budgets status` are one command.
const budgets = (generated: Generated) =>
  Command.make('budgets', budgetStatusFlags, budgetsStatusCommand).pipe(
    described('budgets'),
    generatedCommands.withGenerated(generated, 'budgets', [
      Command.make('status', budgetStatusFlags, budgetsStatusCommand).pipe(described('budgets status')),
      Command.make('list', {}, () => run(budgetsModule, module => module.budgets.list())).pipe(described('budgets list')),
      Command.make('show', { id: budgetArgument }, config => run(budgetsModule, module => module.budgets.show(config.id))).pipe(described('budgets show')),
      Command.make(
        'set',
        {
          id: budgetArgument,
          scope: Flag.optional(Flag.Literals('scope', budgetScopes)).pipe(Flag.withDescription(`${budgetScopes.join(' | ')}.`)),
          subject: budgetSubject,
          metric: Flag.optional(Flag.Literals('metric', budgetMetrics)).pipe(Flag.withDescription(`${budgetMetrics.join(' | ')}.`)),
          window: Flag.optional(Flag.Literals('window', budgetWindows)).pipe(Flag.withDescription(`${budgetWindows.join(' | ')} (calendar windows are UTC).`)),
          rollingMinutes: Flag.optional(Flag.Int('rolling-minutes')).pipe(Flag.withDescription('Length of a rolling window.')),
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('In the metric unit: micro-dollars, tokens, calls, milliseconds or percent.')),
          alertPercent: Flag.optional(Flag.Int('alert')).pipe(Flag.withDescription('Percent of the limit that sends one inbox alert per window (default 80).')),
          pausePercent: Flag.optional(Flag.Int('pause')).pipe(Flag.withDescription('Percent of the limit that pauses running runs in scope (default 100).')),
          onExceed: Flag.optional(Flag.Literals('on-exceed', ['deny', 'ask'] as const)).pipe(
            Flag.withDescription('A call over the limit is refused (deny, default) or held for approval (ask).'),
          ),
          account: Flag.optional(Flag.String('account')).pipe(Flag.withDescription('quotaPercent: the ai-accounts account whose quota counts.')),
          quotaWindow: Flag.optional(Flag.String('quota-window')).pipe(
            Flag.withDescription('quotaPercent: a window id (five_hour) or kind (session, weekly).'),
          ),
          notify: Flag.optional(Flag.String('notify')).pipe(Flag.withDescription('Who gets alerts (default: the person behind the call).')),
          disable: Flag.Boolean('disable').pipe(Flag.withDefault(false), Flag.withDescription('Keep the budget but stop enforcing it.')),
          enable: Flag.Boolean('enable').pipe(Flag.withDefault(false), Flag.withDescription('Enforce a disabled budget again.')),
          noResume: Flag.Boolean('no-resume').pipe(Flag.withDefault(false), Flag.withDescription('Do not resume the runs the budget held.')),
        },
        config =>
          run(budgetsModule, module =>
            module.budgets.set({
              id: config.id,
              scope: Option.getOrUndefined(config.scope),
              subject: Option.getOrUndefined(config.subject),
              metric: Option.getOrUndefined(config.metric),
              window: Option.getOrUndefined(config.window),
              rollingMinutes: Option.getOrUndefined(config.rollingMinutes),
              limit: Option.getOrUndefined(config.limit),
              alertPercent: Option.getOrUndefined(config.alertPercent),
              pausePercent: Option.getOrUndefined(config.pausePercent),
              onExceed: Option.getOrUndefined(config.onExceed),
              account: Option.getOrUndefined(config.account),
              quotaWindow: Option.getOrUndefined(config.quotaWindow),
              notify: Option.getOrUndefined(config.notify),
              enabled: config.disable ? false : config.enable ? true : undefined,
              resume: !config.noResume,
            }),
          ),
      ).pipe(described('budgets set')),
      Command.make(
        'remove',
        { id: budgetArgument, confirm: Flag.Boolean('confirm').pipe(Flag.withDefault(false), Flag.withDescription('Required: the definition is deleted.')) },
        config => run(budgetsModule, module => module.budgets.remove({ id: config.id, confirm: config.confirm })),
      ).pipe(described('budgets remove')),
      Command.make(
        'override',
        {
          id: budgetArgument,
          subject: budgetSubject,
          scope: Flag.optional(Flag.Literals('scope', ['call', 'run'] as const)).pipe(
            Flag.withDescription('call (default): let --calls calls through; run: let every call of a run tree through until it ends.'),
          ),
          calls: Flag.optional(Flag.Int('calls')).pipe(Flag.withDescription('How many refused calls to let through (default 1).')),
          run: Flag.optional(Flag.String('run')).pipe(
            Flag.withDescription('--scope run: the run whose tree goes through; omitted: each run the budget holds.'),
          ),
        },
        config =>
          run(budgetsModule, module =>
            module.budgets.override({
              id: config.id,
              scope: Option.getOrUndefined(config.scope),
              subject: Option.getOrUndefined(config.subject),
              calls: Option.getOrUndefined(config.calls),
              runId: Option.getOrUndefined(config.run),
            }),
          ),
      ).pipe(described('budgets override')),
      Command.make('resume', { id: budgetArgument, subject: budgetSubject }, config =>
        run(budgetsModule, module => module.budgets.resume({ id: config.id, subject: Option.getOrUndefined(config.subject) })),
      ).pipe(described('budgets resume')),
    ]),
  )

const serve = Command.make(
  'serve',
  { port: Flag.optional(Flag.Int('port')).pipe(Flag.withDescription('Port to bind instead of server.port from config.')) },
  config =>
    run(
      () => import('./commands/serve.ts'),
      module => module.runServe({ port: Option.getOrUndefined(config.port) }),
    ),
).pipe(described('serve'))

const pluginIdArgument = Argument.String('id').pipe(Argument.withDescription('Plugin id (`mao plugins list`).'))
const projectScopeFlag = Flag.Boolean('project').pipe(
  Flag.withDefault(false),
  Flag.withDescription("Write this project's .maocode/config.json instead of the installation's."),
)
const sourceArgument = Argument.String('source').pipe(
  Argument.withDescription('A local directory, a git URL (git+https://…, github:owner/repo, …/repo.git; #ref for a branch, tag or commit) or npm:<package>.'),
)
const subpathFlag = Flag.optional(Flag.String('path')).pipe(Flag.withDescription('Subdirectory of the source that holds the plugin.'))

const pluginsModule = () => import('./commands/plugins.ts')

/** What the user accepts for an installed plugin; the command asks for anything the plugin requests beyond it. */
const grantFlags = {
  grant: Flag.String('grant').pipe(
    Flag.atLeast(0),
    Flag.withDescription('Accept one permission (fs.read:<path>, fs.write:<path>, process, net, secret:<ALIAS>, operation:<id>, trusted); repeatable.'),
  ),
  yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Accept every permission the plugin requests without asking.')),
}

const pluginManagerCommands = [
  Command.make('list', { query: Argument.optional(Argument.String('query')).pipe(Argument.withDescription('Filter by id, name or description.')) }, config =>
    run(pluginsModule, module => module.plugins.list({ query: Option.getOrUndefined(config.query) })),
  ).pipe(described('plugins list')),
  Command.make('info', { id: pluginIdArgument }, config => run(pluginsModule, module => module.plugins.info({ id: config.id }))).pipe(
    described('plugins info'),
  ),
  Command.make(
    'install',
    {
      source: sourceArgument,
      path: subpathFlag,
      disabled: Flag.Boolean('disabled').pipe(Flag.withDefault(false), Flag.withDescription('Install without enabling it.')),
      ...grantFlags,
    },
    config =>
      run(pluginsModule, module =>
        module.plugins.install({
          source: config.source,
          path: Option.getOrUndefined(config.path),
          disabled: config.disabled,
          onboard: false,
          grant: config.grant,
          yes: config.yes,
        }),
      ),
  ).pipe(described('plugins install')),
  Command.make('add', { source: sourceArgument, path: subpathFlag, ...grantFlags }, config =>
    run(pluginsModule, module =>
      module.plugins.install({
        source: config.source,
        path: Option.getOrUndefined(config.path),
        disabled: false,
        onboard: true,
        grant: config.grant,
        yes: config.yes,
      }),
    ),
  ).pipe(described('plugins add')),
  Command.make(
    'update',
    { id: Argument.optional(Argument.String('id')).pipe(Argument.withDescription('Plugin id; default: every installed plugin.')), ...grantFlags },
    config => run(pluginsModule, module => module.plugins.update({ id: Option.getOrUndefined(config.id), grant: config.grant, yes: config.yes })),
  ).pipe(described('plugins update')),
  Command.make('permissions', { id: Argument.optional(Argument.String('id')).pipe(Argument.withDescription('Plugin id; default: every plugin.')) }, config =>
    run(pluginsModule, module => module.plugins.permissions({ id: Option.getOrUndefined(config.id) })),
  ).pipe(described('plugins permissions')),
  Command.make('sync', {}, () => run(pluginsModule, module => module.plugins.sync())).pipe(described('plugins sync')),
  Command.make(
    'remove',
    { id: pluginIdArgument, yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Remove without asking.')) },
    config => run(pluginsModule, module => module.plugins.remove({ id: config.id, yes: config.yes })),
  ).pipe(described('plugins remove')),
  Command.make('enable', { id: pluginIdArgument, project: projectScopeFlag, ...grantFlags }, config =>
    run(pluginsModule, module => module.plugins.toggle({ id: config.id, project: config.project, enabled: true, grant: config.grant, yes: config.yes })),
  ).pipe(described('plugins enable')),
  Command.make('disable', { id: pluginIdArgument, project: projectScopeFlag }, config =>
    run(pluginsModule, module => module.plugins.toggle({ id: config.id, project: config.project, enabled: false, grant: [], yes: false })),
  ).pipe(described('plugins disable')),
  Command.make(
    'configure',
    {
      id: pluginIdArgument,
      config: Argument.optional(Argument.String('config')).pipe(Argument.withDescription('The config as JSON, or - to read it from stdin.')),
      project: projectScopeFlag,
      reset: Flag.Boolean('reset').pipe(Flag.withDefault(false), Flag.withDescription("Remove the config: the plugin's defaults apply.")),
    },
    config =>
      run(pluginsModule, module =>
        module.plugins.configure({ id: config.id, config: Option.getOrUndefined(config.config), project: config.project, reset: config.reset }),
      ),
  ).pipe(described('plugins configure')),
  Command.make('onboarding', { id: pluginIdArgument }, config => run(pluginsModule, module => module.plugins.onboarding({ id: config.id }))).pipe(
    described('plugins onboarding'),
  ),
]

const plugins = (generated: Generated) =>
  Command.make('plugins').pipe(
    described('plugins'),
    generatedCommands.withGenerated(generated, 'plugins', [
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
      ...pluginManagerCommands,
    ]),
  )

const packsModule = () => import('./commands/packs.ts')
const optionalList = (value: Option.Option<string>) => Option.match(value, { onNone: () => [], onSome: commaList })
const packArgument = Argument.String('pack').pipe(
  Argument.withDescription(
    'A pack name (`mao packs list`), a pack .json file, - for stdin, a directory (maocode.pack.json, a Claude Code plugin or marketplace) or a git URL.',
  ),
)
const marketplacePluginFlag = Flag.optional(Flag.String('plugin')).pipe(Flag.withDescription('The plugin to take from a Claude Code marketplace.'))
const packSubpathFlag = Flag.optional(Flag.String('path')).pipe(Flag.withDescription('Subdirectory of a git source that holds the pack.'))
const packGrantFlag = Flag.String('grant').pipe(
  Flag.atLeast(0),
  Flag.withDescription(
    'Grant one permission to the plugins the pack installs (fs.read:<path>, process, net, secret:<ALIAS>, operation:<id>, trusted); repeatable.',
  ),
)

const packs = (generated: Generated) =>
  Command.make('packs').pipe(
    described('packs'),
    generatedCommands.withGenerated(generated, 'packs', [
      Command.make('list', {}, () => run(packsModule, module => module.packs.list())).pipe(described('packs list')),
      Command.make('preview', { pack: packArgument, plugin: marketplacePluginFlag, path: packSubpathFlag, project: projectScopeFlag }, config =>
        run(packsModule, module =>
          module.packs.preview({
            pack: config.pack,
            plugin: Option.getOrUndefined(config.plugin),
            path: Option.getOrUndefined(config.path),
            project: config.project,
          }),
        ),
      ).pipe(described('packs preview')),
      Command.make(
        'install',
        {
          pack: packArgument,
          plugin: marketplacePluginFlag,
          path: packSubpathFlag,
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Install without showing the preview and asking.')),
          project: projectScopeFlag,
          grant: packGrantFlag,
        },
        config =>
          run(packsModule, module =>
            module.packs.install({
              pack: config.pack,
              plugin: Option.getOrUndefined(config.plugin),
              path: Option.getOrUndefined(config.path),
              yes: config.yes,
              project: config.project,
              grant: config.grant,
            }),
          ),
      ).pipe(described('packs install')),
      Command.make(
        'remove',
        {
          name: Argument.String('name').pipe(Argument.withDescription('An installed pack (`mao packs list`).')),
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Remove without asking.')),
        },
        config => run(packsModule, module => module.packs.remove({ name: config.name, yes: config.yes })),
      ).pipe(described('packs remove')),
      Command.make(
        'update',
        {
          name: Argument.String('name').pipe(Argument.withDescription('An installed pack (`mao packs list`).')),
          from: Flag.optional(Flag.String('from')).pipe(Flag.withDescription('Read the new version from here instead of where it was installed from.')),
          plugin: marketplacePluginFlag,
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Update without showing the diff and asking.')),
          grant: packGrantFlag,
        },
        config =>
          run(packsModule, module =>
            module.packs.update({
              name: config.name,
              from: Option.getOrUndefined(config.from),
              plugin: Option.getOrUndefined(config.plugin),
              yes: config.yes,
              grant: config.grant,
            }),
          ),
      ).pipe(described('packs update')),
      Command.make(
        'export',
        {
          name: Argument.String('name').pipe(Argument.withDescription('Name of the pack (lower-case letters, digits, ".", "_", "-").')),
          plugins: Flag.optional(Flag.String('plugins')).pipe(Flag.withDescription('Comma-separated plugin ids; default: every enabled plugin.')),
          include: Flag.optional(Flag.String('include')).pipe(
            Flag.withDescription('Comma-separated parts: plugins, agents, skills, triggers, mcpServers, prompts; default: all.'),
          ),
          version: Flag.optional(Flag.String('version')).pipe(Flag.withDescription("The pack's own version, e.g. 1.0.0.")),
          save: Flag.Boolean('save').pipe(Flag.withDefault(false), Flag.withDescription('Write it to <home>/packs/<name>.json instead of stdout.')),
        },
        config =>
          run(packsModule, module =>
            module.packs.export({
              name: config.name,
              plugins: optionalList(config.plugins),
              include: optionalList(config.include),
              version: Option.getOrUndefined(config.version),
              save: config.save,
            }),
          ),
      ).pipe(described('packs export')),
    ]),
  )

const skillsModule = () => import('./commands/skills.ts')

const skills = (generated: Generated) =>
  Command.make('skills').pipe(
    described('skills'),
    generatedCommands.withGenerated(generated, 'skills', [
      Command.make('list', { query: Argument.optional(Argument.String('query')).pipe(Argument.withDescription('Filter by name or description.')) }, config =>
        run(skillsModule, module => module.skills.list({ query: Option.getOrUndefined(config.query) })),
      ).pipe(described('skills list')),
      Command.make(
        'show',
        {
          name: Argument.String('name').pipe(Argument.withDescription('A skill (`mao skills list`).')),
          files: Flag.Boolean('files').pipe(Flag.withDefault(false), Flag.withDescription("Print every file's text too.")),
        },
        config => run(skillsModule, module => module.skills.show({ name: config.name, files: config.files })),
      ).pipe(described('skills show')),
    ]),
  )

const setup = Command.make('setup', {}, () =>
  run(
    () => import('./commands/setup.ts'),
    module => module.setup(),
  ),
).pipe(described('setup'))

const workspaces = (generated: Generated) =>
  Command.make('workspaces').pipe(
    described('workspaces'),
    generatedCommands.withGenerated(generated, 'workspaces', [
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
      Command.make(
        'create',
        {
          thread: threadArgument,
          base: Flag.optional(Flag.String('base')).pipe(Flag.withDescription('Revision to branch from (default: the configured base, main).')),
        },
        config =>
          run(
            () => import('./commands/workspaces.ts'),
            module => module.workspaces.create({ thread: config.thread, base: Option.getOrUndefined(config.base) }),
          ),
      ).pipe(described('workspaces create')),
      Command.make('status', { thread: threadArgument }, config =>
        run(
          () => import('./commands/workspaces.ts'),
          module => module.workspaces.status(config.thread),
        ),
      ).pipe(described('workspaces status')),
      Command.make(
        'snapshot',
        {
          thread: threadArgument,
          message: Flag.String('message').pipe(Flag.withAlias('m'), Flag.withDescription('Description of the change (required).')),
        },
        config =>
          run(
            () => import('./commands/workspaces.ts'),
            module => module.workspaces.snapshot({ thread: config.thread, message: config.message }),
          ),
      ).pipe(described('workspaces snapshot')),
      Command.make('path', { thread: threadArgument }, config =>
        run(
          () => import('./commands/workspaces.ts'),
          module => module.workspaces.path(config.thread),
        ),
      ).pipe(described('workspaces path')),
      Command.make(
        'remove',
        {
          thread: threadArgument,
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Remove without asking; required without a terminal.')),
          force: Flag.Boolean('force').pipe(Flag.withDefault(false), Flag.withDescription('Also discard revisions not integrated into the base.')),
        },
        config =>
          run(
            () => import('./commands/workspaces.ts'),
            module => module.workspaces.remove({ thread: config.thread, yes: config.yes, force: config.force }),
          ),
      ).pipe(described('workspaces remove')),
    ]),
  )

const yesTrustFlag = Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Trust without asking (scripts, CI).'))

const trust = (generated: Generated) =>
  Command.make('trust', { yes: yesTrustFlag }, config =>
    run(
      () => import('./commands/trust.ts'),
      module => module.trust.grant({ yes: config.yes }),
    ),
  ).pipe(
    described('trust'),
    generatedCommands.withGenerated(generated, 'trust', [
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

const checkpoints = (generated: Generated) =>
  Command.make('checkpoints').pipe(
    described('checkpoints'),
    generatedCommands.withGenerated(generated, 'checkpoints', [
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

const processes = (generated: Generated) =>
  Command.make('processes').pipe(
    described('processes'),
    generatedCommands.withGenerated(generated, 'processes', [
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

const inbox = (generated: Generated) =>
  Command.make('inbox', { all: Flag.Boolean('all').pipe(Flag.withDefault(false), Flag.withDescription('Include read items.')) }, config =>
    run(
      () => import('./commands/inbox.ts'),
      module => module.inbox.list({ all: config.all }),
    ),
  ).pipe(
    described('inbox'),
    generatedCommands.withGenerated(generated, 'inbox', [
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

const repeated = (name: string, description: string) => Flag.String(name).pipe(Flag.atLeast(0), Flag.withDescription(description))

/** Mirrors `ReviewStatus` in `@maocode/reviews`; the contract stays the source of truth. */
const reviewStatuses = ['reviewing', 'pending', 'accepted', 'changes-requested', 'rejected'] as const
const reviewArgument = Argument.String('review').pipe(Argument.withDescription('Review id from `mao review list`.'))
const envelopeArgument = Argument.String('envelope').pipe(Argument.withDescription('Envelope id from `mao envelopes list`.'))

const review = (generated: Generated) =>
  Command.make('review').pipe(
    described('review'),
    generatedCommands.withGenerated(generated, 'review', [
      Command.make(
        'list',
        {
          status: Flag.optional(Flag.Literals('status', reviewStatuses)).pipe(Flag.withDescription('Only reviews in this status (default pending).')),
          thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only this thread.')),
          all: Flag.Boolean('all').pipe(Flag.withDefault(false), Flag.withDescription('Every status, decided ones included.')),
        },
        config =>
          run(
            () => import('./commands/review.ts'),
            module => module.review.list({ status: Option.getOrUndefined(config.status), threadId: Option.getOrUndefined(config.thread), all: config.all }),
          ),
      ).pipe(described('review list')),
      Command.make('show', { id: reviewArgument }, config =>
        run(
          () => import('./commands/review.ts'),
          module => module.review.show(config.id),
        ),
      ).pipe(described('review show')),
      Command.make(
        'accept',
        {
          id: reviewArgument,
          integrate: Flag.optional(Flag.Boolean('integrate')).pipe(
            Flag.withDescription('Also integrate the thread workspace onto its base (default: the plugin setting).'),
          ),
        },
        config =>
          run(
            () => import('./commands/review.ts'),
            module => module.review.accept({ reviewId: config.id, integrate: Option.getOrUndefined(config.integrate) }),
          ),
      ).pipe(described('review accept')),
      Command.make(
        'changes',
        {
          id: reviewArgument,
          text: Flag.optional(Flag.String('text')).pipe(Flag.withDescription('What to change; the pending line comments are sent with it.')),
        },
        config =>
          run(
            () => import('./commands/review.ts'),
            module => module.review.requestChanges({ reviewId: config.id, text: Option.getOrUndefined(config.text) }),
          ),
      ).pipe(described('review changes')),
      Command.make('reject', { id: reviewArgument, reason: Flag.optional(Flag.String('reason')).pipe(Flag.withDescription('Why, for the record.')) }, config =>
        run(
          () => import('./commands/review.ts'),
          module => module.review.reject({ reviewId: config.id, reason: Option.getOrUndefined(config.reason) }),
        ),
      ).pipe(described('review reject')),
      Command.make(
        'comment',
        {
          id: reviewArgument,
          at: Argument.String('file:line').pipe(Argument.withDescription('The line, as path:line of the reviewed diff.')),
          body: Argument.String('text').pipe(Argument.withDescription('The comment.')),
          old: Flag.Boolean('old').pipe(Flag.withDefault(false), Flag.withDescription('The line number is on the old side (a deleted line).')),
        },
        config =>
          run(
            () => import('./commands/review.ts'),
            module => module.review.comment({ reviewId: config.id, at: config.at, body: config.body, old: config.old }),
          ),
      ).pipe(described('review comment')),
    ]),
  )

const envelopes = (generated: Generated) =>
  Command.make('envelopes').pipe(
    described('envelopes'),
    generatedCommands.withGenerated(generated, 'envelopes', [
      Command.make(
        'create',
        {
          thread: Flag.String('thread').pipe(Flag.withDescription('The thread whose runs the envelope covers.')),
          run: Flag.optional(Flag.String('run')).pipe(Flag.withDescription('Only this run.')),
          op: repeated('op', 'Operation id or prefix.* it admits (repeatable; !pattern excludes).'),
          path: repeated('path', 'Glob every path in a call must match (repeatable), e.g. src/**.'),
          command: repeated('command', 'Glob a shell command must match (repeatable), e.g. "pnpm test*".'),
          maxCalls: Flag.optional(Flag.Int('max-calls')).pipe(Flag.withDescription('Calls it admits before it is used up.')),
          budget: Flag.optional(Flag.String('budget')).pipe(Flag.withDescription('The budget the run should stay inside, recorded with the envelope.')),
          for: Flag.optional(Flag.String('for')).pipe(Flag.withDescription('How long it lasts: "30 minutes", "2 hours" (default 1 hour, at most 24).')),
        },
        config =>
          run(
            () => import('./commands/review.ts'),
            module =>
              module.envelopes.create({
                threadId: config.thread,
                runId: Option.getOrUndefined(config.run),
                operations: config.op,
                paths: config.path,
                commands: config.command,
                maxCalls: Option.getOrUndefined(config.maxCalls),
                budget: Option.getOrUndefined(config.budget),
                duration: Option.getOrUndefined(config.for),
              }),
          ),
      ).pipe(described('envelopes create')),
      Command.make(
        'list',
        {
          thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only this thread.')),
          all: Flag.Boolean('all').pipe(Flag.withDefault(false), Flag.withDescription('Expired and revoked ones too.')),
        },
        config =>
          run(
            () => import('./commands/review.ts'),
            module => module.envelopes.list({ threadId: Option.getOrUndefined(config.thread), all: config.all }),
          ),
      ).pipe(described('envelopes list')),
      Command.make('show', { id: envelopeArgument }, config =>
        run(
          () => import('./commands/review.ts'),
          module => module.envelopes.show(config.id),
        ),
      ).pipe(described('envelopes show')),
      Command.make('revoke', { id: envelopeArgument }, config =>
        run(
          () => import('./commands/review.ts'),
          module => module.envelopes.revoke(config.id),
        ),
      ).pipe(described('envelopes revoke')),
    ]),
  )

const pair = Command.make(
  'pair',
  {
    expose: Flag.String('expose').pipe(
      Flag.withDefault('@default'),
      Flag.withDescription('Comma-separated exposure for the device: @default, @admin, or operation ids. @admin only when listed.'),
    ),
    ttl: Flag.Int('ttl').pipe(Flag.withDefault(600), Flag.withDescription('Seconds the single-use link stays valid (30–86400).')),
  },
  config =>
    run(
      () => import('./commands/relay.ts'),
      module => module.relay.pair({ expose: commaList(config.expose), ttlSeconds: config.ttl }),
    ),
).pipe(described('pair'))

const devices = (generated: Generated) =>
  Command.make('devices').pipe(
    described('devices'),
    generatedCommands.withGenerated(generated, 'devices', [
      Command.make('list', { all: Flag.Boolean('all').pipe(Flag.withDefault(false), Flag.withDescription('Include revoked devices.')) }, config =>
        run(
          () => import('./commands/relay.ts'),
          module => module.relay.list({ all: config.all }),
        ),
      ).pipe(described('devices list')),
      Command.make(
        'revoke',
        {
          id: Argument.String('id').pipe(Argument.withDescription('Device id from `mao devices list`.')),
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Revoke without asking (scripts).')),
        },
        config =>
          run(
            () => import('./commands/relay.ts'),
            module => module.relay.revoke({ id: config.id, yes: config.yes }),
          ),
      ).pipe(described('devices revoke')),
      Command.make(
        'self',
        {
          revoke: Flag.Boolean('revoke').pipe(Flag.withDefault(false), Flag.withDescription('Revoke the device this command runs as.')),
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Revoke without asking (scripts).')),
        },
        config =>
          run(
            () => import('./commands/relay.ts'),
            module => module.relay.self({ revoke: config.revoke, yes: config.yes }),
          ),
      ).pipe(described('devices self')),
    ]),
  )

const relay = (generated: Generated) =>
  Command.make('relay').pipe(
    described('relay'),
    generatedCommands.withGenerated(generated, 'relay', [
      Command.make('status', {}, () =>
        run(
          () => import('./commands/relay.ts'),
          module => module.relay.status(),
        ),
      ).pipe(described('relay status')),
    ]),
  )

const mcp = (generated: Generated) =>
  Command.make('mcp').pipe(
    described('mcp'),
    generatedCommands.withGenerated(generated, 'mcp', [
      Command.make(
        'serve',
        {
          expose: repeated('expose', 'Also serve this operation id or prefix.* (repeatable); plugins mark the rest.'),
          exclude: repeated('exclude', 'Never serve this operation id or prefix.* (repeatable).'),
        },
        config =>
          run(
            () => import('./commands/mcp.ts'),
            module => module.mcp.serve({ expose: config.expose, exclude: config.exclude }),
          ),
      ).pipe(described('mcp serve')),
      Command.make('list', {}, () =>
        run(
          () => import('./commands/mcp.ts'),
          module => module.mcp.list,
        ),
      ).pipe(described('mcp list')),
      Command.make(
        'add',
        {
          name: Argument.String('name').pipe(Argument.withDescription('Server name: the <name> in mcp.<name>.<tool>.')),
          command: Argument.variadic(Argument.String('command')).pipe(Argument.withDescription('After --: the stdio command and its arguments.')),
          url: Flag.optional(Flag.String('url')).pipe(Flag.withDescription('Streamable HTTP endpoint instead of a command.')),
          headers: repeated('header', 'HTTP header NAME=value; secret:ALIAS for credentials (repeatable).'),
          env: repeated('env', 'Environment variable NAME=value for the command; secret:ALIAS for credentials (repeatable).'),
          subscribe: repeated('subscribe', 'Resource URI to subscribe to; its updates become events (repeatable).'),
          tools: repeated('tool', 'Register only this tool (repeatable). Default: every tool.'),
          replace: Flag.Boolean('replace').pipe(Flag.withDefault(false), Flag.withDescription('Replace a server with the same name.')),
        },
        config =>
          run(
            () => import('./commands/mcp.ts'),
            module =>
              module.mcp.add({
                name: config.name,
                command: config.command,
                url: Option.getOrUndefined(config.url),
                headers: config.headers,
                env: config.env,
                subscribe: config.subscribe,
                tools: config.tools,
                replace: config.replace,
              }),
          ),
      ).pipe(described('mcp add')),
      Command.make('remove', { name: Argument.String('name').pipe(Argument.withDescription('Server name from `mao mcp list`.')) }, config =>
        run(
          () => import('./commands/mcp.ts'),
          module => module.mcp.remove(config.name),
        ),
      ).pipe(described('mcp remove')),
      Command.make(
        'refresh',
        { name: Argument.optional(Argument.String('name')).pipe(Argument.withDescription('One server; default every server.')) },
        config =>
          run(
            () => import('./commands/mcp.ts'),
            module => module.mcp.refresh(Option.getOrUndefined(config.name)),
          ),
      ).pipe(described('mcp refresh')),
    ]),
  )

const tools = Command.make('tools', { include: repeated('include', 'Also list this operation id or prefix.* (repeatable).') }, config =>
  run(
    () => import('./commands/tools.ts'),
    module => module.tools.list({ include: config.include }),
  ),
).pipe(described('tools'))

const tool = Command.make(
  'tool',
  {
    tool: Argument.String('tool').pipe(Argument.withDescription('Exposed tool (operation id) from `mao tools`.')),
    args: Argument.variadic(Argument.String('args')).pipe(
      Argument.withDescription('key=value (string) and key:=<json> pairs from the tool schema, or one JSON object, or - for stdin.'),
    ),
  },
  config =>
    run(
      () => import('./commands/tools.ts'),
      module => module.tools.call({ tool: config.tool, args: config.args }),
    ),
).pipe(described('tool'))

const code = (generated: Generated) =>
  Command.make('code').pipe(
    described('code'),
    generatedCommands.withGenerated(generated, 'code', [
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

const fleet = (generated: Generated) =>
  Command.make('fleet').pipe(
    described('fleet'),
    generatedCommands.withGenerated(generated, 'fleet', [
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

const worker = (generated: Generated) =>
  Command.make('worker').pipe(
    described('worker'),
    generatedCommands.withGenerated(generated, 'worker', [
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

const tests = (generated: Generated) =>
  Command.make('tests').pipe(
    described('tests'),
    generatedCommands.withGenerated(generated, 'tests', [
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

const federation = (generated: Generated) =>
  Command.make('federation').pipe(
    described('federation'),
    generatedCommands.withGenerated(generated, 'federation', [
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

const memory = (generated: Generated) =>
  Command.make('memory').pipe(
    described('memory'),
    generatedCommands.withGenerated(generated, 'memory', [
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

const identity = Command.make('identity', {}, () =>
  run(
    () => import('./commands/identity.ts'),
    module => module.identity.show(),
  ),
).pipe(described('identity'))

const watchtower = (generated: Generated) =>
  Command.make('watchtower').pipe(
    described('watchtower'),
    generatedCommands.withGenerated(generated, 'watchtower', [
      Command.make(
        'scan',
        {
          sources: repeated('source', 'Only this source id (repeatable); default every watched project.'),
          offline: Flag.Boolean('offline').pipe(Flag.withDefault(false), Flag.withDescription('Skip git fetches and URL reads; read what is cached.')),
        },
        config =>
          run(
            () => import('./commands/watchtower.ts'),
            module => module.watchtower.scan({ sources: config.sources, offline: config.offline }),
          ),
      ).pipe(described('watchtower scan')),
      Command.make(
        'report',
        { write: Flag.optional(Flag.String('write')).pipe(Flag.withDescription('Also write the Markdown to this path (overwrites it), e.g. COMPARISON.md.')) },
        config =>
          run(
            () => import('./commands/watchtower.ts'),
            module => module.watchtower.report({ write: Option.getOrUndefined(config.write) }),
          ),
      ).pipe(described('watchtower report')),
      Command.make('diff', {}, () =>
        run(
          () => import('./commands/watchtower.ts'),
          module => module.watchtower.diff(),
        ),
      ).pipe(described('watchtower diff')),
    ]),
  )

/** Mirrors the sessions contract's source literals; the operation schemas stay the source of truth. */
const sessionSourceIds = ['claude', 'codex', 'opencode', 'pi', 'maocode'] as const
const sessionsModule = () => import('./commands/sessions.ts')

const sessions = (generated: Generated) =>
  Command.make('sessions').pipe(
    described('sessions'),
    generatedCommands.withGenerated(generated, 'sessions', [
      Command.make('sources', {}, () => run(sessionsModule, module => module.sessionsCommands.sources())).pipe(described('sessions sources')),
      Command.make(
        'enable',
        {
          source: Argument.Literals('source', sessionSourceIds).pipe(Argument.withDescription('claude | codex | opencode | pi | maocode.')),
          off: Flag.Boolean('off').pipe(Flag.withDefault(false), Flag.withDescription('Disable the source and drop its sessions from the index.')),
        },
        config => run(sessionsModule, module => module.sessionsCommands.enable({ source: config.source, enabled: !config.off })),
      ).pipe(described('sessions enable')),
      Command.make(
        'index',
        {
          source: Flag.optional(Flag.Literals('source', sessionSourceIds)).pipe(Flag.withDescription('Only this source; default every enabled one.')),
          rebuild: Flag.Boolean('rebuild').pipe(Flag.withDefault(false), Flag.withDescription('Drop the index and read every raw file again.')),
        },
        config => run(sessionsModule, module => module.sessionsCommands.index({ source: Option.getOrUndefined(config.source), rebuild: config.rebuild })),
      ).pipe(described('sessions index')),
      Command.make(
        'search',
        {
          query: Argument.String('query').pipe(Argument.withDescription('Words to find.')),
          source: Flag.optional(Flag.Literals('source', sessionSourceIds)).pipe(Flag.withDescription('Only this source.')),
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Most sessions to show (1-100, default 20).')),
        },
        config =>
          run(sessionsModule, module =>
            module.sessionsCommands.search({ query: config.query, source: Option.getOrUndefined(config.source), limit: Option.getOrUndefined(config.limit) }),
          ),
      ).pipe(described('sessions search')),
      Command.make(
        'show',
        {
          id: Argument.String('id').pipe(Argument.withDescription('Session id from `mao sessions search` (<source>:<id>).')),
          offset: Flag.optional(Flag.Int('offset')).pipe(Flag.withDescription('Skip this many messages.')),
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Messages to show (1-500, default 100).')),
        },
        config =>
          run(sessionsModule, module =>
            module.sessionsCommands.show({ id: config.id, offset: Option.getOrUndefined(config.offset), limit: Option.getOrUndefined(config.limit) }),
          ),
      ).pipe(described('sessions show')),
      Command.make('import', { id: Argument.String('id').pipe(Argument.withDescription('Session id (<source>:<id>) to import as a new thread.')) }, config =>
        run(sessionsModule, module => module.sessionsCommands.import({ id: config.id })),
      ).pipe(described('sessions import')),
    ]),
  )

const lkgModule = () => import('./commands/lkg.ts')

const lkg = (generated: Generated) =>
  Command.make('lkg').pipe(
    described('lkg'),
    generatedCommands.withGenerated(generated, 'lkg', [
      Command.make('status', {}, () => run(lkgModule, module => module.lkg.status())).pipe(described('lkg status')),
      Command.make('list', {}, () => run(lkgModule, module => module.lkg.list())).pipe(described('lkg list')),
      Command.make(
        'promote',
        {
          from: Flag.optional(Flag.String('from')).pipe(Flag.withDescription('A built dist directory (apps/cli/dist) instead of building the checkout.')),
          source: Flag.optional(Flag.String('source')).pipe(
            Flag.withDescription('The checkout to build from and record (default: the one mao runs from, else the working directory).'),
          ),
          noBinaries: Flag.Boolean('no-binaries').pipe(Flag.withDefault(false), Flag.withDescription('Skip the Bun binaries when building.')),
          tests: repeated('test', 'Also run this vitest file from the checkout as part of the gate (repeatable).'),
        },
        config => run(lkgModule, module => module.lkg.promote({ from: config.from, source: config.source, binaries: !config.noBinaries, tests: config.tests })),
      ).pipe(described('lkg promote')),
      Command.make(
        'rollback',
        {
          id: Argument.optional(Argument.String('id')).pipe(
            Argument.withDescription('A stored build id or unique prefix (`mao lkg list`); default the previous one.'),
          ),
          force: Flag.Boolean('force').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Roll back even when the data has migrations that build does not know.'),
          ),
        },
        config => run(lkgModule, module => module.lkg.rollback({ id: config.id, force: config.force })),
      ).pipe(described('lkg rollback')),
      Command.make(
        'install-shim',
        { dir: Flag.optional(Flag.String('dir')).pipe(Flag.withDescription('Directory on PATH for mao-lkg (default ~/.local/bin).')) },
        config => run(lkgModule, module => module.lkg.installShim({ dir: config.dir })),
      ).pipe(described('lkg install-shim')),
      Command.make(
        'config',
        {
          autoFallback: Flag.optional(Flag.Literals('auto-fallback', ['on', 'off'] as const)).pipe(
            Flag.withDescription('on: re-run the LKG with the same arguments when mao crashes before a command.'),
          ),
          keep: Flag.optional(Flag.Int('keep')).pipe(Flag.withDescription('Stored builds kept for rollback, the current one included (1-100, default 3).')),
          gateTests: Flag.optional(Flag.String('gate-tests')).pipe(
            Flag.withDescription('Comma-separated vitest files the gate runs from the checkout ("" clears).'),
          ),
        },
        config => run(lkgModule, module => module.lkg.configure({ autoFallback: config.autoFallback, keep: config.keep, gateTests: config.gateTests })),
      ).pipe(described('lkg config')),
    ]),
  )

const configScopes = ['installation', 'project', 'thread'] as const

const configWhere = {
  scope: Flag.optional(Flag.Literals('scope', configScopes)).pipe(
    Flag.withDescription("installation (default) | project (this project's .maocode/config.json) | thread (needs --thread)."),
  ),
  thread: Flag.optional(Flag.String('thread')).pipe(
    Flag.withDescription('Thread id: `set`/`unset` write that thread only (approvals.mode, agent-loop.defaultModel, …); `get` shows its layer.'),
  ),
}

const configPluginFlag = Flag.String('plugin').pipe(Flag.withDefault(''), Flag.withDescription('Comma-separated plugin ids (`mao config schema` lists them).'))

const whereFrom = (config: { readonly scope: Option.Option<(typeof configScopes)[number]>; readonly thread: Option.Option<string> }) => ({
  scope: Option.getOrUndefined(config.scope),
  thread: Option.getOrUndefined(config.thread),
})

const settingKey = Argument.String('key').pipe(Argument.withDescription('Setting key, e.g. server.port or runs.pollIntervalMillis (`mao config search`).'))

const configCommand = (generated: Generated) =>
  Command.make('config').pipe(
    described('config'),
    generatedCommands.withGenerated(generated, 'config', [
      Command.make(
        'get',
        {
          key: Argument.optional(Argument.String('key')).pipe(Argument.withDescription('One setting; omitted lists every setting (`*` marks non-defaults).')),
          plugin: Flag.optional(Flag.String('plugin')).pipe(Flag.withDescription("Only this plugin's settings.")),
          thread: configWhere.thread,
        },
        config =>
          run(
            () => import('./commands/config.ts'),
            module =>
              module.config.get({
                key: Option.getOrUndefined(config.key),
                plugin: Option.getOrUndefined(config.plugin),
                thread: Option.getOrUndefined(config.thread),
              }),
          ),
      ).pipe(described('config get')),
      Command.make(
        'set',
        {
          key: settingKey,
          value: Argument.String('value').pipe(Argument.withDescription('JSON (8080, true, ["a"], {"id":"me"}) or a plain string; - reads stdin.')),
          ...configWhere,
        },
        config =>
          run(
            () => import('./commands/config.ts'),
            module => module.config.set({ key: config.key, value: config.value, ...whereFrom(config) }),
          ),
      ).pipe(described('config set')),
      Command.make('unset', { key: settingKey, ...configWhere }, config =>
        run(
          () => import('./commands/config.ts'),
          module => module.config.unset({ key: config.key, ...whereFrom(config) }),
        ),
      ).pipe(described('config unset')),
      Command.make('diff', { plugin: configPluginFlag, thread: configWhere.thread }, config =>
        run(
          () => import('./commands/config.ts'),
          module => module.config.diff({ plugins: commaList(config.plugin), thread: Option.getOrUndefined(config.thread) }),
        ),
      ).pipe(described('config diff')),
      Command.make(
        'search',
        {
          words: Argument.variadic(Argument.String('words')).pipe(
            Argument.withDescription('Words to find in keys, plugins and descriptions; @modified for non-defaults only.'),
          ),
          modified: Flag.Boolean('modified').pipe(Flag.withDefault(false), Flag.withDescription('Only settings that differ from their default.')),
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Maximum hits (1–500, default 50).')),
        },
        config =>
          run(
            () => import('./commands/config.ts'),
            module => module.config.search({ words: config.words, modified: config.modified, limit: Option.getOrUndefined(config.limit) }),
          ),
      ).pipe(described('config search')),
      Command.make(
        'schema',
        {
          plugin: Flag.optional(Flag.String('plugin')).pipe(Flag.withDescription('One plugin.')),
          key: Flag.optional(Flag.String('key')).pipe(Flag.withDescription('One setting.')),
        },
        config =>
          run(
            () => import('./commands/config.ts'),
            module => module.config.schema({ plugin: Option.getOrUndefined(config.plugin), key: Option.getOrUndefined(config.key) }),
          ),
      ).pipe(described('config schema')),
      Command.make(
        'export',
        {
          plugin: configPluginFlag,
          key: Flag.String('key').pipe(Flag.withDefault(''), Flag.withDescription('Comma-separated setting keys.')),
          out: Flag.optional(Flag.String('out')).pipe(Flag.withDescription('Write the document to this file instead of stdout.')),
          share: Flag.Boolean('share').pipe(Flag.withDefault(false), Flag.withDescription('Print the short mao1. share string instead of JSON.')),
          noPlugins: Flag.Boolean('no-plugins').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Leave out the built-in switches and installed plugin list.'),
          ),
        },
        config =>
          run(
            () => import('./commands/config.ts'),
            module =>
              module.config.export({
                plugins: commaList(config.plugin),
                keys: commaList(config.key),
                out: Option.getOrUndefined(config.out),
                share: config.share,
                includePlugins: !config.noPlugins,
              }),
          ),
      ).pipe(described('config export')),
      Command.make(
        'import',
        {
          source: Argument.String('source').pipe(Argument.withDescription('An export file, a mao1. share string, or - for stdin.')),
          apply: Flag.Boolean('apply').pipe(Flag.withDefault(false), Flag.withDescription('Write the changes (default: preview only).')),
          yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('With --apply: write without asking.')),
          replace: Flag.Boolean('replace').pipe(
            Flag.withDefault(false),
            Flag.withDescription('Unset local settings of the imported plugins that the document does not name (default: merge).'),
          ),
          plugin: configPluginFlag,
        },
        config =>
          run(
            () => import('./commands/config.ts'),
            module =>
              module.config.import({ source: config.source, apply: config.apply, yes: config.yes, replace: config.replace, plugins: commaList(config.plugin) }),
          ),
      ).pipe(described('config import')),
      Command.make('edit', configWhere, config =>
        run(
          () => import('./commands/config.ts'),
          module => module.config.edit(whereFrom(config)),
        ),
      ).pipe(described('config edit')),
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
    Flag.withDescription("Set the thread's approval mode first (approvals.setMode): ask | auto-edit | full-access (full-auto is its old name)."),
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

const triggerArgument = Argument.String('id').pipe(Argument.withDescription('Trigger id (`mao triggers list`).'))

const wake = Command.make(
  'wake',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('The thread whose agent wakes up.')),
    keyword: Argument.Literals('on', ['on']).pipe(Argument.withDescription('The word `on`.')),
    source: Argument.Literals('source', wakeSources).pipe(Argument.withDescription('What wakes it.')),
    target: Argument.optional(Argument.String('target')).pipe(
      Argument.withDescription(
        '30m / an ISO time (timer), a cron expression, a run id, a thread id, a process name, an event source, a command (poll, script), owner/repo#12 (pr), github|linear|generic (webhook).',
      ),
    ),
    event: Flag.optional(Flag.String('event')).pipe(
      Flag.withDescription('Narrow it: run state, PR event (merged, closed, review, checks, comment, push), event type, webhook event.'),
    ),
    match: Flag.optional(Flag.String('match')).pipe(Flag.withDescription('A regular expression the message text or process output must match.')),
    every: Flag.optional(Flag.String('every')).pipe(Flag.withDescription('Repeat (timer) or poll interval: 30s, 5m, 1h.')),
    secret: Flag.optional(Flag.String('secret')).pipe(Flag.withDescription('Webhook HMAC secret as secret:ALIAS.')),
    message: Flag.optional(Flag.String('message')).pipe(Flag.withDescription('What the agent reads when it wakes.')),
    agent: Flag.optional(Flag.String('agent')).pipe(Flag.withDescription('Agent to run (default: the thread’s last one).')),
    once: Flag.optional(Flag.Boolean('once')).pipe(Flag.withDescription('Disable after the first wake (default: one-shot sources only).')),
  },
  config =>
    run(
      () => import('./commands/wake.ts'),
      module => {
        const optional = <A>(key: string, value: Option.Option<A>) => Option.match(value, { onNone: () => ({}), onSome: each => ({ [key]: each }) })
        return module.triggers.wake({
          threadId: config.thread,
          on: config.source,
          ...optional('target', config.target),
          ...optional('event', config.event),
          ...optional('match', config.match),
          ...optional('every', config.every),
          ...optional('secret', config.secret),
          ...optional('message', config.message),
          ...optional('agent', config.agent),
          ...optional('once', config.once),
        })
      },
    ),
).pipe(described('wake'))

const triggers = (generated: Generated) =>
  Command.make('triggers').pipe(
    described('triggers'),
    generatedCommands.withGenerated(generated, 'triggers', [
      Command.make(
        'list',
        {
          enabled: Flag.optional(Flag.Boolean('enabled')).pipe(Flag.withDescription('Only enabled (or with --no-enabled, disabled) triggers.')),
          thread: Flag.optional(Flag.String('thread')).pipe(Flag.withDescription('Only triggers that wake this thread.')),
        },
        config =>
          run(
            () => import('./commands/wake.ts'),
            module => module.triggers.list({ enabled: Option.getOrUndefined(config.enabled), threadId: Option.getOrUndefined(config.thread) }),
          ),
      ).pipe(described('triggers list')),
      Command.make('show', { id: triggerArgument }, config =>
        run(
          () => import('./commands/wake.ts'),
          module => module.triggers.show(config.id),
        ),
      ).pipe(described('triggers show')),
      Command.make(
        'history',
        {
          id: Argument.optional(Argument.String('id')).pipe(Argument.withDescription('Trigger id; omitted lists every trigger’s fires.')),
          limit: Flag.optional(Flag.Int('limit')).pipe(Flag.withDescription('Maximum fires to show (1–500).')),
        },
        config =>
          run(
            () => import('./commands/wake.ts'),
            module => module.triggers.history({ id: Option.getOrUndefined(config.id), limit: Option.getOrUndefined(config.limit) }),
          ),
      ).pipe(described('triggers history')),
      Command.make('sources', {}, () =>
        run(
          () => import('./commands/wake.ts'),
          module => module.triggers.sources(),
        ),
      ).pipe(described('triggers sources')),
      Command.make('enable', { id: triggerArgument }, config =>
        run(
          () => import('./commands/wake.ts'),
          module => module.triggers.toggle(config.id, true),
        ),
      ).pipe(described('triggers enable')),
      Command.make('disable', { id: triggerArgument }, config =>
        run(
          () => import('./commands/wake.ts'),
          module => module.triggers.toggle(config.id, false),
        ),
      ).pipe(described('triggers disable')),
      Command.make(
        'remove',
        { id: triggerArgument, confirm: Flag.Boolean('confirm').pipe(Flag.withDefault(false), Flag.withDescription('Required: the definition is deleted.')) },
        config =>
          run(
            () => import('./commands/wake.ts'),
            module => module.triggers.remove(config.id, config.confirm),
          ),
      ).pipe(described('triggers remove')),
      Command.make(
        'fire',
        {
          id: triggerArgument,
          data: Flag.optional(Flag.String('data')).pipe(Flag.withDescription('The test event’s data, as JSON.')),
          summary: Flag.optional(Flag.String('summary')).pipe(Flag.withDescription('The test event’s one-line summary.')),
          dryRun: Flag.Boolean('dry-run').pipe(Flag.withDefault(false), Flag.withDescription('Report what would happen without running the action.')),
        },
        config =>
          run(
            () => import('./commands/wake.ts'),
            module =>
              module.triggers.fire({
                id: config.id,
                data: Option.getOrUndefined(config.data),
                summary: Option.getOrUndefined(config.summary),
                dryRun: config.dryRun,
              }),
          ),
      ).pipe(described('triggers fire')),
      Command.make('run', {}, () =>
        run(
          () => import('./commands/wake.ts'),
          module => module.triggers.run(),
        ),
      ).pipe(described('triggers run')),
    ]),
  )

/**
 * The whole `mao` tree for one set of generated commands: hand-written groups merge the generated verbs under their
 * path, hand-written leaves without arguments take them as subcommands, and groups only exposure fills come last.
 */
const makeCli = (generated: Generated) => {
  const handWritten = [
    generatedCommands.attach(generated, status),
    generatedCommands.attach(generated, ops),
    threads(generated),
    generatedCommands.attach(generated, chat),
    runs(generated),
    generatedCommands.attach(generated, wake),
    triggers(generated),
    agents(generated),
    models(generated),
    usage(generated),
    generatedCommands.attach(generated, decisions),
    generatedCommands.attach(generated, repl),
    generatedCommands.attach(generated, guide),
    generatedCommands.attach(generated, completions),
    generatedCommands.attach(generated, serve),
    plugins(generated),
    packs(generated),
    skills(generated),
    generatedCommands.attach(generated, setup),
    workspaces(generated),
    trust(generated),
    checkpoints(generated),
    generatedCommands.attach(generated, ps),
    processes(generated),
    inbox(generated),
    review(generated),
    envelopes(generated),
    budgets(generated),
    mcp(generated),
    generatedCommands.attach(generated, tools),
    generatedCommands.attach(generated, tool),
    code(generated),
    memory(generated),
    fleet(generated),
    worker(generated),
    tests(generated),
    federation(generated),
    generatedCommands.attach(generated, share),
    generatedCommands.attach(generated, accept),
    generatedCommands.attach(generated, pair),
    devices(generated),
    relay(generated),
    configCommand(generated),
    generatedCommands.attach(generated, identity),
    watchtower(generated),
    lkg(generated),
    sessions(generated),
  ]
  const onlyGenerated = generatedCommands.topLevel(generated, new Set(handWritten.map(command => command.name)))
  // `withHandler` must come before `withSubcommands`: the later combinator owns parsing, and a handler added after the
  // subcommands would be the one that always runs (effect/cli 4.1.5).
  return Command.make('mao', root, rootHandler).pipe(
    Command.withDescription(describeCommand('')),
    Command.withGlobalFlags([jsonSetting, quietSetting, noColorSetting]),
    Command.withSubcommands(onlyGenerated.length === 0 ? handWritten : [...handWritten, { group: generatedCommands.heading, commands: onlyGenerated }]),
  )
}

/** `make`: the tree for one set of generated commands; `handWritten`: the tree alone (tests, the table invariants). */
export const cliTree = { make: makeCli, handWritten: makeCli(generatedCommands.none) }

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
    const generated = yield* generatedFor.args(args)
    const command = makeCli(generated)
    if (args[0] === '__complete') {
      const words = args[1] === '--' ? args.slice(2) : args.slice(1)
      const module = yield* Effect.promise(() => import('./commands/completions.ts'))
      return yield* module.completions.printCandidates({ command, words, generated })
    }
    const out = yield* Output
    const formatter = CliOutput.defaultFormatter({ colors: settings.color })
    return yield* Command.runWith(command, { version })(args).pipe(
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
