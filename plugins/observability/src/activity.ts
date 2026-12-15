import { type ActivityEntry, activityFailure, activityScan } from '@notrecode/activity/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect } from 'effect'
import { type DecisionEntry, decisionsRecent } from './decisions-contracts.ts'
import { type HealthEntry, healthList } from './health-contracts.ts'
import { type TraceSummary, tracesList } from './traces-contracts.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The observability kinds of the activity timeline, one bounded read each over a read this plugin already serves:
 * `decision` over `decisions.recent`, `health` over `health.list`, `trace` over `traces.list`. Nothing is stored for the
 * timeline; every scan asks its own operation and maps the rows field by field.
 *
 * `decision` and `trace` are host-only kinds (`activityHostOnlyKinds`): their rows name what other participants did
 * without recording which participant did it, so `activity.list` withholds them from a caller that reached the kernel
 * through a server. Attributing them would mean recording the participant on every verdict and every trace.
 */

type ScanInput = typeof activityScan.input.Type

/** Newest first, at most `limit` rows at or after the window; an owner may over-return, `activity.list` re-filters. */
const inWindow = <A>(rows: ReadonlyArray<A>, input: { readonly since: number | null; readonly limit: number }, at: (row: A) => number) =>
  rows.filter(row => input.since === null || at(row) >= input.since).slice(0, input.limit)

const decisionEntry = (entry: DecisionEntry): ActivityEntry => ({
  id: `decision:${entry.sequence}`,
  kind: 'decision',
  at: entry.at,
  // A denial is the one verdict that stopped work; an ask, a defer and an approved allow are informational.
  level: entry.verdict._tag === 'Deny' ? 'warn' : 'info',
  title:
    entry.verdict._tag === 'Allow'
      ? entry.approvedBy === undefined
        ? `${entry.operationId} allowed`
        : `${entry.operationId} approved by ${entry.approvedBy}`
      : `${entry.operationId} ${entry.verdict._tag.toLowerCase()}`,
  detail: entry.verdict._tag === 'Ask' || entry.verdict._tag === 'Deny' ? entry.verdict.reason : null,
  thread: null,
  project: null,
  inspect: 'notre decisions',
})

const healthEntry = (entry: HealthEntry): ActivityEntry => ({
  id: `health:${entry.key}`,
  kind: 'health',
  at: entry.lastAt,
  // A failure still failing is an error; a recovery closes the streak and is informational.
  level: entry.state === 'failing' ? 'error' : 'info',
  title: entry.state === 'failing' ? `${entry.source} keeps failing (${entry.count}×): ${entry.problem}` : `${entry.source} recovered: ${entry.problem}`,
  detail: entry.hint,
  thread: null,
  project: null,
  inspect: 'notre health list',
})

const scanDecisions = (input: ScanInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const { entries } = yield* kernel.invoke(decisionsRecent, { limit: input.limit })

    // decisions.recent answers oldest last: take the newest `limit` of the window.
    return inWindow(entries.toReversed(), input, entry => entry.at).map(decisionEntry)
  }).pipe(Effect.mapError(activityFailure))

const traceEntry = (trace: TraceSummary): ActivityEntry => ({
  id: `trace:${trace.traceId}`,
  kind: 'trace',
  at: trace.startedAt,
  level: 'error',
  title: `${trace.name} failed (${TextKit.plural({ count: trace.errors, one: 'error span' })})`,
  detail: null,
  thread: trace.thread,
  project: null,
  inspect: `notre traces get ${trace.traceId}`,
})

const scanHealth = (input: ScanInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const { entries } = yield* kernel.invoke(healthList, { includeRecovered: true, limit: input.limit })

    return inWindow(entries, input, entry => entry.lastAt).map(healthEntry)
  }).pipe(Effect.mapError(activityFailure))

/** `decision`: the guard verdicts this installation recorded, newest first. Host-only (see the module comment). */
export const decisionsActivity = [whenLoaded(contribute(activityScan).impl({ name: 'activity-decisions', match: { keys: ['decision'] }, run: scanDecisions }))]

const scanTraces = (input: ScanInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const query = { errors: true, limit: input.limit }
    const { traces } = yield* kernel.invoke(tracesList, input.since === null ? query : { ...query, since: input.since })

    return inWindow(traces, input, trace => trace.startedAt).map(traceEntry)
  }).pipe(Effect.mapError(activityFailure))

/** `health`: background failures that would otherwise only be logged, each with its recovery hint. */
export const healthActivity = [whenLoaded(contribute(activityScan).impl({ name: 'activity-health', match: { keys: ['health'] }, run: scanHealth }))]

/** `trace`: traces that hold an error span, so the timeline carries failures and not one row per successful call. */
export const tracesActivity = [whenLoaded(contribute(activityScan).impl({ name: 'activity-traces', match: { keys: ['trace'] }, run: scanTraces }))]
