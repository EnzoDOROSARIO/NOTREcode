import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, CallerOwner, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Option, Path, Redacted, Schema, Stream } from 'effect'
import { triggersGet } from '../../plugins/triggers/src/contracts.ts'
import { Durations } from '../../plugins/triggers/src/duration.ts'
import { exposeTools } from '../../plugins/mcp/src/contracts.ts'
import { Secrets } from '../../packages/runtime-contracts/src/secrets.ts'
import { DEFAULT_DEFINITION_ID, DEFAULT_PROJECT_SLUG, ThrottleState } from './throttle.ts'

/**
 * The CircleCI throttle on the coordinator: `ciThrottle.tick` runs the fenced core
 * (`tooling/ci-circleci/throttle.ts --once`, proved by `throttle-fence.system.test.ts`) as one child process, so the
 * lock, the in-flight marker, the credits read and the UTC budget ledger stay the one implementation the shell command
 * runs. This plugin adds what the shell loop could not have: a typed operation, an exposure every channel renders, an
 * installation-owned config no caller can point elsewhere, and a permission gate that refuses a caller which is not the
 * owner before the credential is resolved or the network is touched.
 *
 * The trigger is the durable clock: one `timer` trigger the owner creates with `every: 15 minutes`, whose whole action
 * is `Invoke ciThrottle.tick`. `tick` accepts exactly that capability — a timer at the configured cadence, created by a
 * human, naming this operation with no input — or the owner's explicit `confirm: true`. A `pending` marker or a missing
 * `secret:CIRCLECI_TOKEN` answers a hold with the recovery step, never a spend.
 */

export const TICK_OPERATION_ID = 'ciThrottle.tick'

/** The timer cadence the coordinator polls at: the poll interval, not the dispatch interval (the core keeps runs 1 h apart). */
const TIMER_EVERY = '15 minutes'

/** The core's own policy defaults, passed explicitly so the hosted tick cannot inherit a different environment's. */
const MIN_INTERVAL_MINUTES = 60
const DEBOUNCE_MINUTES = 15
const CREDITS_PER_RUN = 647
const PLAN_CREDITS = 30_000

const DEFAULT_API_BASE = 'https://circleci.com'
const DEFAULT_TOKEN_REFERENCE = 'secret:CIRCLECI_TOKEN'

/** The one next step a refused caller gets: the commands that exist, in the owner's words. */
const OWNER_ONLY_HINT =
  'Run `notre ci-throttle tick --yes` as the installation owner, or let the owner’s 15-minute timer invoke it (`notre triggers list` shows it; `notre triggers disable <id>` stops it).'

class CiThrottleRefused extends Schema.TaggedError<CiThrottleRefused>()('CiThrottleRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** What the tick answers: the receipt of one decision, or a hold with the step that releases it. */
export const CiThrottleTickOutput = Schema.Struct({
  decision: Schema.Literals(['started', 'skipped', 'held']),
  /** The core’s own decision line, or the hold’s reason: never a second paraphrase of the policy. */
  reason: Schema.String,
  /** The `origin/main` tip this tick observed before deciding; the pipeline checks out `main`, which may move after it. */
  observedTip: Schema.NullOr(Schema.String),
  /** The pipeline CircleCI accepted, as the trigger answered it; its checked-out revision is a later API read, not `observedTip`. */
  acceptedPipelineId: Schema.NullOr(Schema.String),
  /** The one next step when the tick held; null when it decided. */
  recovery: Schema.NullOr(Schema.String),
  /** The owner’s timer trigger that asked for this tick, null for a direct owner call. */
  timer: Schema.NullOr(Schema.String),
})

export type CiThrottleTickOutput = typeof CiThrottleTickOutput.Type

const ciThrottleTick = defineOperation({
  id: TICK_OPERATION_ID,
  kind: 'mutation',
  description:
    'One fenced CircleCI budget tick for the configured project: hold the state lock, read the period’s credits, decide, and start at most one pipeline, answering the receipt (decision, observed tip, accepted pipeline id) or a hold with its recovery step. Runs only when the user asked. The owner passes confirm: true; otherwise only the owner’s 15-minute timer for this installation invokes it. Spends CircleCI credits and nothing else.',
  input: Schema.Struct({
    confirm: Schema.optionalKey(Schema.Literal(true).annotate({ description: 'The owner’s explicit go-ahead; a timer trigger does not need it.' })),
  }),
  output: CiThrottleTickOutput,
  error: CiThrottleRefused,
})

/** The installation config one project-local plugin file passes: immutable per generation, never read from a call. */
export interface CiThrottleOptions {
  /** The checkout whose `origin/main` the core reads. Default: this repository. */
  readonly repo?: string
  /** The ledger the core keeps. Default: `~/.cache/notrecode/ci-throttle.json`, the same file `--once` writes. */
  readonly stateFile?: string
  /** The CircleCI project. Default: this repository’s GitHub App project. */
  readonly projectSlug?: string
  /** The pipeline definition to start. Default: the project’s `build-and-test`. */
  readonly definitionId?: string
  /** The API base; a rehearsal points it at a loopback server. Default `https://circleci.com`. */
  readonly apiBase?: string
  /** The throttle script the tick runs. Default: the file beside this module. */
  readonly script?: string
  /** The advertised secret reference; resolved host-side at each tick. Default `secret:CIRCLECI_TOKEN`. */
  readonly tokenReference?: string
  /** The cadence the owner’s timer must have: a trigger at any other interval is refused. Default `15 minutes`. */
  readonly timerEvery?: string
  /** The shortest gap between two dispatches. Default 60. */
  readonly minIntervalMinutes?: number
  /** How long a young `main` tip waits for its burst. Default 15. */
  readonly debounceMinutes?: number
  /** What one run costs, for the daily budget. Default 647 (measured). */
  readonly creditsPerRun?: number
  /** The plan’s monthly allowance. Default 30,000 (the Free plan). */
  readonly planCredits?: number
}

const Installation = Schema.Struct({
  repo: Schema.optionalKey(Schema.NonEmptyString),
  stateFile: Schema.optionalKey(Schema.NonEmptyString),
  projectSlug: Schema.optionalKey(Schema.NonEmptyString),
  definitionId: Schema.optionalKey(Schema.NonEmptyString),
  apiBase: Schema.optionalKey(Schema.NonEmptyString),
  script: Schema.optionalKey(Schema.NonEmptyString),
  tokenReference: Schema.optionalKey(Schema.NonEmptyString),
  timerEvery: Schema.optionalKey(Schema.NonEmptyString),
  minIntervalMinutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  debounceMinutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  creditsPerRun: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  planCredits: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
})

type Installation = typeof Installation.Type

/** What one tick may rely on: every default resolved once, per generation, before any call. */
interface Resolved {
  readonly repo: string
  readonly stateFile: string
  readonly script: string
  readonly projectSlug: string
  readonly definitionId: string
  readonly apiBase: string
  readonly tokenReference: string
  readonly timerEvery: string
  readonly minIntervalMinutes: number
  readonly debounceMinutes: number
  readonly creditsPerRun: number
  readonly planCredits: number
}

/** What setup captures for the generation: the services a contribution cannot ask for at run time (its `R` is `Kernel`). */
interface Services {
  readonly fs: FileSystem.FileSystem
  /** The interpreter running the coordinator, so the core runs on the same Node. */
  readonly execPath: string
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  /** The installation’s `secret:ALIAS` chain: `None` when this runtime provides none, `None` per alias it cannot set. */
  readonly resolveSecret: (ref: string) => Effect.Effect<Option.Option<Redacted.Redacted<string>>>
}

const stateJson = Schema.fromJsonString(ThrottleState)

/** One generation’s config: decoded once, defaults resolved against this installation’s paths. */
const resolveConfig = Effect.fn('ci throttle config')(function* (options: CiThrottleOptions) {
  const path = yield* Path.Path
  const decoded = yield* Schema.decodeUnknownEffect(Installation)(options)

  return {
    repo: decoded.repo ?? path.resolve(import.meta.dirname, '..', '..'),
    stateFile: decoded.stateFile ?? path.join((yield* (yield* Host).env)['HOME'] ?? '.', '.cache/notrecode/ci-throttle.json'),
    script: decoded.script ?? path.join(import.meta.dirname, 'throttle.ts'),
    projectSlug: decoded.projectSlug ?? DEFAULT_PROJECT_SLUG,
    definitionId: decoded.definitionId ?? DEFAULT_DEFINITION_ID,
    apiBase: decoded.apiBase ?? DEFAULT_API_BASE,
    tokenReference: decoded.tokenReference ?? DEFAULT_TOKEN_REFERENCE,
    timerEvery: decoded.timerEvery ?? TIMER_EVERY,
    minIntervalMinutes: decoded.minIntervalMinutes ?? MIN_INTERVAL_MINUTES,
    debounceMinutes: decoded.debounceMinutes ?? DEBOUNCE_MINUTES,
    creditsPerRun: decoded.creditsPerRun ?? CREDITS_PER_RUN,
    planCredits: decoded.planCredits ?? PLAN_CREDITS,
  } satisfies Resolved
})

const throttleFailedHint = (reason: string) =>
  `${reason} Run \`node tooling/ci-circleci/throttle.ts --once\` from the checkout to see the core’s own message, then fix what it names.`

/** The first non-empty line of a child’s stderr: the tick reports the core’s sentence, never a log. */
const firstLine = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .find(line => line.length > 0) ?? ''

/** The one line a decision prints; `would run:` only appears without a token, which the tick never allows. */
const outputLine = (stdout: string) =>
  stdout
    .split('\n')
    .map(line => line.trim())
    .find(line => line.startsWith('started pipeline ') || line.startsWith('no run: '))

const startedOf = (line: string) => /^started pipeline (\S+) for main ([0-9a-f]{7,40})/u.exec(line)

/** One child process, closed with the call: git’s tip read and the core’s tick are the whole of this plugin’s I/O. */
const runScoped = (
  services: Services,
  input: {
    readonly command: string
    readonly args: ReadonlyArray<string>
    readonly cwd: string
    readonly env?: Record<string, string>
  },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* services.spawner.spawn(
        ChildProcess.make(input.command, [...input.args], {
          cwd: input.cwd,
          stdin: 'ignore',
          // The core needs git from PATH and the caller’s HOME; the token and the endpoint are the only values this
          // tick adds, both from the installation config (the token from the secret chain).
          extendEnv: true,
          env: input.env ?? {},
        }),
      )
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { code: Number(code), stdout, stderr }
    }),
  )

/** The tip this tick observed, read the way the core reads it: `origin/main` on the configured checkout. */
const observedTipOf = (services: Services, config: Resolved) =>
  runScoped(services, { command: 'git', args: ['ls-remote', 'origin', 'refs/heads/main'], cwd: config.repo }).pipe(
    Effect.map(outcome => /^([0-9a-f]{40})\t/u.exec(outcome.stdout)?.[1] ?? null),
    Effect.orElseSucceed(() => null),
  )

const held = (input: {
  readonly reason: string
  readonly recovery: string
  readonly observedTip: string | null
  readonly timer: string | null
}): CiThrottleTickOutput => ({
  decision: 'held',
  reason: input.reason,
  observedTip: input.observedTip,
  acceptedPipelineId: null,
  recovery: input.recovery,
  timer: input.timer,
})

const decided = (input: {
  readonly decision: 'started' | 'skipped'
  readonly reason: string
  readonly observedTip: string | null
  readonly acceptedPipelineId: string | null
  readonly timer: string | null
}): CiThrottleTickOutput => ({ ...input, recovery: null })

const pendingRecovery =
  'Read https://app.circleci.com/pipelines for the pipeline that attempt created, then run `node tooling/ci-circleci/throttle.ts --reconcile-pipeline <id>`; no run starts until then.'

/** What the gate answers: the owner’s timer or the owner’s own call, or the hold a mis-set or unapproved timer gets. */
type Admission =
  | { readonly tag: 'permitted'; readonly timer: string | null }
  | { readonly tag: 'held'; readonly timer: string | null; readonly reason: string; readonly recovery: string }

const timerRecovery =
  'Create the one approved timer as the owner: `notre triggers create --name ci-throttle --source.type timer --source.config \'{"every":"15 minutes"}\' --action \'{"_tag":"Invoke","operation":"ciThrottle.tick","input":{}}\'`, and disable any other ciThrottle timer.'

const JsonRecord = Schema.Record(Schema.String, Schema.Json)

/** A trigger action with no input is the exact capability; anything the tick would have to interpret is held. */
const emptyObject = (value: typeof Schema.Json.Type) =>
  Option.match(Schema.decodeUnknownOption(JsonRecord)(value), { onNone: () => false, onSome: record => Object.keys(record).length === 0 })

const refused = (message: string) => new CiThrottleRefused({ message, hint: OWNER_ONLY_HINT })

/**
 * Who may spend: the owner, or the owner’s exact timer. A caller that reached this kernel through a server is the owner
 * only when the transport says so (`CallerOwner`); an agent, a guest and a peer are refused, before the secret chain or
 * any request runs. A timer is checked against the trigger store — created by a human, enabled, a timer at the
 * configured cadence, invoking this operation with no input — and anything else is a hold for its owner to fix, so the
 * fire records why instead of losing a message at the trigger boundary.
 */
const admit = Effect.fn('ci throttle admit')(function* (input: { readonly confirm: true | undefined; readonly config: Resolved }) {
  const invocation = yield* CurrentInvocation
  const participant = invocation.participant
  const grant = yield* CallerGrant
  if (grant !== undefined && !(yield* CallerOwner))
    return yield* refused('this session is not the installation owner, so it may not spend the installation’s CI credits.')
  if (participant.kind === 'human') {
    if (input.confirm !== true) return yield* refused('the owner did not confirm this tick, and a tick spends CircleCI credits.')
    return { tag: 'permitted', timer: null } satisfies Admission
  }
  if (participant.kind !== 'automation' || !participant.id.startsWith('trigger:'))
    return yield* refused(`a ${participant.kind} caller cannot spend the owner’s CI credits.`)
  const triggerId = participant.id.slice('trigger:'.length)
  const heldTimer = (reason: string): Admission => ({ tag: 'held', timer: triggerId, reason, recovery: timerRecovery })
  const approvedBy = participant.onBehalfOf
  if (approvedBy === undefined || approvedBy.kind !== 'human')
    return heldTimer(`the timer ${triggerId} was not created by the owner, so it carries no approval to spend`)
  const kernel = yield* Kernel
  const found = yield* Effect.result(kernel.invoke(triggersGet, { id: triggerId }))
  if (found._tag === 'Failure') return heldTimer(`the timer ${triggerId} is not in this installation’s trigger store`)
  const trigger = found.success
  if (!trigger.enabled) return heldTimer(`the timer ${triggerId} is disabled, so it runs nothing`)
  const every = typeof trigger.source.config === 'object' && trigger.source.config !== null ? trigger.source.config['every'] : undefined
  if (trigger.source.type !== 'timer' || typeof every !== 'string')
    return heldTimer(`the capability ${triggerId} is not a timer, so it cannot schedule the throttle`)
  const expected = Durations.parse(input.config.timerEvery)
  if (expected === undefined) return yield* refused(`the configured timerEvery "${input.config.timerEvery}" is not a duration.`)

  if (Durations.parse(every) !== expected)
    return heldTimer(`the timer ${triggerId} fires every ${every}, not ${input.config.timerEvery}, so it is not the approved cadence`)
  const action = trigger.action
  if (action._tag !== 'Invoke' || action.operation !== TICK_OPERATION_ID)
    return heldTimer(`the timer ${triggerId} does not invoke ${TICK_OPERATION_ID}, so it is not this capability`)
  if (!emptyObject(action.input)) return heldTimer(`the timer ${triggerId} carries input, and this tick takes only confirm`)
  return { tag: 'permitted', timer: triggerId } satisfies Admission
})

/** The state the core wrote, or null when the tick held before one existed. */
const readState = (services: Services, config: Resolved) =>
  Effect.gen(function* () {
    const exists = yield* services.fs.exists(config.stateFile).pipe(Effect.orElseSucceed(() => false))
    if (!exists) return null
    const text = yield* services.fs.readFileString(config.stateFile).pipe(Effect.orElseSucceed(() => ''))

    return Option.getOrNull(Schema.decodeUnknownOption(stateJson)(text))
  })

const pendingOf = (state: typeof ThrottleState.Type | null) =>
  state === null || state.inFlight === undefined || state.inFlight === null ? null : state.inFlight

/**
 * One tick: refuse a foreign caller, resolve `secret:CIRCLECI_TOKEN`, run the fenced core on the installation config,
 * then read the receipt it wrote. The core owns every policy decision; this function reports it.
 */
const tick = Effect.fn('ci throttle tick')(function* (input: { readonly confirm: true | undefined; readonly config: Resolved; readonly services: Services }) {
  const config = input.config
  const admission = yield* admit({ confirm: input.confirm, config })
  const observedTip = yield* observedTipOf(input.services, config)
  if (admission.tag === 'held') return held({ reason: admission.reason, recovery: admission.recovery, observedTip, timer: admission.timer })
  const token = yield* input.services.resolveSecret(config.tokenReference)
  if (Option.isNone(token))
    return held({
      reason: `${config.tokenReference} is not set, so this tick cannot read the period’s credits or start a pipeline`,
      recovery: 'Run `notre secrets set CIRCLECI_TOKEN` (or export the variable the alias maps to); the next timer tick picks it up.',
      observedTip,
      timer: admission.timer,
    })
  const before = pendingOf(yield* readState(input.services, config))
  if (before !== null)
    return held({
      reason: `a pipeline start for main ${before.sha} at ${before.at} is unconfirmed, and a second trigger would spend twice on one SHA`,
      recovery: pendingRecovery,
      observedTip,
      timer: admission.timer,
    })
  const outcome = yield* runScoped(input.services, {
    command: input.services.execPath,
    args: [
      config.script,
      '--once',
      '--repo',
      config.repo,
      '--state',
      config.stateFile,
      '--project-slug',
      config.projectSlug,
      '--definition-id',
      config.definitionId,
      '--min-interval-minutes',
      String(config.minIntervalMinutes),
      '--debounce-minutes',
      String(config.debounceMinutes),
      '--credits-per-run',
      String(config.creditsPerRun),
      '--plan-credits',
      String(config.planCredits),
    ],
    cwd: config.repo,
    env: { CIRCLECI_TOKEN: Redacted.value(token.value), CIRCLECI_API_BASE: config.apiBase },
  })
  const line = outputLine(outcome.stdout)
  const after = yield* readState(input.services, config)
  const pending = pendingOf(after)
  if (pending !== null)
    return held({
      reason: `a pipeline start for main ${pending.sha} at ${pending.at} is unconfirmed; the core kept its in-flight marker`,
      recovery: pendingRecovery,
      observedTip,
      timer: admission.timer,
    })
  if (line === undefined)
    return yield* new CiThrottleRefused({
      message: `the throttle core failed for main ${observedTip ?? 'unknown'}: ${firstLine(outcome.stderr) || `exit ${outcome.code}`}`,
      hint: throttleFailedHint('The core did not answer a decision.'),
    })
  const started = startedOf(line)
  if (started !== null)
    return decided({
      decision: 'started',
      reason: line.slice('started pipeline '.length),
      observedTip: after?.lastTriggered?.sha ?? observedTip,
      acceptedPipelineId: started[1] ?? null,
      timer: admission.timer,
    })
  if (line.startsWith('no run: unread budget:'))
    return held({
      reason: line.slice('no run: '.length),
      recovery: 'The budget read is retryable: the next timer tick reads Insights again, and a run starts only once it answers.',
      observedTip,
      timer: admission.timer,
    })
  if (line.startsWith('no run: pending:'))
    return held({ reason: line.slice('no run: '.length), recovery: pendingRecovery, observedTip, timer: admission.timer })
  if (line.startsWith('no run: '))
    return decided({ decision: 'skipped', reason: line.slice('no run: '.length), observedTip, acceptedPipelineId: null, timer: admission.timer })
  return yield* refused(`the throttle core answered a line this tick cannot read: ${line}`)
})

/**
 * The plugin: the typed tick, its standard exposure, and the timer capability it accepts. `options` is the
 * installation config one project-local plugin file passes; it is decoded once, per generation, and never read from an
 * operation’s input.
 */
export const ciThrottlePlugin = (options: CiThrottleOptions = {}) =>
  definePlugin({
    id: 'ci-throttle',
    version: '1.0.0',
    operations: [ciThrottleTick],
    setup: Effect.gen(function* () {
      const config = yield* resolveConfig(options)
      // A contribution’s `R` is `Kernel`: the services a tick needs are captured here, once per generation.
      const secrets = yield* Effect.serviceOption(Secrets)
      const services: Services = {
        fs: yield* FileSystem.FileSystem,
        execPath: (yield* Host).execPath,
        spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
        resolveSecret: ref => (Option.isNone(secrets) ? Effect.succeed(Option.none()) : secrets.value.resolve(ref).pipe(Effect.option)),
      }

      return [
        contribute(ciThrottleTick).impl({
          name: 'core',
          run: input =>
            tick({ confirm: input.confirm, config, services }).pipe(
              // A filesystem or spawn failure becomes the operation’s own typed refusal with one recovery step.
              Effect.catchTag('PlatformError', error =>
                Effect.fail(
                  new CiThrottleRefused({
                    message: `the throttle tick could not run its core: ${error.message}`,
                    hint: 'Check that the checkout and the state file are readable, and that node and git are on PATH, then let the next tick run.',
                  }),
                ),
              ),
            ),
        }),
        // The one declaration: an agent tool where the owner allows it, `notre ci-throttle tick` in the CLI, and the
        // palette action. `whenLoaded` keeps the plugin usable in a kernel without the MCP surface (a bare test node).
        whenLoaded(
          exposeTools({
            name: 'ci-throttle',
            entries: [
              {
                _tag: 'Tool',
                operation: TICK_OPERATION_ID,
                destructive: true,
                cli: { path: ['ci-throttle', 'tick'], capabilities: [] },
                render: {
                  _tag: 'Text',
                  lines: ['{decision}: {reason}', 'tip {observedTip|default:unknown} · pipeline {acceptedPipelineId|default:none}[[ · next: {recovery}]]'],
                },
              },
            ],
          }),
        ),
      ]
    }),
  })
