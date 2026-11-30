import { Kernel } from '@maocode/kernel'
import { Duration, Effect, Option, Schema, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { SourceFailed, type SourceEvent } from '../contracts.ts'
import { Durations } from '../duration.ts'
import { triggerSource } from '../source.ts'
import { type Json, Template } from '../template.ts'

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))
const toJson = Schema.decodeUnknownEffect(Schema.Json)

/** FNV-1a: a short, stable fingerprint of an observed value, so the cursor never stores large output. */
const fingerprint = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

const outputLimit = 256_000

interface CommandResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/** Runs one command to completion (Template.bounded output, timeout kills the process group). */
const runCommand = (
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  input: { readonly command: ChildProcess.Command; readonly timeoutMs: number },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(input.command)
      const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
        Stream.runFold(
          Stream.decodeText(stream),
          () => '',
          (text, chunk) => (text.length > outputLimit ? text : text + chunk),
        )
      const [exitCode, stdout, stderr] = yield* Effect.all([handle.exitCode, collect(handle.stdout), collect(handle.stderr)], { concurrency: 'unbounded' })
      return { exitCode: Number(exitCode), stdout, stderr } satisfies CommandResult
    }),
  ).pipe(
    Effect.timeoutOption(Duration.millis(input.timeoutMs)),
    Effect.flatMap(Option.match({ onNone: () => Effect.fail(`timed out after ${input.timeoutMs} ms`), onSome: Effect.succeed })),
  )

const shellCommand = (command: string, cwd: string | undefined) =>
  ChildProcess.make(command, { shell: true, stdin: 'ignore', forceKillAfter: '1 second', ...(cwd === undefined ? {} : { cwd }) })

/**
 * Observes `observe` every `every` milliseconds and emits when the observed value changes. The first observation only
 * records the value, unless `fireOnStart`; a failed observation is skipped (logged) and retried next round.
 */
const changes = (options: {
  readonly everyMs: number
  readonly previous: Json | null
  readonly fireOnStart: boolean
  readonly observe: Effect.Effect<Json, string, Kernel>
  readonly toEvents: (current: Json, previous: Json | null) => ReadonlyArray<SourceEvent>
  readonly label: string
}) =>
  Stream.paginate({ previous: options.previous, first: true }, state =>
    Effect.gen(function* () {
      if (!state.first) yield* Effect.sleep(Duration.millis(options.everyMs))
      const observed = yield* Effect.result(options.observe)
      if (observed._tag === 'Failure') {
        yield* Effect.logWarning(`${options.label}: ${observed.failure}; it is observed again in ${Durations.describe(options.everyMs)}`)
        return [[], Option.some({ previous: state.previous, first: false })] as const
      }
      const current = observed.success
      const next = Option.some({ previous: current, first: false })
      if (JSON.stringify(current) === JSON.stringify(state.previous)) return [[], next] as const
      const cursor: Json = { last: current }
      const checkpoint: SourceEvent = { key: null, subject: null, summary: '', data: null, cursor, checkpoint: true }
      if (state.previous === null && !options.fireOnStart) return [[checkpoint], next] as const
      const events = options.toEvents(current, state.previous).map(event => ({ ...event, cursor }))
      // A change nobody listens to still moves the cursor, so a restart compares against what was last seen.
      return [events.length === 0 ? [checkpoint] : events, next] as const
    }),
  )

const PollConfig = Schema.Struct({
  every: Schema.optionalKey(Schema.String).annotate({ description: 'Interval, default 1m.' }),
  command: Schema.optionalKey(Schema.String).annotate({ description: 'A shell command; its stdout (JSON when it parses) is the observed value.' }),
  operation: Schema.optionalKey(Schema.String).annotate({ description: 'Or an operation id whose output is the observed value.' }),
  input: Schema.optionalKey(Schema.Json),
  cwd: Schema.optionalKey(Schema.String),
  select: Schema.optionalKey(Schema.String).annotate({ description: 'A dotted path into the JSON value; only that part counts as a change.' }),
  timeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 }))),
  fireOnStart: Schema.optionalKey(Schema.Boolean),
})
type PollConfig = typeof PollConfig.Type

const ScriptConfig = Schema.Struct({
  command: Schema.NonEmptyString.annotate({ description: 'A long-running shell command; every stdout line is an event (JSON lines keep their fields).' }),
  cwd: Schema.optionalKey(Schema.String),
})

const PrConfig = Schema.Struct({
  repo: Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/)).annotate({ description: 'owner/name' }),
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  every: Schema.optionalKey(Schema.String),
  events: Schema.optionalKey(Schema.Array(Schema.Literals(['merged', 'closed', 'reopened', 'review', 'checks', 'comment', 'push']))),
  gh: Schema.optionalKey(Schema.String).annotate({ description: 'The gh executable (default `gh`), authenticated with `gh auth login`.' }),
})

/** One `statusCheckRollup` entry: a CheckRun (`status`/`conclusion`) or a legacy commit StatusContext (`state`). */
const Check = Schema.Struct({
  conclusion: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  state: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const PrView = Schema.Struct({
  state: Schema.String,
  url: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  mergedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reviewDecision: Schema.optionalKey(Schema.NullOr(Schema.String)),
  headRefOid: Schema.optionalKey(Schema.String),
  comments: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  statusCheckRollup: Schema.optionalKey(Schema.Array(Check)),
})
const decodePrView = Schema.decodeUnknownOption(PrView)

const checkPending = (check: typeof Check.Type) =>
  (check.status !== undefined && check.status !== null && check.status !== 'COMPLETED') || check.state === 'PENDING'

const checkFailing = (check: typeof Check.Type) =>
  check.conclusion === 'FAILURE' || check.conclusion === 'TIMED_OUT' || check.conclusion === 'CANCELLED' || check.state === 'FAILURE' || check.state === 'ERROR'

/** The fields of a PR whose changes are events; small, so it is the cursor itself. */
const prSnapshot = (view: typeof PrView.Type): Json => {
  const checks = view.statusCheckRollup ?? []
  const pending = checks.some(checkPending)
  const failing = checks.some(checkFailing)
  return {
    state: view.state,
    mergedAt: view.mergedAt ?? null,
    review: view.reviewDecision ?? null,
    head: view.headRefOid ?? null,
    comments: view.comments?.length ?? 0,
    checks: checks.length === 0 ? 'none' : pending ? 'pending' : failing ? 'failing' : 'passing',
    url: view.url ?? null,
    title: view.title ?? null,
  }
}

/** Event names a change between two PR snapshots means. */
const prEvents = (current: Json, previous: Json | null): ReadonlyArray<{ readonly name: string; readonly detail: string }> => {
  const changed = (key: string) => JSON.stringify(Template.fieldOf(current, key)) !== JSON.stringify(Template.fieldOf(previous, key))
  const state = String(Template.fieldOf(current, 'state'))
  const events: Array<{ name: string; detail: string }> = []
  if (changed('state') || previous === null) {
    if (state === 'MERGED') events.push({ name: 'merged', detail: String(Template.fieldOf(current, 'mergedAt')) })
    if (state === 'CLOSED') events.push({ name: 'closed', detail: 'closed' })
    if (state === 'OPEN' && previous !== null) events.push({ name: 'reopened', detail: 'open' })
  }
  if (previous !== null) {
    if (changed('review') && Template.fieldOf(current, 'review') !== null) events.push({ name: 'review', detail: String(Template.fieldOf(current, 'review')) })
    // Keyed by head, not by the aggregate alone: a push whose checks finish before the next poll with the same result
    // as the previous head must still say checks settled for the new head.
    if ((changed('checks') || changed('head')) && Template.fieldOf(current, 'checks') !== 'pending')
      events.push({ name: 'checks', detail: `${String(Template.fieldOf(current, 'head'))}:${String(Template.fieldOf(current, 'checks'))}` })
    if (changed('comments') && Number(Template.fieldOf(current, 'comments')) > Number(Template.fieldOf(previous, 'comments')))
      events.push({ name: 'comment', detail: String(Template.fieldOf(current, 'comments')) })
    if (changed('head')) events.push({ name: 'push', detail: String(Template.fieldOf(current, 'head')) })
  }
  return events
}

const failed = (type: string, hint: string) => (cause: unknown) =>
  new SourceFailed({ type, message: cause instanceof Error ? cause.message : String(cause), hint })

/** Sources that run commands: `poll` (a command or operation, fire on change), `script` (stdout lines) and `github.pr` (gh). */
export const commandSources = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service']) => [
  ...triggerSource({
    type: 'poll',
    description: 'Runs a command or an operation on an interval and fires when its output (or the `select`ed part) changes.',
    config: PollConfig,
    validate: (config: PollConfig) => {
      if ((config.command === undefined) === (config.operation === undefined)) return 'set exactly one of command or operation'
      if (config.every !== undefined && Durations.parse(config.every) === undefined) return `every: cannot read "${config.every}" as a duration`
      return null
    },
    describe: config => ({
      summary: `poll ${config.command ?? config.operation ?? ''}${config.select === undefined ? '' : ` .${config.select}`} every ${Durations.describe(Durations.parse(config.every ?? '1m') ?? 60_000)}`,
    }),
    events: (config, context) => {
      const select = (value: Json): Json => (config.select === undefined ? value : (Template.readPath(value, config.select) ?? null))
      const timeoutMs = (config.timeoutSeconds ?? 60) * 1000
      const observe: Effect.Effect<Json, string, Kernel> =
        config.operation !== undefined
          ? Effect.gen(function* () {
              const kernel = yield* Kernel
              const output = yield* kernel
                .invokeEncoded(config.operation ?? '', config.input ?? {})
                .pipe(Effect.mapError(error => `${config.operation}: ${error._tag}`))
              return select(yield* Effect.mapError(toJson(output), error => error.message))
            })
          : Effect.gen(function* () {
              const result = yield* runCommand(spawner, { command: shellCommand(config.command ?? '', config.cwd), timeoutMs }).pipe(
                Effect.mapError(error => `\`${config.command}\` failed: ${String(error)}`),
              )
              if (result.exitCode !== 0) return yield* Effect.fail(`\`${config.command}\` exited ${result.exitCode}: ${result.stderr.trim().slice(0, 300)}`)
              const text = result.stdout.trim()
              return select(Option.getOrElse(decodeJson(text), (): Json => text))
            })
      const previous = Template.objectOf(context.cursor)['last'] ?? null
      return changes({
        everyMs: Durations.parse(config.every ?? '1m') ?? 60_000,
        previous,
        fireOnStart: config.fireOnStart ?? false,
        observe,
        label: `poll ${config.command ?? config.operation}`,
        toEvents: (current, before) => [
          {
            key: `poll:${fingerprint(JSON.stringify(current))}`,
            subject: null,
            summary: `${config.command ?? config.operation} changed${typeof current === 'string' ? `: ${current.slice(0, 120)}` : ''}`,
            data: { value: Template.bounded(current), previous: Template.bounded(before ?? null) },
          },
        ],
      })
    },
  }),
  ...triggerSource({
    type: 'script',
    description: 'A custom long-running command: every stdout line is an event (a JSON line keeps its fields; `key`/`id` dedups, `summary` describes).',
    config: ScriptConfig,
    describe: config => ({ summary: `script ${config.command}` }),
    events: config =>
      Stream.unwrap(
        Effect.map(spawner.spawn(shellCommand(config.command, config.cwd)), handle =>
          handle.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.filter(line => line.trim().length > 0),
            Stream.map((line): SourceEvent => {
              const parsed = decodeJson(line)
              const data: Json = Option.match(parsed, {
                onNone: () => ({ line }),
                onSome: value => (Template.isJsonObject(value) ? value : { line, value }),
              })
              const keyField = Template.fieldOf(data, 'key') ?? Template.fieldOf(data, 'id')
              const summary = Template.fieldOf(data, 'summary')
              return {
                key: typeof keyField === 'string' || typeof keyField === 'number' ? `script:${keyField}` : null,
                subject: null,
                summary: typeof summary === 'string' ? summary : line.slice(0, 160),
                data: Template.bounded(data),
              }
            }),
          ),
        ),
      ).pipe(Stream.mapError(failed('script', `Check that \`${config.command}\` runs in a shell${config.cwd === undefined ? '' : ` in ${config.cwd}`}.`))),
  }),
  ...triggerSource({
    type: 'github.pr',
    description: 'A GitHub pull request changed, polled with `gh pr view`: merged, closed, reopened, review, checks (settled), comment, push.',
    config: PrConfig,
    validate: config =>
      config.every !== undefined && Durations.parse(config.every) === undefined ? `every: cannot read "${config.every}" as a duration` : null,
    describe: config => ({
      summary: `PR ${config.repo}#${config.number}${config.events === undefined ? '' : ` ${config.events.join('/')}`}`,
      once: config.events !== undefined && config.events.every(name => name === 'merged' || name === 'closed'),
    }),
    events: (config, context) => {
      const wanted: ReadonlyArray<string> | undefined = config.events
      const observe = Effect.gen(function* () {
        const command = ChildProcess.make(
          config.gh ?? 'gh',
          [
            'pr',
            'view',
            String(config.number),
            '--repo',
            config.repo,
            '--json',
            'state,url,title,mergedAt,reviewDecision,headRefOid,comments,statusCheckRollup',
          ],
          { stdin: 'ignore', forceKillAfter: '1 second' },
        )
        const result = yield* runCommand(spawner, { command, timeoutMs: 60_000 }).pipe(
          Effect.mapError(error => `gh failed: ${String(error)} (install gh and run gh auth login)`),
        )
        if (result.exitCode !== 0) return yield* Effect.fail(`gh pr view exited ${result.exitCode}: ${result.stderr.trim().slice(0, 300)}`)
        const view = Option.flatMap(decodeJson(result.stdout), decodePrView)
        if (Option.isNone(view)) return yield* Effect.fail('gh pr view returned no readable PR JSON')
        return prSnapshot(view.value)
      })
      const previous = Template.objectOf(context.cursor)['last'] ?? null
      return changes({
        everyMs: Durations.parse(config.every ?? '1m') ?? 60_000,
        previous,
        // The first observation fires only for a terminal state (asking to wake on a PR that already merged wakes at once).
        fireOnStart: true,
        observe,
        label: `PR ${config.repo}#${config.number}`,
        toEvents: (current, before) =>
          prEvents(current, before)
            .filter(event => (wanted === undefined ? before !== null || event.name === 'merged' || event.name === 'closed' : wanted.includes(event.name)))
            .map(event => ({
              key: `pr:${config.repo}#${config.number}:${event.name}:${event.detail}`,
              subject: null,
              summary: `PR ${config.repo}#${config.number} ${event.name}${event.name === 'review' || event.name === 'checks' ? ` (${String(Template.fieldOf(current, event.name === 'review' ? 'review' : 'checks'))})` : ''}`,
              data: { repo: config.repo, number: config.number, event: event.name, ...Template.objectOf(current) },
            })),
      })
    },
  }),
]
