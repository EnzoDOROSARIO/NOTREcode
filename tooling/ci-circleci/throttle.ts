/* oxlint-disable antislop/no-export-bag -- one throttle seam: the pure policy, the state helpers and the flag parser are what the CLI and the test share, and folding them into a class would hide that decide() reads no environment. */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Effect, FileSystem, Layer, Path, Schema, Stdio, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpIncomingMessage } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * CircleCI ran every push to `main`: 8,342 credits of the Free plan's 30,000 in two days (314 compute minutes from
 * 2026-11-29, hundreds of landings a day), which spent the month by about 2026-12-04. A push no longer runs
 * (`.github/scripts/ci-provider.sh` skips every job after `changes` unless its tip carries `[full-ci]`); a pipeline starts
 * from here, through the CircleCI API, so `main` is tested at most once an hour, after a burst of landings settles, and
 * only while the month's credits last. plans/work/ci-providers.md section 1 holds the decision.
 *
 * `decide` is the whole policy and is pure: the rules run in order and the first refusal answers.
 *
 * 1. Nothing new: `main` is the commit the last run already tested.
 * 2. Min interval: the last run started under 60 min ago.
 * 3. Debounce: `main`'s tip is under 15 min old, so a burst of landings collapses into the run they would all trigger;
 *    after 3 h of waiting a run starts anyway, so a stuck `main` is never left untested for a day. With no earlier trigger
 *    there is nothing to wait out, so the first run is not debounced.
 * 4. Budget: `floor(creditsLeft / daysLeftInPeriod / creditsPerRun)` runs today, against the count in the state file.
 *
 * Every number below carries its reason, and every one is overridable by a flag. `--once` reads `main` from
 * `git ls-remote origin refs/heads/main`, keeps `~/.cache/maocode/ci-throttle.json` (the last trigger and today's count)
 * and starts the project's pipeline definition with `POST /api/v2/project/<slug>/pipeline/run` and `CIRCLECI_TOKEN`, which
 * is never printed.
 */

/** A run at most once an hour: the Free plan is 30,000 credits a month, so a busy day cannot spend the month in a burst. */
const MIN_INTERVAL_MINUTES = 60

/** `main`'s tip younger than this usually grew another landing before a run would start; waiting merges the burst. */
const DEBOUNCE_MINUTES = 15

/** A change waits at most this long for the next run, so a red `main` is never left untested for a whole day. */
const MAX_WAIT_HOURS = 3

/** The Free plan's monthly allowance, unless `--credits-left` names what the owner's Plan → Plan Usage page holds left. */
const FREE_CREDITS_PER_MONTH = 30_000

/** CircleCI's Insights API reports no month-to-date balance; 8,342 credits were measured over 314 compute minutes. */
const MEASURED_CREDITS = 8_342

/** The day the owner's 8,342 credits started being spent: the two days that made a push a month's worth of runs. */
export const MEASURED_SINCE = '2026-11-29T00:00:00Z'

/**
 * One pipeline when the API cannot name the average: a code push is about 80 credits and a full run about 430 at 10
 * credits a minute (plans/work/ci-providers.md section 4), so 250 is the middle of what a triggered run costs.
 */
const FALLBACK_CREDITS_PER_RUN = 250

/**
 * This repository is a CircleCI GitHub App project, so its API slug is `circleci/<org id>/<project id>`, never
 * `gh/astahmer/maocode`: `GET /api/v2/project/gh/astahmer/maocode` answers 404, so the old `gh/org/repo` slug could not
 * reach a pipeline at all. A GitHub App project also triggers through `POST /pipeline/run` with a pipeline definition.
 */
export const DEFAULT_PROJECT_SLUG = 'circleci/Krc1vA6PXLHrCA4m8Gui4v/UG7LvPHxkjD6dcyupVMv41'

/** The project's one pipeline definition (`build-and-test`, reading `.circleci/github-actions-ci.yml`), as CircleCI names it. */
export const DEFAULT_DEFINITION_ID = '0649b3cb-be6b-47a4-bbe3-316e9deb091c'

const pipelineRunUrl = (projectSlug: string) => `https://circleci.com/api/v2/project/${projectSlug}/pipeline/run`
const insightsUrl = (projectSlug: string) => `https://circleci.com/api/v2/insights/${projectSlug}/workflows/ci`

const usage = `usage: node tooling/ci-circleci/throttle.ts --once [flags]

Starts at most one CircleCI pipeline for main, at most once an hour, after a burst settles, inside the free credits.

  --once                        decide, and start the pipeline when the rules say yes
  --credits-left <n>            credits this month's plan has left (default ${FREE_CREDITS_PER_MONTH}, the Free plan; read it on Plan → Plan Usage)
  --credits-per-run <n>         credits one pipeline costs (default ${MEASURED_CREDITS} / the pipelines CircleCI's Insights API counts since ${MEASURED_SINCE}, else ${FALLBACK_CREDITS_PER_RUN})
  --min-interval-minutes <n>    the shortest gap between two runs (default ${MIN_INTERVAL_MINUTES})
  --debounce-minutes <n>        a tip younger than this waits for the landings after it (default ${DEBOUNCE_MINUTES})
  --max-wait-hours <n>          the longest a change waits for the next run (default ${MAX_WAIT_HOURS})
  --repo <path>                 the checkout whose origin/main is read (default this repository)
  --state <path>                last trigger and today's count (default ~/.cache/maocode/ci-throttle.json)
  --project-slug <slug>         the CircleCI project to trigger (default ${DEFAULT_PROJECT_SLUG})
  --definition-id <id>          the pipeline definition to run (default ${DEFAULT_DEFINITION_ID})
  --help                        this text

Environment: CIRCLECI_TOKEN (a personal API token from https://app.circleci.com/settings/user/tokens) and HOME.`

class ThrottleFailed extends Schema.TaggedError<ThrottleFailed>()('ThrottleFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const TriggeredRun = Schema.Struct({ sha: Schema.String, at: Schema.String })

/** What the state file holds: the last pipeline this tool started, and how many it started on `day` (UTC). */
export const ThrottleState = Schema.Struct({
  lastTriggered: Schema.NullOr(TriggeredRun),
  day: Schema.String,
  runsToday: Schema.Int,
})

export type ThrottleState = typeof ThrottleState.Type

const stateJson = Schema.fromJsonString(ThrottleState, { space: 2 })

export const emptyState: ThrottleState = { lastTriggered: null, day: '', runsToday: 0 }

/** The policy numbers, so a flag can change one without a second copy of the rules. */
export interface Policy {
  readonly minIntervalMinutes: number
  readonly debounceMinutes: number
  readonly maxWaitHours: number
}

export const policyDefaults: Policy = { minIntervalMinutes: MIN_INTERVAL_MINUTES, debounceMinutes: DEBOUNCE_MINUTES, maxWaitHours: MAX_WAIT_HOURS }

export interface Decision {
  readonly trigger: boolean
  readonly reason: string
}

export interface DecideInput {
  readonly now: Date
  readonly mainSha: string
  readonly mainCommittedAt: Date
  readonly lastTriggered: { readonly sha: string; readonly at: Date } | null
  readonly creditsLeft: number
  /** Fractional days until the plan's next monthly reset. */
  readonly daysLeftInPeriod: number
  readonly creditsPerRun: number
  /** Triggers already started today, from the state file: rule 4 spends the day's allowance, not only the hour's. */
  readonly runsToday: number
  readonly policy: Policy
}

const short = (sha: string) => sha.slice(0, 12)

const minutesSince = (input: { readonly from: Date; readonly now: Date }) => Math.max(0, (input.now.getTime() - input.from.getTime()) / 60_000)

const minuteLabel = (minutes: number) => {
  const whole = Math.round(minutes)
  return whole < 1 ? 'under a minute' : `${whole} min`
}

const dayLabel = (days: number) => (Math.round(days * 10) / 10).toString()

/** How many runs today the remaining credits can pay for: the budget rule's whole number. */
export const allowedRunsToday = (input: { readonly creditsLeft: number; readonly daysLeftInPeriod: number; readonly creditsPerRun: number }) =>
  Math.floor(input.creditsLeft / Math.max(input.daysLeftInPeriod, 1) / Math.max(input.creditsPerRun, 1))

export const decide = (input: DecideInput): Decision => {
  const last = input.lastTriggered
  if (last !== null && last.sha === input.mainSha)
    return { trigger: false, reason: `nothing new: main is ${short(input.mainSha)}, the commit the last run already tested` }
  if (last !== null) {
    const sinceLast = minutesSince({ from: last.at, now: input.now })
    if (sinceLast < input.policy.minIntervalMinutes)
      return {
        trigger: false,
        reason: `too soon: the last run started ${minuteLabel(sinceLast)} ago, and the throttle starts at most one run every ${input.policy.minIntervalMinutes} min`,
      }
  }
  const tipAge = minutesSince({ from: input.mainCommittedAt, now: input.now })
  const unsettled = tipAge < input.policy.debounceMinutes
  /**
   * The debounce holds a change only while a run started now would still merge the burst it waits for. With no recorded
   * trigger there is nothing to wait out, so the max wait counts as reached: `main`'s tip moves every few minutes while
   * the landing robot drains, and counting the tip's own age would keep it under the debounce forever, never starting the
   * first run. After a trigger the wait counts from `last.at`: `main` only moves forward, so a change committed after the
   * tested `sha` was committed after that trigger, and the trigger's own time is never later than the oldest untested
   * change's. `decide` reads no git history, so it cannot name that commit's time itself.
   */
  const waitReached = last === null || minutesSince({ from: last.at, now: input.now }) >= input.policy.maxWaitHours * 60
  if (unsettled && !waitReached)
    return {
      trigger: false,
      reason: `debounce: main's tip was committed ${minuteLabel(tipAge)} ago, so a burst of landings collapses into one run (a change waits at most ${input.policy.maxWaitHours} h)`,
    }
  const allowed = allowedRunsToday(input)
  if (input.runsToday >= allowed)
    return {
      trigger: false,
      reason: `budget: ${input.creditsLeft} credits left over ${dayLabel(input.daysLeftInPeriod)} day(s) at ${input.creditsPerRun} a run allows ${allowed} run(s) today, and ${input.runsToday} already started`,
    }
  const waitedOut = unsettled ? ` after the ${input.policy.maxWaitHours} h max wait (its tip is ${minuteLabel(tipAge)} old)` : ''
  const firstRun = last === null ? 'first run: no earlier trigger to wait out, so the max wait is reached; ' : ''
  return {
    trigger: true,
    reason: `${firstRun}main moved to ${short(input.mainSha)}${waitedOut}; ${allowed - input.runsToday} of today's ${allowed} run(s) left`,
  }
}

const dayOf = (now: Date) => now.toISOString().slice(0, 10)

/** The count rule 4 reads: a state file written on an earlier UTC day starts again at 0. */
export const runsTodayOf = (input: { readonly state: ThrottleState; readonly now: Date }) => (input.state.day === dayOf(input.now) ? input.state.runsToday : 0)

export const stateAfterTrigger = (input: { readonly state: ThrottleState; readonly now: Date; readonly mainSha: string }): ThrottleState => ({
  lastTriggered: { sha: input.mainSha, at: input.now.toISOString() },
  day: dayOf(input.now),
  runsToday: runsTodayOf(input) + 1,
})

/** The last trigger as a clock, or `null` when the file holds no usable one yet. */
export const lastTriggeredOf = (state: ThrottleState) => {
  if (state.lastTriggered === null) return null
  const at = new Date(Date.parse(state.lastTriggered.at))
  return Number.isNaN(at.getTime()) ? null : { sha: state.lastTriggered.sha, at }
}

export const daysLeftInPeriod = (now: Date) => Math.max((Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - now.getTime()) / 86_400_000, 1 / 24)

const InsightsRuns = Schema.Struct({ items: Schema.Array(Schema.Struct({ created_at: Schema.String })) })

/**
 * 8,342 credits divided by the pipelines the Insights API counts since 2026-11-29: the brief's average, and the API's
 * window is capped at 90 days, so the start date is named rather than taken from the default. An answer that names fewer
 * than two runs, or more than the whole plan per run, is not about the runs the 8,342 credits bought: no answer.
 */
export const creditsPerRunFrom = (input: { readonly runs: ReadonlyArray<{ readonly created_at: string }>; readonly since: Date }) => {
  const since = input.since.getTime()
  const counted = input.runs.filter(run => {
    const at = Date.parse(run.created_at)
    return Number.isFinite(at) && at >= since
  }).length
  if (counted < 2) return undefined
  const credits = Math.round(MEASURED_CREDITS / counted)
  if (credits < 1 || credits > 2_000) return undefined
  return credits
}

const averageCreditsPerRun = (input: { readonly token: string; readonly now: Date; readonly projectSlug: string }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const url = `${insightsUrl(input.projectSlug)}?start-date=${MEASURED_SINCE}&end-date=${input.now.toISOString()}&all-branches=true`
    const response = yield* client.execute(HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(input.token))).pipe(
      Effect.mapError(
        error =>
          new ThrottleFailed({
            message: `the CircleCI API could not be reached: ${error.message}`,
            hint: 'Check this machine can reach https://circleci.com, or pass --credits-per-run <n> to skip the Insights read, then run it again.',
          }),
      ),
    )
    if (response.status >= 400) {
      const body = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
      return yield* new ThrottleFailed(
        refusalOf({
          summary: `CircleCI could not report what a run costs on ${input.projectSlug}`,
          status: response.status,
          body,
          nextStep: 'Pass --credits-per-run <n> (Plan → Plan Usage prices one pipeline) to skip the Insights read, then run it again.',
        }),
      )
    }
    const runs = yield* HttpIncomingMessage.schemaBodyJson(InsightsRuns)(response).pipe(
      Effect.mapError(
        () =>
          new ThrottleFailed({
            message: `CircleCI's Insights API answered ${input.projectSlug} in a shape this tool cannot read`,
            hint: 'Pass --credits-per-run <n> to skip the Insights read, then run it again.',
          }),
      ),
    )
    return creditsPerRunFrom({ runs: runs.items, since: new Date(MEASURED_SINCE) })
  })

interface Options {
  repo: string
  stateFile: string
  minIntervalMinutes: number
  debounceMinutes: number
  maxWaitHours: number
  /** `null`: derive it from the insights API, falling back to `FALLBACK_CREDITS_PER_RUN`. */
  creditsPerRun: number | null
  creditsLeft: number
  projectSlug: string
  definitionId: string
}

type ParsedArgs = { readonly tag: 'options'; readonly options: Options } | { readonly tag: 'help' } | { readonly tag: 'problem'; readonly problem: string }

const policyOf = (options: Options): Policy => ({
  minIntervalMinutes: options.minIntervalMinutes,
  debounceMinutes: options.debounceMinutes,
  maxWaitHours: options.maxWaitHours,
})

export const parseArgs = (input: { readonly args: ReadonlyArray<string>; readonly repo: string; readonly stateFile: string }): ParsedArgs => {
  const options: Options = {
    repo: input.repo,
    stateFile: input.stateFile,
    minIntervalMinutes: MIN_INTERVAL_MINUTES,
    debounceMinutes: DEBOUNCE_MINUTES,
    maxWaitHours: MAX_WAIT_HOURS,
    creditsPerRun: null,
    creditsLeft: FREE_CREDITS_PER_MONTH,
    projectSlug: DEFAULT_PROJECT_SLUG,
    definitionId: DEFAULT_DEFINITION_ID,
  }
  let once = false
  for (let index = 0; index < input.args.length; index += 1) {
    const arg = input.args[index] ?? ''
    if (arg === '--help') return { tag: 'help' }
    if (arg === '--once') {
      once = true
      continue
    }
    if (
      arg !== '--repo' &&
      arg !== '--state' &&
      arg !== '--min-interval-minutes' &&
      arg !== '--debounce-minutes' &&
      arg !== '--max-wait-hours' &&
      arg !== '--credits-left' &&
      arg !== '--credits-per-run' &&
      arg !== '--project-slug' &&
      arg !== '--definition-id'
    )
      return { tag: 'problem', problem: `unknown argument '${arg}'` }
    const value = input.args[index + 1]
    if (value === undefined || value === '') return { tag: 'problem', problem: `${arg} needs a value (see --help)` }
    index += 1
    if (arg === '--repo') {
      options.repo = value
      continue
    }
    if (arg === '--state') {
      options.stateFile = value
      continue
    }
    if (arg === '--project-slug') {
      options.projectSlug = value
      continue
    }
    if (arg === '--definition-id') {
      options.definitionId = value
      continue
    }
    const number = Number(value)
    if (!Number.isFinite(number) || number < 0) return { tag: 'problem', problem: `${arg} takes a number of 0 or more, not '${value}'` }
    if (arg === '--min-interval-minutes') options.minIntervalMinutes = number
    if (arg === '--debounce-minutes') options.debounceMinutes = number
    if (arg === '--max-wait-hours') options.maxWaitHours = number
    if (arg === '--credits-left') options.creditsLeft = number
    if (arg === '--credits-per-run') options.creditsPerRun = number
  }
  if (!once) return { tag: 'problem', problem: 'nothing to do without --once (see --help)' }
  return { tag: 'options', options }
}

const git = (input: { readonly repo: string; readonly args: ReadonlyArray<string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('git', input.args, {
          cwd: input.repo,
          stdin: 'ignore',
          // The caller's environment is git's (PATH, credentials, identity), with the credential prompt disabled so an
          // hourly run fails with the next step instead of waiting on a password.
          extendEnv: true,
          env: { GIT_TERMINAL_PROMPT: '0' },
        }),
      )
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )
      if (Number(code) === 0) return stdout
      return yield* new ThrottleFailed({
        message: `git ${input.args.join(' ')} failed in ${input.repo}: ${stderr.trim() || `exit ${code}`}`,
        hint: 'Check that the checkout has an origin remote on astahmer/maocode and that its main is fetched (`git fetch origin main`), then run it again.',
      })
    }),
  )

const readMain = (input: { readonly repo: string }) =>
  Effect.gen(function* () {
    const line = (yield* git({ repo: input.repo, args: ['ls-remote', 'origin', 'refs/heads/main'] })).trim()
    const sha = /^([0-9a-f]{40})\t/u.exec(line)?.[1]
    if (sha === undefined)
      return yield* new ThrottleFailed({
        message: `${input.repo} has no origin/main: git ls-remote answered '${line}'`,
        hint: 'Check the remote (`git remote -v`) and that main exists on it, then run it again.',
      })
    const printed = (yield* git({ repo: input.repo, args: ['log', '-1', '--format=%cI', sha] })).trim()
    const committedAt = new Date(Date.parse(printed))
    if (Number.isNaN(committedAt.getTime()))
      return yield* new ThrottleFailed({
        message: `${input.repo} cannot say when ${short(sha)} was committed: git log answered '${printed}'`,
        hint: 'Fetch main into this checkout (`git fetch origin main`), then run it again.',
      })
    return { sha, committedAt }
  })

const readState = (input: { readonly file: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(input.file))) return emptyState
    const text = yield* fs.readFileString(input.file)
    return yield* Schema.decodeUnknownEffect(stateJson)(text).pipe(
      Effect.mapError(
        error =>
          new ThrottleFailed({
            message: `the state file ${input.file} is not what this tool writes: ${error.message}`,
            hint: `Delete ${input.file} to start the count again, then run it again.`,
          }),
      ),
    )
  })

const writeState = (input: { readonly file: string; readonly state: ThrottleState }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(input.file), { recursive: true })
    yield* fs.writeFileString(input.file, yield* Schema.encodeEffect(stateJson)(input.state))
  })

const PipelineStarted = Schema.Struct({ id: Schema.optional(Schema.String), number: Schema.optional(Schema.Number) })

/**
 * The recommended trigger for a GitHub App project: the definition names the config, `checkout` names the code (a
 * GitHub App project has no `gh/org/repo` slug, so its route is `/pipeline/run`, not `/pipeline`). Body shape from
 * https://circleci.com/docs/api/v2/index.html (Pipeline → "[Recommended] Trigger a new pipeline").
 */
export const pipelineRunRequest = (input: { readonly projectSlug: string; readonly definitionId: string; readonly branch: string }) => ({
  url: pipelineRunUrl(input.projectSlug),
  body: { definition_id: input.definitionId, config: { branch: input.branch }, checkout: { branch: input.branch } },
})

export const startPipeline = (input: { readonly token: string; readonly sha: string; readonly projectSlug: string; readonly definitionId: string }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const run = pipelineRunRequest({ ...input, branch: 'main' })
    const request = yield* HttpClientRequest.post(run.url).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bearerToken(input.token),
      HttpClientRequest.bodyJson(run.body),
      Effect.mapError(
        () =>
          new ThrottleFailed({
            message: `the pipeline trigger for main ${short(input.sha)} could not be encoded as JSON`,
            hint: 'Report this: the request builder in tooling/ci-circleci/throttle.ts sends a plain object, so an encoding failure is a bug in this tool.',
          }),
      ),
    )
    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        error =>
          new ThrottleFailed({
            message: `the CircleCI API could not be reached: ${error.message}`,
            hint: 'Check this machine can reach https://circleci.com, then run it again.',
          }),
      ),
    )
    if (response.status >= 400) {
      const body = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
      return yield* new ThrottleFailed(
        refusalOf({
          summary: `CircleCI refused to start a pipeline for main ${short(input.sha)}`,
          status: response.status,
          body,
          nextStep: `Check that CIRCLECI_TOKEN is a personal API token that can start a pipeline on ${input.projectSlug} (create one at https://app.circleci.com/settings/user/tokens), that the pipeline definition is still ${input.definitionId}, and pass --project-slug / --definition-id when either moved, then run it again.`,
        }),
      )
    }
    const started = yield* HttpIncomingMessage.schemaBodyJson(PipelineStarted)(response).pipe(
      Effect.mapError(
        () =>
          new ThrottleFailed({
            message: `CircleCI accepted a pipeline for main ${short(input.sha)} but answered no pipeline id`,
            hint: 'Read the pipeline on https://app.circleci.com/pipelines to confirm it started.',
          }),
      ),
    )
    return started.number === undefined ? (started.id ?? 'unnamed') : `#${started.number}`
  })

/** The one line CircleCI sends in a refusal body (`{"message": …}`), else the body itself: a refusal never renders empty. */
export const circleCiMessageOf = (body: string) => {
  const trimmed = body.trim()
  if (trimmed === '') return ''
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === 'object' && parsed !== null && 'message' in parsed && typeof parsed.message === 'string' && parsed.message.trim() !== '')
      return parsed.message.trim().slice(0, 300)
  } catch {
    // Not JSON: the body itself is the only message there is.
  }
  return trimmed.slice(0, 300)
}

/** A failed request as the CLI prints it: the HTTP status, CircleCI's own message, and the one next step. */
export const refusalOf = (input: { readonly summary: string; readonly status: number; readonly body: string; readonly nextStep: string }) => {
  const message = circleCiMessageOf(input.body)
  return { message: `${input.summary}: HTTP ${input.status}${message === '' ? '' : `, ${message}`}`, hint: input.nextStep }
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const path = yield* Path.Path
  const home = yield* Config.String('HOME').pipe(Config.withDefault('.'))
  const parsed = parseArgs({
    args,
    repo: path.resolve(import.meta.dirname, '../..'),
    stateFile: path.join(home, '.cache/maocode/ci-throttle.json'),
  })
  if (parsed.tag === 'help') return yield* Console.log(usage)
  if (parsed.tag === 'problem') return yield* new ThrottleFailed({ message: parsed.problem, hint: usage })
  const options = parsed.options
  const now = new Date()
  const main = yield* readMain({ repo: options.repo })
  const state = yield* readState({ file: options.stateFile })
  const token = yield* Config.String('CIRCLECI_TOKEN').pipe(Config.withDefault(''))
  const measured = options.creditsPerRun === null && token !== '' ? yield* averageCreditsPerRun({ token, now, projectSlug: options.projectSlug }) : undefined
  const decision = decide({
    now,
    mainSha: main.sha,
    mainCommittedAt: main.committedAt,
    lastTriggered: lastTriggeredOf(state),
    creditsLeft: options.creditsLeft,
    daysLeftInPeriod: daysLeftInPeriod(now),
    creditsPerRun: options.creditsPerRun ?? measured ?? FALLBACK_CREDITS_PER_RUN,
    runsToday: runsTodayOf({ state, now }),
    policy: policyOf(options),
  })
  if (!decision.trigger) return yield* Console.log(`no run: ${decision.reason}`)
  if (token === '') {
    yield* Console.log(`would run: ${decision.reason}`)
    return yield* Console.log(
      'no pipeline started: CIRCLECI_TOKEN is unset. next: create a personal API token at https://app.circleci.com/settings/user/tokens, then export CIRCLECI_TOKEN=<token> (or store it with `mao secrets set CIRCLECI_TOKEN`) for the hourly run.',
    )
  }
  const started = yield* startPipeline({ token, sha: main.sha, projectSlug: options.projectSlug, definitionId: options.definitionId })
  yield* writeState({ file: options.stateFile, state: stateAfterTrigger({ state, now, mainSha: main.sha }) })
  yield* Console.log(`started pipeline ${started} for main ${short(main.sha)}: ${decision.reason}`)
})

/**
 * A defect as the CLI prints it: `disableErrorReporting` keeps a typed refusal to one clean message, and would leave a
 * defect silent, which is how a failed trigger once exited 1 with nothing to read.
 */
export const defectFailure = (defect: Error | string) =>
  new ThrottleFailed({
    message: `this tool hit an unexpected error: ${typeof defect === 'string' ? defect : defect.message}`,
    hint: 'Run it again, and if the same line comes back, report it: an unexpected error in this tool is a bug.',
  })

if (import.meta.main)
  NodeRuntime.runMain(
    program.pipe(
      Effect.catchDefect(defect => Effect.fail(defectFailure(defect instanceof Error || typeof defect === 'string' ? defect : String(defect)))),
      Effect.tapError(error => Console.error(`${error.message}\n${error.hint}`)),
      Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    ),
    { disableErrorReporting: true },
  )
