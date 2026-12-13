/* oxlint-disable antislop/no-export-bag -- one throttle seam: the pure policy, the state helpers and the flag parser are what the CLI and the test share, and folding them into a class would hide that decide() reads no environment. */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Effect, FileSystem, Layer, Option, Path, Schema, Stdio, Stream, type PlatformError } from 'effect'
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
 *    `creditsLeft` is `planCredits` less what the billing period has already spent, summed from the `credits_used` of
 *    every workflow run since the period start (Insights has no month-to-date balance, only runs). A reading the API
 *    refuses or does not answer in time falls back to the whole plan and says so, so a decision always prints both
 *    numbers: `credits: <used> used, <left> left this period`.
 *
 * Every number below carries its reason, and every one is overridable by a flag. `--once` reads `main` from
 * `git ls-remote origin refs/heads/main`, keeps `~/.cache/notrecode/ci-throttle.json` (the last trigger and today's count)
 * and starts the project's pipeline definition with `POST /api/v2/project/<slug>/pipeline/run` and `CIRCLECI_TOKEN`, which
 * is never printed.
 *
 * One decision is one critical section: the state read, the decision and the POST run while the kernel lock on
 * `<state>.lock` is held (`flock(1)` on the Linux lane, `lockf(1)` on the owner's macOS host), so two processes cannot
 * both read "no earlier trigger" and both spend. The spend is recorded before it happens: an `inFlight` marker is written
 * atomically before the POST, replaced by the normal receipt once CircleCI answers, and kept when the reply never
 * arrived — a second run then refuses to spend on the same SHA. An unread budget skips too: a write needs a read spend.
 * Only evidence clears a marker (a conclusive refusal, or `--reconcile-pipeline <id>` reading the authenticated pipeline
 * and its reported revision).
 */

/** A run at most once an hour: the Free plan is 30,000 credits a month, so a busy day cannot spend the month in a burst. */
const MIN_INTERVAL_MINUTES = 60

/** `main`'s tip younger than this usually grew another landing before a run would start; waiting merges the burst. */
const DEBOUNCE_MINUTES = 15

/** A change waits at most this long for the next run, so a red `main` is never left untested for a whole day. */
const MAX_WAIT_HOURS = 3

/** The Free plan's monthly allowance, less what the period spent: `--plan-credits` names a bigger plan. */
const FREE_CREDITS_PER_MONTH = 30_000

/**
 * What one triggered run costs, from CircleCI's Insights API (`GET /insights/<slug>/workflows/ci`, `credits_used`).
 * #558 (32) and #565 (137) priced no real run: every job there died in its setup steps. Once the jobs ran their suites
 * the same workflow cost 544 (#626), 578 (#636) and 647 (#645, 2026-12-02, every job past install, the shards still
 * stopping at their first red file), so the default is the highest of those. At 137 the budget allowed about seven runs
 * a day, about 4,500 credits, which spends the Free plan's 30,000 in a week. Re-measure from the first green run.
 */
const CREDITS_PER_FULL_RUN = 647

/**
 * This repository is a CircleCI GitHub App project, so its API slug is `circleci/<org id>/<project id>`, never
 * `gh/astahmer/notrecode`: `GET /api/v2/project/gh/astahmer/notrecode` answers 404, so the old `gh/org/repo` slug could not
 * reach a pipeline at all. A GitHub App project also triggers through `POST /pipeline/run` with a pipeline definition.
 */
export const DEFAULT_PROJECT_SLUG = 'circleci/Krc1vA6PXLHrCA4m8Gui4v/UG7LvPHxkjD6dcyupVMv41'

/** The project's one pipeline definition (`build-and-test`, reading `.circleci/github-actions-ci.yml`), as CircleCI names it. */
export const DEFAULT_DEFINITION_ID = '0649b3cb-be6b-47a4-bbe3-316e9deb091c'

/**
 * The workflow whose runs the plan is charged for: `.circleci/github-actions-ci.yml` names it `ci`, and Insights groups
 * runs by workflow name, so renaming the workflow must rename this too or the credits reading drops to 0.
 */
export const DEFAULT_WORKFLOW_NAME = 'ci'

/**
 * Insights lists recent workflow runs (100 a page, at most 90 days back) and takes no date filter, so the reader pages
 * until a page holds no run of this period. A period with more pages than this is not read rather than half read: a
 * partial sum overstates what is left, which is the bug this reading exists to fix.
 */
const MAX_INSIGHTS_PAGES = 20

/** Reading a page takes a second; a period read that takes longer is worth less than the decision it holds up. */
const INSIGHTS_TIMEOUT = '20 seconds'

/**
 * The CircleCI API base. `CIRCLECI_API_BASE` names it so a proof can point this tool at a loopback server: the token goes
 * there, so the owner keeps the default and only a rehearsal sets it.
 */
const DEFAULT_API_BASE = 'https://circleci.com'

/**
 * How long the state lock waits for the process that holds it. One decision runs a 20 s Insights read, so the wait is
 * longer than the read: the waiter then sees the receipt the holder wrote instead of racing past it.
 */
const LOCK_WAIT_SECONDS = 30

const pipelineRunUrl = (input: { readonly apiBase: string; readonly projectSlug: string }) =>
  `${input.apiBase}/api/v2/project/${input.projectSlug}/pipeline/run`

/**
 * The credits reading: `GET /api/v2/insights/<slug>/workflows/<workflow>?all-branches=true` — the same Insights endpoint
 * that priced pipeline #645, documented as "Get recent runs of a workflow" on
 * https://circleci.com/docs/api/v2/index.html (Insights). Credits are the account's, not the branch's, so a
 * pull-request run that spends them counts against the month too.
 */
export const insightsRunsRequest = (input: {
  readonly projectSlug: string
  readonly workflowName: string
  readonly pageToken?: string | null
  readonly apiBase?: string
}) => ({
  url:
    `${input.apiBase ?? DEFAULT_API_BASE}/api/v2/insights/${input.projectSlug}/workflows/${input.workflowName}?all-branches=true` +
    (input.pageToken === undefined || input.pageToken === null || input.pageToken === '' ? '' : `&page-token=${encodeURIComponent(input.pageToken)}`),
})

const usage = `usage: node tooling/ci-circleci/throttle.ts --once [flags]
       node tooling/ci-circleci/throttle.ts --reconcile-pipeline <id> [flags]

Starts at most one CircleCI pipeline for main, at most once an hour, after a burst settles, inside the free credits.
The state file is read, decided on and posted while flock(1)/lockf(1) holds <state>.lock, and a trigger whose reply never
arrived stays pending until --reconcile-pipeline names the pipeline it created.

  --once                        decide, and start the pipeline when the rules say yes
  --reconcile-pipeline <id>     record pipeline <id> as the run a pending trigger actually started (needs CIRCLECI_TOKEN)
  --plan-credits <n>            credits the plan allows a month, less what this period spent (default ${FREE_CREDITS_PER_MONTH}, the Free plan)
  --period-start <date>         the day this billing period started (default the first day of this UTC month)
  --credits-per-run <n>         credits one pipeline costs (default ${CREDITS_PER_FULL_RUN}, what CircleCI's Insights API measured for pipeline #645)
  --min-interval-minutes <n>    the shortest gap between two runs (default ${MIN_INTERVAL_MINUTES})
  --debounce-minutes <n>        a tip younger than this waits for the landings after it (default ${DEBOUNCE_MINUTES})
  --max-wait-hours <n>          the longest a change waits for the next run (default ${MAX_WAIT_HOURS})
  --repo <path>                 the checkout whose origin/main is read (default this repository)
  --state <path>                last trigger and today's count (default ~/.cache/notrecode/ci-throttle.json)
  --project-slug <slug>         the CircleCI project to trigger (default ${DEFAULT_PROJECT_SLUG})
  --definition-id <id>          the pipeline definition to run (default ${DEFAULT_DEFINITION_ID})
  --help                        this text

Environment: CIRCLECI_TOKEN (a personal API token from https://app.circleci.com/settings/user/tokens), CIRCLECI_API_BASE
(the API base, default ${DEFAULT_API_BASE}; a rehearsal points it at a loopback server, never the owner) and HOME.`

class ThrottleFailed extends Schema.TaggedError<ThrottleFailed>()('ThrottleFailed', {
  message: Schema.String,
  hint: Schema.String,
  /**
   * Whether the POST this failure came from may have started a pipeline: `not-accepted` means nothing was sent or CircleCI
   * refused outright, so the in-flight marker can go; `ambiguous` means the trigger may have been accepted, so it stays.
   */
  outcome: Schema.optional(Schema.Literals(['not-accepted', 'ambiguous'])),
}) {}

const TriggeredRun = Schema.Struct({ sha: Schema.String, at: Schema.String })

/**
 * A trigger whose POST was sent and whose acceptance is unknown: a connection that dropped, a reply this tool could not
 * read, or a process that died between the POST and its receipt. Written before the POST and cleared only by evidence.
 */
const InFlightTrigger = Schema.Struct({
  sha: Schema.String,
  at: Schema.String,
  state: Schema.Literal('in-flight'),
})

/** What a reconcile recorded: the pipeline a person named, and the revision CircleCI reports it checked out. */
const Reconciled = Schema.Struct({ pipelineId: Schema.String, revision: Schema.String, at: Schema.String })

/** What the state file holds: the last pipeline this tool started, and how many it started on `day` (UTC). */
export const ThrottleState = Schema.Struct({
  lastTriggered: Schema.NullOr(TriggeredRun),
  day: Schema.String,
  runsToday: Schema.Int,
  /** A file written before the fence holds none: the marker is optional so the old receipt still reads. */
  inFlight: Schema.optional(Schema.NullOr(InFlightTrigger)),
  lastReconciled: Schema.optional(Schema.NullOr(Reconciled)),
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
  /** What the billing period spent, read from Insights or `unread` with the reason: every decision line prints it. */
  readonly credits: CreditsReading
  /** `planCredits` less `credits.used`: the number rule 4 divides. The whole plan when the reading is `unread`. */
  readonly creditsLeft: number
  /** Fractional days until the plan's next monthly reset. */
  readonly daysLeftInPeriod: number
  readonly creditsPerRun: number
  /** Triggers already started today, from the state file: rule 4 spends the day's allowance, not only the hour's. */
  readonly runsToday: number
  /**
   * A trigger whose acceptance nobody confirmed yet: starting another would spend twice on one SHA and hide the first
   * spend, so it holds every write until a person reconciles it. Absent in a state written before the fence.
   */
  readonly inFlight?: { readonly sha: string; readonly at: string } | null
  /**
   * Whether this answer may start a pipeline. A preview with no token cannot spend, so an unread budget holds a write and
   * still prints what it would have done; it defaults to `true` because every other caller decides a real run.
   */
  readonly write?: boolean
  readonly policy: Policy
}

/**
 * What the plan has spent this billing period, as CircleCI's Insights API reports it. `unread` carries the reason the
 * page could not be read, so the decision prints why it fell back to the whole plan instead of pretending it knows.
 */
export type CreditsReading = { readonly tag: 'read'; readonly used: number } | { readonly tag: 'unread'; readonly why: string }

const readingOf = (used: number): CreditsReading => ({ tag: 'read', used })

/** A reading the API would not give: the reason is the whole point, since the fallback is the bug's old assumption. */
const unreadReading = (why: string): CreditsReading => ({ tag: 'unread', why })

const short = (sha: string) => sha.slice(0, 12)

const minutesSince = (input: { readonly from: Date; readonly now: Date }) => Math.max(0, (input.now.getTime() - input.from.getTime()) / 60_000)

const minuteLabel = (minutes: number) => {
  const whole = Math.round(minutes)
  return whole < 1 ? 'under a minute' : `${whole} min`
}

const dayLabel = (days: number) => (Math.round(days * 10) / 10).toString()

/**
 * How many runs today the remaining credits can pay for: the budget rule's whole number, but never zero while one run is
 * still affordable. The owner's rule (2026-12-02): one checked main a day beats none; a floor of 0 stopped CircleCI for
 * good once the daily share fell under one run's cost.
 */
export const allowedRunsToday = (input: { readonly creditsLeft: number; readonly daysLeftInPeriod: number; readonly creditsPerRun: number }) => {
  const perRun = Math.max(input.creditsPerRun, 1)
  const share = Math.floor(input.creditsLeft / Math.max(input.daysLeftInPeriod, 1) / perRun)
  return input.creditsLeft >= perRun ? Math.max(share, 1) : 0
}

/** The first day of `now`'s UTC month: the Free plan's credits reset there, so this is the month's billing period start. */
export const periodStartOf = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))

/** What the period has left: the plan less what it spent, never below zero (an over-spent period buys no run). */
export const creditsLeftOf = (input: { readonly planCredits: number; readonly used: number }) => Math.max(input.planCredits - input.used, 0)

/** The two keys of a run this tool reads; Insights sends many more and this tool needs no others. */
const InsightsRun = Schema.Struct({ created_at: Schema.String, credits_used: Schema.Number })
const InsightsPage = Schema.Struct({
  items: Schema.Array(InsightsRun),
  next_page_token: Schema.optional(Schema.NullOr(Schema.String)),
})
const insightsPageJson = Schema.fromJsonString(InsightsPage)

/** The page's token when Insights has another page after it, else `null`: the reader's whole loop condition. */
export const nextPageTokenOf = (page: string): string | null => {
  const decoded = Schema.decodeUnknownOption(insightsPageJson)(page)
  if (Option.isNone(decoded)) return null
  const token = decoded.value.next_page_token
  return token === undefined || token === null || token === '' ? null : token
}

/**
 * The period's spend: `credits_used` summed over every run created at or after `periodStart`, across as many pages as
 * the reader fetched. `null` when a page is not what Insights sends, because a sum over the pages that did parse
 * understates the spend and overstates what is left: half a reading is no reading.
 */
export const creditsUsedSince = (input: { readonly pages: ReadonlyArray<string>; readonly periodStart: Date }): number | null => {
  let used = 0
  for (const page of input.pages) {
    const decoded = Schema.decodeUnknownOption(insightsPageJson)(page)
    if (Option.isNone(decoded)) return null
    for (const run of decoded.value.items) {
      const createdAt = Date.parse(run.created_at)
      if (Number.isNaN(createdAt)) return null
      if (createdAt >= input.periodStart.getTime()) used += run.credits_used
    }
  }
  return used
}

/**
 * What the plan spent this billing period, from Insights. Amounts are summed rather than read from a balance because
 * CircleCI has none to read: the period's runs are the only evidence. A refusal, a timeout, an unreadable page or a
 * period longer than `MAX_INSIGHTS_PAGES` pages is `unread` with its reason, never a silent 0: assuming the whole plan is
 * what let the throttle print `30000 credits left` over a month that had already spent 8,342.
 */
export const creditsThisPeriod = (input: {
  readonly token: string
  readonly projectSlug: string
  readonly workflowName: string
  readonly periodStart: Date
  readonly apiBase?: string
}): Effect.Effect<CreditsReading, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const pages: string[] = []
    let pageToken: string | null = null
    let complete = false
    for (let page = 0; page < MAX_INSIGHTS_PAGES; page += 1) {
      const request = HttpClientRequest.get(insightsRunsRequest({ ...input, pageToken }).url).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeader('circle-token', input.token),
      )
      const response = yield* client.execute(request).pipe(Effect.option)
      if (Option.isNone(response)) return unreadReading('the Insights API could not be reached')
      if (response.value.status >= 400) {
        const refused = yield* response.value.text.pipe(Effect.orElseSucceed(() => ''))
        const message = circleCiMessageOf(refused)
        return unreadReading(`the Insights API answered HTTP ${response.value.status}${message === '' ? '' : `, ${message}`}`)
      }
      const body = yield* response.value.text.pipe(Effect.orElseSucceed(() => ''))
      pages.push(body)
      const next = nextPageTokenOf(body)
      if (next === null) {
        complete = true
        break
      }
      pageToken = next
    }

    if (!complete) return unreadReading(`the period has more runs than ${MAX_INSIGHTS_PAGES} pages of Insights`)
    const used = creditsUsedSince({ pages, periodStart: input.periodStart })
    return used === null ? unreadReading('the Insights API answered a page this tool cannot read') : readingOf(used)
  }).pipe(
    Effect.timeoutOption(INSIGHTS_TIMEOUT),
    Effect.map(Option.getOrElse((): CreditsReading => unreadReading(`the Insights API did not answer within ${INSIGHTS_TIMEOUT}`))),
  )

/**
 * What the period spent and what it left, on every decision line so a budget refusal is never a mystery: the number the
 * rules divided is printed next to the reason, and an assumed plan says it is assumed.
 */
const creditsLabel = (input: DecideInput) =>
  input.credits.tag === 'read'
    ? `credits: ${input.credits.used} used, ${input.creditsLeft} left this period`
    : `credits: unread (${input.credits.why}), so ${input.creditsLeft} left assumes the whole plan`

export const decide = (input: DecideInput): Decision => {
  const decision = inFlightHold(input) ?? unreadBudgetHold(input) ?? policyDecision(input)
  return { trigger: decision.trigger, reason: `${decision.reason}; ${creditsLabel(input)}` }
}

/**
 * A POST already went out for an earlier attempt and nobody has confirmed whether CircleCI accepted it. Starting another
 * would spend twice on one SHA and leave the first spend unaccounted, so the marker holds every write until a person
 * brings evidence: `--reconcile-pipeline <id>`. A guessed retry delay is exactly the double spend this refuses.
 */
const inFlightHold = (input: DecideInput): Decision | null => {
  const pending = input.inFlight
  if (pending === undefined || pending === null) return null
  return {
    trigger: false,
    reason: `pending: a pipeline start for main ${short(pending.sha)} at ${pending.at} is unconfirmed, and a second trigger would spend twice on one SHA; next: read https://app.circleci.com/pipelines for the pipeline that attempt created, then run --reconcile-pipeline <id> (no run starts until then)`,
  }
}

/**
 * Insights is the only reading of this period's spend, so a write waits for it: the old fallback assumed the whole plan
 * and could start a run on a month that had already spent it. The read is retryable — the next tick asks again — and a
 * preview with no token cannot spend, so it still prints.
 */
const unreadBudgetHold = (input: DecideInput): Decision | null => {
  if (input.credits.tag === 'read' || input.write === false) return null
  return {
    trigger: false,
    reason: `unread budget: ${input.credits.why}, so no pipeline starts on an assumed plan; the read is retryable, and the next tick decides again once Insights answers`,
  }
}

const policyDecision = (input: DecideInput): Decision => {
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

/** The marker as written, or `null` when nothing is pending: a state file from before the fence holds none. */
const inFlightOf = (state: ThrottleState): { readonly sha: string; readonly at: string } | null => {
  const pending = state.inFlight
  return pending === undefined || pending === null ? null : { sha: pending.sha, at: pending.at }
}

/**
 * The receipt written before the POST: the attempt's SHA and instant, tagged in-flight. It is the only record that a
 * trigger may already have spent, so it is on disk before the request leaves.
 */
const stateWithInFlight = (input: { readonly state: ThrottleState; readonly marker: { readonly sha: string; readonly at: string } }): ThrottleState => ({
  lastTriggered: input.state.lastTriggered,
  day: input.state.day,
  runsToday: input.state.runsToday,
  inFlight: { sha: input.marker.sha, at: input.marker.at, state: 'in-flight' },
})

/** The state before an attempt, with its marker gone: what a conclusive refusal or a successful reconcile leaves. */
const stateWithoutInFlight = (state: ThrottleState): ThrottleState => {
  const kept: ThrottleState = { lastTriggered: state.lastTriggered, day: state.day, runsToday: state.runsToday }
  const reconciled = state.lastReconciled
  return reconciled === undefined || reconciled === null ? kept : { ...kept, lastReconciled: reconciled }
}

/**
 * The normal receipt after CircleCI accepted the POST: the attempt counted on the day it started, timed at the attempt,
 * and no marker. The SHA is the one observed when the attempt began, because the reply names no revision.
 */
const stateAfterAccepted = (input: { readonly state: ThrottleState; readonly marker: { readonly sha: string; readonly at: string } }): ThrottleState =>
  stateAfterTrigger({ state: stateWithoutInFlight(input.state), now: new Date(input.marker.at), mainSha: input.marker.sha })

/**
 * The receipt a reconcile writes: the revision CircleCI reports — never the SHA observed before the POST, since the
 * branch may have moved — counted on the day the unconfirmed attempt was made, plus the pipeline id as its evidence.
 */
const stateAfterReconcile = (input: {
  readonly state: ThrottleState
  readonly triggeredAt: Date
  readonly pipelineId: string
  readonly revision: string
  readonly createdAt: Date
  readonly learnedAt: Date
}): ThrottleState => ({
  lastTriggered: { sha: input.revision, at: input.createdAt.toISOString() },
  day: dayOf(input.triggeredAt),
  runsToday: (input.state.day === dayOf(input.triggeredAt) ? input.state.runsToday : 0) + 1,
  lastReconciled: { pipelineId: input.pipelineId, revision: input.revision, at: input.learnedAt.toISOString() },
})

/** The last trigger as a clock, or `null` when the file holds no usable one yet. */
export const lastTriggeredOf = (state: ThrottleState) => {
  if (state.lastTriggered === null) return null
  const at = new Date(Date.parse(state.lastTriggered.at))
  return Number.isNaN(at.getTime()) ? null : { sha: state.lastTriggered.sha, at }
}

export const daysLeftInPeriod = (now: Date) => Math.max((Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - now.getTime()) / 86_400_000, 1 / 24)

interface Options {
  repo: string
  stateFile: string
  minIntervalMinutes: number
  debounceMinutes: number
  maxWaitHours: number
  creditsPerRun: number
  planCredits: number
  /** `null` means this UTC month: only the clock can name it, so `parseArgs` stays a pure function of its arguments. */
  periodStart: Date | null
  projectSlug: string
  definitionId: string
}

type ParsedArgs =
  | { readonly tag: 'options'; readonly options: Options }
  | { readonly tag: 'reconcile'; readonly id: string; readonly options: Options }
  | { readonly tag: 'help' }
  | { readonly tag: 'problem'; readonly problem: string }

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
    creditsPerRun: CREDITS_PER_FULL_RUN,
    planCredits: FREE_CREDITS_PER_MONTH,
    periodStart: null,
    projectSlug: DEFAULT_PROJECT_SLUG,
    definitionId: DEFAULT_DEFINITION_ID,
  }
  let once = false
  let reconcile: string | null = null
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
      arg !== '--plan-credits' &&
      arg !== '--period-start' &&
      arg !== '--credits-per-run' &&
      arg !== '--project-slug' &&
      arg !== '--definition-id' &&
      arg !== '--reconcile-pipeline'
    )
      return { tag: 'problem', problem: `unknown argument '${arg}'` }
    const value = input.args[index + 1]
    if (value === undefined || value === '') return { tag: 'problem', problem: `${arg} needs a value (see --help)` }
    index += 1
    if (arg === '--reconcile-pipeline') {
      reconcile = value
      continue
    }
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
    if (arg === '--period-start') {
      const start = new Date(Date.parse(value))
      if (Number.isNaN(start.getTime())) return { tag: 'problem', problem: `--period-start takes a date such as 2026-12-01, not '${value}'` }
      options.periodStart = start
      continue
    }
    const number = Number(value)
    if (!Number.isFinite(number) || number < 0) return { tag: 'problem', problem: `${arg} takes a number of 0 or more, not '${value}'` }
    if (arg === '--min-interval-minutes') options.minIntervalMinutes = number
    if (arg === '--debounce-minutes') options.debounceMinutes = number
    if (arg === '--max-wait-hours') options.maxWaitHours = number
    if (arg === '--plan-credits') options.planCredits = number
    if (arg === '--credits-per-run') options.creditsPerRun = number
  }
  if (reconcile !== null && once) return { tag: 'problem', problem: 'use --once or --reconcile-pipeline <id>, not both (see --help)' }
  if (reconcile !== null) return { tag: 'reconcile', id: reconcile, options }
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
        hint: 'Check that the checkout has an origin remote on astahmer/notrecode and that its main is fetched (`git fetch origin main`), then run it again.',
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
    const next = `${input.file}.tmp`
    yield* fs.writeFileString(next, yield* Schema.encodeEffect(stateJson)(input.state))
    // One rename on one filesystem: a concurrent reader sees the old receipt or the new one, never half a JSON document.
    yield* fs.rename(next, input.file)
  })

/** The first non-empty line of what a child said: enough for a message, never a whole log. */
const firstLine = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .find(line => line.length > 0) ?? ''

/** The path two throttle processes on one host contend on: one lock per state file, beside it. */
const lockPathOf = (stateFile: string) => `${stateFile}.lock`

/** The line the holder prints once its kernel lock is held: the only evidence the path is ours. */
const lockReadyLine = 'held'

/** What `flock`/`lockf` runs: print the ready line, then block on stdin until the caller's scope closes. */
const lockHolderScript = `printf "%s\\n" ${lockReadyLine}; IFS= read -r _`

/**
 * The two tools that take a kernel advisory lock on one path and drop it when the holder dies: util-linux `flock(1)` on
 * the Linux lane, `lockf(1)` on the owner's macOS host. Each host uses the one it has, and this tool fails closed on a
 * host with neither rather than deciding without the lock.
 */
const lockCommand = (input: { readonly tool: 'flock' | 'lockf'; readonly path: string }) =>
  input.tool === 'flock'
    ? ChildProcess.make('flock', ['-x', '-w', String(LOCK_WAIT_SECONDS), input.path, '/bin/sh', '-c', lockHolderScript])
    : ChildProcess.make('lockf', ['-k', '-t', String(LOCK_WAIT_SECONDS), input.path, '/bin/sh', '-c', lockHolderScript])

const lockFailure = (input: { readonly path: string; readonly message: string; readonly detail: string }) =>
  new ThrottleFailed({
    message: input.message,
    hint: `${input.detail === '' ? '' : `${input.detail} `}One throttle process per state path runs at a time, and this one could not hold ${input.path}. Wait for the process that holds it, or check that flock(1) (util-linux) or lockf(1) is installed, then run it again.`,
  })

const spawnLockHolder = Effect.fn('ci throttle lock')(function* (path: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  for (const tool of ['flock', 'lockf'] as const) {
    const spawned = yield* Effect.option(spawner.spawn(lockCommand({ tool, path })))
    if (Option.isSome(spawned)) return { handle: spawned.value, tool }
  }
  return yield* new ThrottleFailed(lockFailure({ path, message: `neither flock(1) nor lockf(1) could be started to lock ${path}`, detail: '' }))
})

/**
 * Runs `body` while this host's lock for `path` is held: the state read, the decision and the POST are one critical
 * section, so two processes cannot both read "no earlier trigger" and both spend. The lock is taken before the state is
 * read and released when the body ends; a process that dies mid-body releases it too, because its descriptor closes.
 */
const withStateLock = <A, E, R>(input: {
  readonly path: string
  readonly body: Effect.Effect<A, E, R>
}): Effect.Effect<A, E | ThrottleFailed | PlatformError.PlatformError, R | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* fs.makeDirectory(path.dirname(input.path), { recursive: true })
      const holder = yield* spawnLockHolder(input.path)
      const ready = yield* Stream.runHead(Stream.splitLines(Stream.decodeText(holder.handle.stdout))).pipe(Effect.orElseSucceed(() => Option.none<string>()))
      if (Option.isNone(ready) || ready.value.trim() !== lockReadyLine) {
        const said = yield* Stream.runFold(
          Stream.decodeText(holder.handle.stderr),
          () => '',
          (all, text) => `${all}${text}`,
        ).pipe(Effect.orElseSucceed(() => ''))
        const code = yield* holder.handle.exitCode.pipe(Effect.orElseSucceed(() => 1))
        return yield* Effect.fail(
          lockFailure({
            path: input.path,
            message: `the lock on ${input.path} was not free within ${LOCK_WAIT_SECONDS}s`,
            detail: `${firstLine(said) === '' ? `${holder.tool} exited ${Number(code)}.` : `${firstLine(said)}.`}`,
          }),
        )
      }
      // The lock is held. Keep stdin open: the holder's `read` ends when it closes, which releases the lock.
      yield* Effect.forkChild(Stream.run(Stream.never, holder.handle.stdin).pipe(Effect.catchCause(() => Effect.void)))
      // The body and the holder's exit race: a holder that goes away mid-decision is a lock nobody holds.
      const lost = holder.handle.exitCode.pipe(
        Effect.catchCause(() => Effect.succeed(1)),
        Effect.flatMap(code =>
          Effect.fail(
            lockFailure({
              path: input.path,
              message: `the lock on ${input.path} was released while this process worked (the holder exited ${Number(code)})`,
              detail: '',
            }),
          ),
        ),
      )
      return yield* Effect.raceFirst(input.body, lost)
    }),
  )

const PipelineStarted = Schema.Struct({ id: Schema.optional(Schema.String), number: Schema.optional(Schema.Number) })

/**
 * The recommended trigger for a GitHub App project: the definition names the config, `checkout` names the code (a
 * GitHub App project has no `gh/org/repo` slug, so its route is `/pipeline/run`, not `/pipeline`). Body shape from
 * https://circleci.com/docs/api/v2/index.html (Pipeline → "[Recommended] Trigger a new pipeline").
 */
export const pipelineRunRequest = (input: {
  readonly projectSlug: string
  readonly definitionId: string
  readonly branch: string
  readonly apiBase?: string
}) => ({
  url: pipelineRunUrl({ apiBase: input.apiBase ?? DEFAULT_API_BASE, projectSlug: input.projectSlug }),
  body: { definition_id: input.definitionId, config: { branch: input.branch }, checkout: { branch: input.branch } },
})

export const startPipeline = (input: {
  readonly token: string
  readonly sha: string
  readonly projectSlug: string
  readonly definitionId: string
  readonly apiBase?: string
}) =>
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
            outcome: 'not-accepted',
          }),
      ),
    )
    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        error =>
          new ThrottleFailed({
            message: `the CircleCI API could not be reached: ${error.message}`,
            hint: `A POST that never got an answer may still have started a pipeline, so this trigger stays pending: read https://app.circleci.com/pipelines for a pipeline created after this attempt, then run --reconcile-pipeline <id>.`,
            outcome: 'ambiguous',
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
            hint: 'The trigger was accepted, so it may be spending: read the pipeline on https://app.circleci.com/pipelines and run --reconcile-pipeline <id> with it; no run starts until then.',
            outcome: 'ambiguous',
          }),
      ),
    )

    return started.number === undefined ? (started.id ?? 'unnamed') : `#${started.number}`
  })

/** The one key a CircleCI refusal body carries the message under; anything else in the body is none of the page's business. */
const refusalBody = Schema.Struct({ message: Schema.String })

/** The one line CircleCI sends in a refusal body (`{"message": …}`), else the body itself: a refusal never renders empty. */
export const circleCiMessageOf = (body: string) => {
  const trimmed = body.trim()
  if (trimmed === '') return ''
  // Not JSON, or JSON without a `message` string: the body itself is the only message there is.
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(refusalBody))(trimmed)
  if (Option.isSome(decoded) && decoded.value.message.trim() !== '') return decoded.value.message.trim().slice(0, 300)
  return trimmed.slice(0, 300)
}

/** A failed request as the CLI prints it: the HTTP status, CircleCI's own message, and the one next step. */
export const refusalOf = (input: { readonly summary: string; readonly status: number; readonly body: string; readonly nextStep: string }) => {
  const message = circleCiMessageOf(input.body)
  return { message: `${input.summary}: HTTP ${input.status}${message === '' ? '' : `, ${message}`}`, hint: input.nextStep }
}

/**
 * The evidence one pipeline answers, cut from CircleCI's v2 "Get a pipeline" shape (openapi.yml) to what a reconcile
 * checks: its project, its branch, when it was created and the revision it checked out.
 */
const PipelineEvidenceBody = Schema.Struct({
  id: Schema.optional(Schema.String),
  project_slug: Schema.optional(Schema.String),
  created_at: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  vcs: Schema.optional(
    Schema.Struct({
      branch: Schema.optional(Schema.String),
      revision: Schema.optional(Schema.String),
    }),
  ),
})

/** What CircleCI says about one pipeline, as a reconcile reads it: absent fields stay `null`, never guessed. */
const pipelineEvidenceOf = (input: { readonly fallbackId: string; readonly body: typeof PipelineEvidenceBody.Type }) => {
  const createdAt = input.body.created_at === undefined ? null : new Date(Date.parse(input.body.created_at))
  return {
    id: input.body.id ?? input.fallbackId,
    projectSlug: input.body.project_slug ?? null,
    branch: input.body.vcs?.branch ?? null,
    revision: input.body.vcs?.revision ?? null,
    state: input.body.state ?? null,
    createdAt: createdAt === null || Number.isNaN(createdAt.getTime()) ? null : createdAt,
  }
}

const pipelineByIdRequest = (input: { readonly apiBase: string; readonly pipelineId: string }) => ({
  url: `${input.apiBase}/api/v2/pipeline/${encodeURIComponent(input.pipelineId)}`,
})

/**
 * What CircleCI says about one pipeline, read with the same token that sent the trigger: a reconcile's only source of
 * truth. A refusal or an unreadable body fails instead of guessing, and the caller keeps the in-flight marker.
 */
const readPipeline = Effect.fn('ci throttle read pipeline')(function* (input: {
  readonly token: string
  readonly apiBase: string
  readonly pipelineId: string
}) {
  const client = yield* HttpClient.HttpClient
  const request = HttpClientRequest.get(pipelineByIdRequest(input).url).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader('circle-token', input.token),
  )
  const response = yield* client.execute(request).pipe(
    Effect.mapError(
      error =>
        new ThrottleFailed({
          message: `CircleCI could not be reached to describe pipeline ${input.pipelineId}: ${error.message}`,
          hint: 'Check this machine can reach https://circleci.com, then run --reconcile-pipeline again; the pending trigger stays held until its evidence is read.',
          outcome: 'ambiguous',
        }),
    ),
  )
  if (response.status >= 400) {
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
    return yield* new ThrottleFailed(
      refusalOf({
        summary: `CircleCI refused to describe pipeline ${input.pipelineId}`,
        status: response.status,
        body,
        nextStep: `Check the pipeline id on https://app.circleci.com/pipelines, then run --reconcile-pipeline <id> again; the pending trigger stays held until a pipeline matches.`,
      }),
    )
  }
  const body = yield* HttpIncomingMessage.schemaBodyJson(PipelineEvidenceBody)(response).pipe(
    Effect.mapError(
      () =>
        new ThrottleFailed({
          message: `CircleCI answered a body this tool cannot read for pipeline ${input.pipelineId}`,
          hint: 'Run --reconcile-pipeline again; the pending trigger stays held until its evidence is read.',
          outcome: 'ambiguous',
        }),
    ),
  )

  return pipelineEvidenceOf({ fallbackId: input.pipelineId, body })
})

const tokenOf = Config.String('CIRCLECI_TOKEN').pipe(Config.withDefault(''))

const apiBaseOf = Config.String('CIRCLECI_API_BASE').pipe(Config.withDefault(DEFAULT_API_BASE))

const reconcileHint =
  'Read https://app.circleci.com/pipelines for the pipeline that attempt created, then run --reconcile-pipeline <id> with its id; the pending trigger stays held until a pipeline matches.'

/**
 * One decision, and only when it can spend: hold the state lock, read the state and the period's spend, decide, then write
 * the in-flight marker before the POST. The marker is replaced by the receipt on a conclusive acceptance or refusal and
 * kept on an ambiguous one, so a process that dies mid-POST leaves a state the next run refuses to spend past.
 */
const once = Effect.fn('ci throttle decide')(function* (input: { readonly options: Options; readonly apiBase: string }) {
  const options = input.options
  const now = new Date()
  const main = yield* readMain({ repo: options.repo })
  return yield* withStateLock({
    path: lockPathOf(options.stateFile),
    body: Effect.gen(function* () {
      const state = yield* readState({ file: options.stateFile })
      const token = yield* tokenOf
      const credits =
        token === ''
          ? unreadReading("CIRCLECI_TOKEN is unset, so this period's spend cannot be read")
          : yield* creditsThisPeriod({
              token,
              projectSlug: options.projectSlug,
              workflowName: DEFAULT_WORKFLOW_NAME,
              periodStart: options.periodStart ?? periodStartOf(now),
              apiBase: input.apiBase,
            })
      const decision = decide({
        now,
        mainSha: main.sha,
        mainCommittedAt: main.committedAt,
        lastTriggered: lastTriggeredOf(state),
        inFlight: inFlightOf(state),
        write: token !== '',
        credits,
        creditsLeft: credits.tag === 'read' ? creditsLeftOf({ planCredits: options.planCredits, used: credits.used }) : options.planCredits,
        daysLeftInPeriod: daysLeftInPeriod(now),
        creditsPerRun: options.creditsPerRun,
        runsToday: runsTodayOf({ state, now }),
        policy: policyOf(options),
      })
      if (!decision.trigger) return yield* Console.log(`no run: ${decision.reason}`)
      if (token === '') {
        yield* Console.log(`would run: ${decision.reason}`)
        return yield* Console.log(
          'no pipeline started: CIRCLECI_TOKEN is unset. next: create a personal API token at https://app.circleci.com/settings/user/tokens, then export CIRCLECI_TOKEN=<token> (or store it with `notre secrets set CIRCLECI_TOKEN`) for the hourly run.',
        )
      }
      const marker = { sha: main.sha, at: now.toISOString() }
      const pending = stateWithInFlight({ state, marker })
      yield* writeState({ file: options.stateFile, state: pending })
      const started = yield* startPipeline({
        token,
        sha: main.sha,
        projectSlug: options.projectSlug,
        definitionId: options.definitionId,
        apiBase: input.apiBase,
      }).pipe(
        // Only a conclusive refusal may drop the marker: an ambiguous reply may have started a pipeline that is spending.
        Effect.catchTag('ThrottleFailed', error =>
          error.outcome === 'not-accepted'
            ? writeState({ file: options.stateFile, state: stateWithoutInFlight(pending) }).pipe(Effect.andThen(Effect.fail(error)))
            : Effect.fail(error),
        ),
      )
      yield* writeState({ file: options.stateFile, state: stateAfterAccepted({ state: pending, marker }) })
      yield* Console.log(`started pipeline ${started} for main ${short(main.sha)}: ${decision.reason}`)
    }),
  })
})

/**
 * A person's evidence for a pending trigger: CircleCI's own record of the pipeline. It must belong to this project, run
 * `main`, be created at or after the attempt, and name a revision; only then is the attempt counted once, with the
 * revision CircleCI reports — the SHA observed before the POST is not assumed to be the branch's checkout.
 */
const reconcile = (input: { readonly options: Options; readonly pipelineId: string; readonly apiBase: string }) =>
  withStateLock({
    path: lockPathOf(input.options.stateFile),
    body: Effect.gen(function* () {
      const state = yield* readState({ file: input.options.stateFile })
      const pending = inFlightOf(state)
      if (pending === null)
        return yield* Console.log(
          `nothing to reconcile: ${input.options.stateFile} holds no in-flight trigger, so every triggered pipeline already has its receipt`,
        )
      const token = yield* tokenOf
      if (token === '')
        return yield* new ThrottleFailed({
          message: `reconciling pipeline ${input.pipelineId} needs CIRCLECI_TOKEN`,
          hint: 'Create a personal API token at https://app.circleci.com/settings/user/tokens, then export CIRCLECI_TOKEN=<token> and run --reconcile-pipeline again; the pending trigger stays held until then.',
        })
      const evidence = yield* readPipeline({ token, apiBase: input.apiBase, pipelineId: input.pipelineId })
      const triggeredAt = new Date(Date.parse(pending.at))
      const problems: string[] = []
      if (evidence.projectSlug !== input.options.projectSlug)
        problems.push(`it belongs to ${evidence.projectSlug === null ? 'no project' : evidence.projectSlug}, not ${input.options.projectSlug}`)
      if (evidence.branch !== 'main') problems.push(`it ran ${evidence.branch === null ? 'no branch' : `branch ${evidence.branch}`}, not main`)
      if (evidence.createdAt === null) problems.push('CircleCI reports no creation time for it')
      else if (!Number.isNaN(triggeredAt.getTime()) && evidence.createdAt.getTime() < triggeredAt.getTime())
        problems.push(`it was created at ${evidence.createdAt.toISOString()}, before the attempt at ${pending.at}`)
      if (evidence.revision === null) problems.push('CircleCI reports no revision for it')
      if (problems.length > 0)
        return yield* new ThrottleFailed({
          message: `pipeline ${input.pipelineId} is not evidence of the trigger for main ${short(pending.sha)}: ${problems.join('; ')}`,
          hint: reconcileHint,
        })
      const createdAt = evidence.createdAt
      const revision = evidence.revision
      if (createdAt === null || revision === null)
        return yield* Effect.die('unreachable: the evidence checks above refused a pipeline without a creation time or revision')
      yield* writeState({
        file: input.options.stateFile,
        state: stateAfterReconcile({
          state,
          triggeredAt,
          pipelineId: evidence.id,
          revision,
          createdAt,
          learnedAt: new Date(),
        }),
      })
      const moved = revision === pending.sha ? '' : `; CircleCI checked out ${short(revision)}, not the ${short(pending.sha)} observed before the POST`
      yield* Console.log(
        `reconciled pipeline ${input.pipelineId} for main ${short(revision)} (state ${evidence.state ?? 'unread'}, created ${createdAt.toISOString()}): the attempt at ${pending.at} is accepted and counted once${moved}`,
      )
    }),
  })

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const path = yield* Path.Path
  const home = yield* Config.String('HOME').pipe(Config.withDefault('.'))
  const parsed = parseArgs({
    args,
    repo: path.resolve(import.meta.dirname, '../..'),
    stateFile: path.join(home, '.cache/notrecode/ci-throttle.json'),
  })
  if (parsed.tag === 'help') return yield* Console.log(usage)
  if (parsed.tag === 'problem') return yield* new ThrottleFailed({ message: parsed.problem, hint: usage })
  const apiBase = yield* apiBaseOf
  if (parsed.tag === 'reconcile') return yield* reconcile({ options: parsed.options, pipelineId: parsed.id, apiBase })
  return yield* once({ options: parsed.options, apiBase })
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
