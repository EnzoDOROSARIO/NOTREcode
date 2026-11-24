import { Argument, Command, Flag } from 'effect/cli'
import { Config, Effect, Logger, Option } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'
import type { CliRequirements } from './runtime.ts'
import { Output } from './output.ts'

export const version = '0.0.1'

/**
 * Every command imports its implementation on demand, so a command never pays for the others' modules.
 * The runtime already renders an expected failure; this only makes the handler's error type explicit for `Command`.
 */
const run = <Module>(
  load: () => Promise<Module>,
  use: (module: Module) => Effect.Effect<unknown, unknown, CliRequirements>,
): Effect.Effect<void, CliFailure, CliRequirements> =>
  Effect.asVoid(Effect.flatMap(Effect.promise(load), use)).pipe(
    Effect.mapError(error => (cliErrors.isCliFailure(error) ? error : cliErrors.renderError(error))),
  )

const usage = [
  'usage: mao <command> [options]',
  '',
  '  mao                              status and this help',
  '  mao ops [--json]                 operations the CLI can call',
  '  mao op run <id> [json]           one encoded operation call',
  '  mao op watch <id> [json]         follow a streaming operation',
  '  mao threads list|new|show        threads',
  '  mao chat <threadId|new> <text>   send a message and run a turn (--agent, --model, --yes, --workspace)',
  '  mao runs list|show|approve|cancel',
  '  mao workspaces list|integrate      thread JJ workspaces',
  '  mao fleet enroll|workers          enrollment token / connected workers (needs fleet.enabled)',
  '  mao worker join <url> --token <t>  run a fleet worker on this machine',
  '  mao tests run <files…> [--remote]  planned test run, here or on workers',
  '  mao federation id                 this installation did:key and public URL',
  '  mao share <threadId> --with <did> sign an invitation for another installation',
  '  mao accept <invitation>           verify and store an invitation',
  '  mao threads remote list           threads shared with this installation',
  '  mao serve [--port]               the transport, prints its URL',
  '  mao plugins history|revert       hot plugin versions',
  '  mao memory note|search           durable notes',
].join('\n')

/** Mirrors the memory contract literals; the operation schemas stay the source of truth. */
const memoryScopes = ['personal', 'project', 'team'] as const
const memoryKinds = ['user', 'feedback', 'project', 'reference'] as const

const ops = Command.make('ops', { json: Flag.Boolean('json').pipe(Flag.withDefault(false), Flag.withDescription('Print the registry as JSON.')) }, config =>
  run(
    () => import('./commands/ops.ts'),
    module => module.runOps({ json: config.json }),
  ),
).pipe(Command.withDescription('List the operations the CLI can call. Loads no capability plugin: no model provider, no tools.'))

const op = Command.make('op').pipe(
  Command.withDescription('Call one operation through the kernel boundary (invokeEncoded/streamEncoded).'),
  Command.withSubcommands([
    Command.make(
      'run',
      {
        operation: Argument.String('operation').pipe(Argument.withDescription('Operation id, e.g. threads.list.')),
        input: Argument.optional(Argument.String('input')).pipe(Argument.withDescription('JSON input; defaults to {}.')),
      },
      config =>
        run(
          () => import('./commands/op.ts'),
          module => module.runOp({ operation: config.operation, input: Option.getOrElse(config.input, () => '{}') }),
        ),
    ).pipe(Command.withDescription('Invoke a unary operation and print its encoded output.')),
    Command.make(
      'watch',
      {
        operation: Argument.String('operation').pipe(Argument.withDescription('Streaming operation id, e.g. threads.watch.')),
        input: Argument.optional(Argument.String('input')).pipe(Argument.withDescription('JSON input; defaults to {}.')),
      },
      config =>
        run(
          () => import('./commands/op.ts'),
          module => module.watchOp({ operation: config.operation, input: Option.getOrElse(config.input, () => '{}') }),
        ),
    ).pipe(Command.withDescription('Follow a streaming operation, one JSON element per line.')),
  ]),
)

const threads = Command.make('threads').pipe(
  Command.withDescription('Threads and their messages.'),
  Command.withSubcommands([
    Command.make('list', {}, () =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.list(),
      ),
    ).pipe(Command.withDescription('List threads, most recently updated first.')),
    Command.make('new', { title: Argument.String('title').pipe(Argument.withDescription('Thread title.')) }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.create(config.title),
      ),
    ).pipe(Command.withDescription('Create a thread and print its id.')),
    Command.make('show', { thread: Argument.String('thread').pipe(Argument.withDescription('Thread id.')) }, config =>
      run(
        () => import('./commands/threads.ts'),
        module => module.threads.show(config.thread),
      ),
    ).pipe(Command.withDescription('Show one thread and its newest messages.')),
    Command.make('remote').pipe(
      Command.withDescription('Threads another installation shared with a participant whose key lives here.'),
      Command.withSubcommands([
        Command.make('list', {}, () =>
          run(
            () => import('./commands/threads.ts'),
            module => module.threads.remoteList(),
          ),
        ).pipe(Command.withDescription('Remote threads and their current hosts, from the capabilities this installation holds.')),
      ]),
    ),
  ]),
)

const chat = Command.make(
  'chat',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('Thread id, or "new" to create one titled from the message.')),
    message: Argument.String('message').pipe(Argument.withDescription('The message to post before the turn starts.')),
    agent: Flag.optional(Flag.String('agent')).pipe(Flag.withDescription('Agent id (default: the configured default agent).')),
    model: Flag.optional(Flag.String('model')).pipe(Flag.withDescription('Model id, e.g. anthropic/claude-sonnet-4-5 or scripted/default.')),
    yes: Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Approve every parked tool call without asking.')),
    workspace: Flag.Boolean('workspace').pipe(
      Flag.withDefault(false),
      Flag.withDescription('Create the thread\'s JJ workspace together with the thread (only with "new").'),
    ),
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
).pipe(Command.withDescription('Send a message and run the native agent loop, streaming its text deltas; asks before tool calls.'))

const runs = Command.make('runs').pipe(
  Command.withDescription('Durable runs: list, inspect, approve, cancel.'),
  Command.withSubcommands([
    Command.make('list', {}, () =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.list(),
      ),
    ).pipe(Command.withDescription('List runs, most recently updated first.')),
    Command.make('show', { runId: Argument.String('id').pipe(Argument.withDescription('Run id.')) }, config =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.show(config.runId),
      ),
    ).pipe(Command.withDescription('Show one run as JSON, including its pending approval and committed activities.')),
    Command.make('approve', { runId: Argument.String('id').pipe(Argument.withDescription('Run id.')) }, config =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.approve(config.runId),
      ),
    ).pipe(Command.withDescription('Approve the call a run waits for and resume it.')),
    Command.make('cancel', { runId: Argument.String('id').pipe(Argument.withDescription('Run id.')) }, config =>
      run(
        () => import('./commands/runs.ts'),
        module => module.runs.cancel(config.runId),
      ),
    ).pipe(Command.withDescription('Cancel a run (a parked run at once, a running one at its next boundary).')),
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
).pipe(Command.withDescription('Serve the transport (WebSocket + HTTP) and print its URL. Needs server.tokens in config.'))

const plugins = Command.make('plugins').pipe(
  Command.withDescription('Hot plugin versions.'),
  Command.withSubcommands([
    Command.make('history', {}, () =>
      run(
        () => import('./commands/plugins.ts'),
        module => module.runPluginsHistory(),
      ),
    ).pipe(Command.withDescription('Every plugin version this installation tried to load, with its status.')),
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
    ).pipe(Command.withDescription('Serve a previous plugin version again.')),
  ]),
)

const workspaces = Command.make('workspaces').pipe(
  Command.withDescription("One JJ workspace per thread: list them, integrate a thread's work onto its base."),
  Command.withSubcommands([
    Command.make('list', {}, () =>
      run(
        () => import('./commands/workspaces.ts'),
        module => module.workspaces.list(),
      ),
    ).pipe(Command.withDescription('Every recorded thread workspace: thread, base revision and directory.')),
    Command.make('integrate', { thread: Argument.String('thread').pipe(Argument.withDescription('Thread id whose workspace to integrate.')) }, config =>
      run(
        () => import('./commands/workspaces.ts'),
        module => module.workspaces.integrate(config.thread),
      ),
    ).pipe(Command.withDescription('Rebase the workspace onto its base and advance the base bookmark when clean; prints the result as JSON.')),
  ]),
)

const serverUrlFlag = Flag.optional(Flag.String('url')).pipe(
  Flag.withDescription('`mao serve` address when it is not server.host:server.port (for example after `mao serve --port 0`).'),
)

const fleet = Command.make('fleet').pipe(
  Command.withDescription("This installation's fleet coordinator (fleet.enabled in config.json, hosted by `mao serve`)."),
  Command.withSubcommands([
    Command.make('enroll', { url: serverUrlFlag }, config =>
      run(
        () => import('./commands/fleet.ts'),
        module => module.fleet.enroll({ url: Option.getOrUndefined(config.url) }),
      ),
    ).pipe(Command.withDescription('Issue a short-lived token and print the `mao worker join` command for the other machine.')),
    Command.make('workers', { url: serverUrlFlag }, config =>
      run(
        () => import('./commands/fleet.ts'),
        module => module.fleet.workers({ url: Option.getOrUndefined(config.url) }),
      ),
    ).pipe(Command.withDescription('Workers connected to the coordinator, with capabilities and cached blobs.')),
  ]),
)

const worker = Command.make('worker').pipe(
  Command.withDescription('Fleet workers: dial out to a coordinator and serve its work.'),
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
              tools: Option.map(config.tools, value =>
                value
                  .split(',')
                  .map(tool => tool.trim())
                  .filter(tool => tool.length > 0),
              ).pipe(Option.getOrUndefined),
            }),
        ),
    ).pipe(Command.withDescription('Enroll with the coordinator and serve its snapshots, shards and commands; no inbound port.')),
  ]),
)

const tests = Command.make('tests').pipe(
  Command.withDescription('Run test files through the fleet: planned here or sharded across workers.'),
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
    ).pipe(Command.withDescription('Plan, snapshot and run each test file as its own process; prints the placement and results as JSON.')),
  ]),
)

const federation = Command.make('federation').pipe(
  Command.withDescription('Share individual threads with another installation (federation.enabled in config.json).'),
  Command.withSubcommands([
    Command.make('id', {}, () =>
      run(
        () => import('./commands/federation.ts'),
        module => module.federation.id(),
      ),
    ).pipe(Command.withDescription("This installation's did:key and the URL peers reach it at; creates the key on first use.")),
  ]),
)

const share = Command.make(
  'share',
  {
    thread: Argument.String('thread').pipe(Argument.withDescription('Thread id (or owner-keyed mao:// resource id) this installation hosts.')),
    grantee: Flag.String('with').pipe(Flag.withDescription("The other participant's did:key (mao op run identities.ensure on their installation).")),
    ops: Flag.String('ops').pipe(Flag.withDefault('send,list,watch'), Flag.withDescription('Comma-separated operations: send, list, watch.')),
  },
  config =>
    run(
      () => import('./commands/federation.ts'),
      module =>
        module.federation.share({
          thread: config.thread,
          grantee: config.grantee,
          operations: config.ops
            .split(',')
            .map(name => name.trim())
            .filter(name => name.length > 0),
        }),
    ),
).pipe(Command.withDescription('Sign a capability for another installation and print the invitation as JSON. Hand it over out of band.'))

const accept = Command.make(
  'accept',
  { invitation: Argument.String('invitation').pipe(Argument.withDescription('The invitation JSON `mao share` printed.')) },
  config =>
    run(
      () => import('./commands/federation.ts'),
      module => module.federation.accept(config.invitation),
    ),
).pipe(Command.withDescription('Verify and store an invitation, so this installation can call the shared thread.'))

const memory = Command.make('memory').pipe(
  Command.withDescription('Durable notes and ranked search.'),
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
          module =>
            module.memory.note({
              text: config.text,
              scope: config.scope,
              kind: config.kind,
              tags: config.tags
                .split(',')
                .map(tag => tag.trim())
                .filter(tag => tag.length > 0),
            }),
        ),
    ).pipe(Command.withDescription('Save a durable note.')),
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
          module =>
            module.memory.search({
              query: config.query,
              scope: Option.getOrUndefined(config.scope),
              limit: Option.getOrUndefined(config.limit),
            }),
        ),
    ).pipe(Command.withDescription('Search notes by words, ranked by match, recency and kind.')),
  ]),
)

/** No arguments: a short runtime status, then the usage block. `mao --help` renders the generated help instead. */
const statusAndHelp = () =>
  run(
    () => import('./commands/status.ts'),
    module => module.runStatus(),
  ).pipe(Effect.andThen(Effect.flatMap(Output, out => out.line(''))), Effect.andThen(Effect.flatMap(Output, out => out.line(usage))))

// `withHandler` must come before `withSubcommands`: the later combinator owns parsing, and a handler added after the
// subcommands would be the one that always runs (effect/cli 4.1.5).
export const cli = Command.make('mao', {}).pipe(
  Command.withDescription('maocode: operations, threads, durable runs and a native agent loop.'),
  Command.withHandler(statusAndHelp),
  Command.withSubcommands([ops, op, threads, chat, runs, serve, plugins, workspaces, memory, fleet, worker, tests, federation, share, accept]),
)

/** The `mao` command line. Effect log records (plugin-load warnings, failed boot recovery) are diagnostics: stderr, never results. */
export const runCli = (args: ReadonlyArray<string>) => Command.runWith(cli, { version })(args).pipe(Effect.provideService(Logger.LogToStderr, true))
