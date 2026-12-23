#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Runtime, Schema, Stdio } from 'effect'

/**
 * `node tooling/quarantine/load-candidate.ts <receipt.json>`: does a load-only pressure experiment warrant quarantining
 * one test, and if not, which measurement is missing? It reads a hand-written receipt and prints a verdict; it never
 * edits `quarantine.json`, never touches the gate and never runs a test, because a load experiment is correlation, not
 * proof: the entry itself stays a person's decision with an owner, a reason and a plan row.
 *
 * The evidence contract is decoded once with a Schema, so a receipt that is not one fails by name instead of by
 * `undefined` halfway through the arithmetic. Everything below the decode is pure: the same receipt always yields the
 * same verdict, on any machine.
 */

/** A paired trial's two runs: the loaded run and the idle run, in that order. */
const trialOrder = ['loaded', 'idle'] as const

/** What the target test did in one run. `missing` is a result vitest never printed: skipped, or never reached. */
export const LoadResult = Schema.Literals(['pass', 'test-timeout', 'other', 'missing'])
export type LoadResult = typeof LoadResult.Type

/**
 * One sample: the load measured immediately before the run, and what the run then did. `load` is the host's normalized
 * 1-minute load average — its `/proc/loadavg` first field divided by its core count — so 1.5 means "half again as much
 * runnable work as this machine has cores", and a value from another platform or another core count is not comparable.
 */
const LoadSample = Schema.Struct({
  before: Schema.Struct({
    /** `null` when no sample could be taken: an unavailable measurement is not a measurement. */
    load: Schema.NullOr(Schema.Number),
    sampledAt: Schema.DateFromString,
  }),
  result: LoadResult,
  /** The other tests that failed in that same run; a target trial that breaks something else is not evidence. */
  otherFailures: Schema.Array(Schema.String),
})
export type LoadSample = typeof LoadSample.Type

/**
 * The experiment as one subject, repeated: commit, host, toolchain, project, file, test, argument list and worker count
 * must all match, because a run under another one of them is a different experiment and the two cannot be pooled.
 */
const LoadIdentity = Schema.Struct({
  /** The reviewed revision, as a full 40-hex commit: `main` and a short hash are not a revision a reader can check. */
  commit: Schema.String,
  /** The platform and host label the trials share, for example `vibe-linux`; a laptop and a CI box disagree by nature. */
  host: Schema.String,
  vitest: Schema.String,
  project: Schema.String,
  /** Repository-relative test file, as vitest collects it. */
  file: Schema.String,
  name: Schema.String,
  argv: Schema.Array(Schema.String),
  workers: Schema.Int,
})
export type LoadIdentity = typeof LoadIdentity.Type

const LoadTrial = Schema.Struct({ identity: LoadIdentity, loaded: LoadSample, idle: LoadSample })
export type LoadTrial = typeof LoadTrial.Type

export const LoadReceipt = Schema.Struct({ identity: LoadIdentity, trials: Schema.Array(LoadTrial) })
export type LoadReceipt = typeof LoadReceipt.Type

/** The numbers a verdict was decided by, carried in its output so nobody has to guess which band applied. */
export const thresholds = {
  /** A loaded run counts as high pressure at or above this normalized 1-minute load. */
  loadedMin: 1.5,
  /** An idle run counts as low pressure at or below this one. */
  idleMax: 0.75,
  /** How many paired trials a proposal needs: one green rerun is evidence of nothing. */
  trials: 3,
  /** How many of the loaded runs must fail with `TestTimeoutError`; the rest say the flake is rarer than this. */
  loadedTimeouts: 2,
} as const

/** Which rule a reason comes from, so a reader can find the sentence in `README.md` that explains it. */
export type LoadRule = 'trials' | 'identity' | 'sample' | 'load' | 'result' | 'other-failure'

/** One reason a receipt is not a candidate: the rule it broke and the measurement that broke it. */
export interface LoadProblem {
  readonly rule: LoadRule
  readonly detail: string
}

/** The verdict the command prints: the subject, the counts behind it, the thresholds applied and every reason found. */
export interface LoadVerdict {
  readonly subject: string
  readonly candidate: boolean
  readonly trials: number
  readonly loadedTimeouts: number
  readonly thresholds: typeof thresholds
  readonly reasons: ReadonlyArray<LoadProblem>
}

/** Every field a trial has to agree on, compared one by one below. */
const fields: ReadonlyArray<keyof LoadIdentity> = ['commit', 'host', 'vitest', 'project', 'file', 'name', 'workers', 'argv']

/** Field by field, because the pool is only honest when every trial is the same experiment as the receipt's subject. */
const differing = (a: LoadIdentity, b: LoadIdentity): ReadonlyArray<string> => {
  const found: Array<string> = []
  for (const field of fields) {
    if (field === 'argv') {
      if (a.argv.length !== b.argv.length || a.argv.some((arg, index) => arg !== b.argv[index])) found.push('argv')
    } else if (a[field] !== b[field]) found.push(field)
  }
  return found
}

/** The subject in the words a quarantine entry uses: the file, then the test name. */
const subjectOf = (identity: LoadIdentity) => `${identity.file} > ${identity.name}`

/**
 * The evaluation: pure arithmetic over a decoded receipt. Every check writes a reason instead of returning early, so a
 * receipt missing three things names three things.
 */
export const evaluate = (receipt: LoadReceipt): LoadVerdict => {
  const reasons: Array<LoadProblem> = []
  const fail = (rule: LoadRule, detail: string) => reasons.push({ rule, detail })
  const identity = receipt.identity

  if (!/^[0-9a-f]{40}$/u.test(identity.commit)) fail('identity', `commit \`${identity.commit}\` is not the full 40-hex revision that was reviewed`)
  if (identity.host.trim() === '') fail('identity', 'names no host label: the same test on another machine is another experiment')
  if (identity.vitest.trim() === '') fail('identity', 'names no vitest version: a runner upgrade is a different experiment too')
  if (identity.project.trim() === '') fail('identity', 'names no vitest project: `unit` and `system` runs are not interchangeable')
  if (!identity.file.endsWith('.test.ts')) fail('identity', `subject \`${identity.file}\` is not the test file vitest collects`)
  if (identity.name.trim() === '') fail('identity', 'names no test: a file-wide proposal needs every test in the file to be measured')
  if (identity.argv.length === 0) fail('identity', 'records no argv: the experiment has to be one command, repeatable exactly as typed')
  if (!Number.isInteger(identity.workers) || identity.workers < 1)
    fail('identity', `worker count \`${String(identity.workers)}\` is not a run: record how many workers vitest used`)

  if (receipt.trials.length !== thresholds.trials) {
    fail(
      'trials',
      `${receipt.trials.length} paired trial${receipt.trials.length === 1 ? '' : 's'} recorded: ${thresholds.trials} independent trials are needed, each one a loaded run and the idle run after it`,
    )
  }

  // Three copies of one run are one trial, so the samples have to march forward in the order a runner takes them.
  const timeline = receipt.trials.flatMap((trial, index) => trialOrder.map(side => ({ label: `trial ${index + 1} ${side}`, at: trial[side].before.sampledAt })))
  for (const [position, step] of timeline.entries()) {
    const prior = timeline[position - 1]
    if (prior !== undefined && step.at.getTime() <= prior.at.getTime()) {
      fail('sample', `${step.label} was sampled at ${step.at.toISOString()}, not after ${prior.label}: measure each trial again rather than reusing one`)
    }
  }

  let loadedTimeouts = 0
  for (const [index, trial] of receipt.trials.entries()) {
    const where = `trial ${index + 1}`
    const apart = differing(identity, trial.identity)
    if (apart.length > 0) {
      fail('identity', `${where} was measured on a different ${apart.join(', ')}: pool only trials of the one reviewed experiment`)
    }
    for (const side of trialOrder) {
      if (trial[side].before.load === null) fail('sample', `${where} ${side} has no load sample: an unavailable measurement is not a measurement`)
    }
    const loaded = trial.loaded.before.load
    const idle = trial.idle.before.load
    if (loaded !== null && loaded < thresholds.loadedMin) {
      fail('load', `${where} loaded sample ${String(loaded)} is under the ${thresholds.loadedMin} high-pressure floor: the run was not the experiment`)
    }
    if (idle !== null && idle > thresholds.idleMax) {
      fail('load', `${where} idle sample ${String(idle)} is over the ${thresholds.idleMax} low-pressure ceiling: a pass at that load proves nothing`)
    }
    if (trial.loaded.result === 'other') fail('result', `${where} under load failed some other way: an unhandled failure is a bug to fix, not a pressure flake`)
    if (trial.loaded.result === 'missing') fail('result', `${where} under load printed no result: a skipped or absent test was never measured`)
    if (trial.idle.result !== 'pass') fail('result', `the test did not pass at idle in ${where} (${trial.idle.result}): the low-pressure run is the control`)
    if (trial.loaded.result === 'test-timeout' && loaded !== null && loaded >= thresholds.loadedMin) loadedTimeouts += 1
    for (const other of [...trial.loaded.otherFailures, ...trial.idle.otherFailures]) {
      fail('other-failure', `${where} also failed ${other}: a target trial that breaks another test is not evidence about the target`)
    }
  }

  if (loadedTimeouts < thresholds.loadedTimeouts) {
    fail(
      'result',
      `the test timed out under load in ${loadedTimeouts} of ${receipt.trials.length} loaded trial${receipt.trials.length === 1 ? '' : 's'}: ${thresholds.loadedTimeouts} are needed before load is a plausible cause`,
    )
  }

  return {
    subject: subjectOf(identity),
    candidate: reasons.length === 0,
    trials: receipt.trials.length,
    loadedTimeouts,
    thresholds,
    reasons,
  }
}

const usage = [
  'node tooling/quarantine/load-candidate.ts <receipt.json>',
  '',
  'Decide whether a load-only pressure experiment warrants quarantining one test, and name what a receipt lacks.',
  'It reads the receipt and prints a verdict: it never edits tooling/quarantine/quarantine.json and never touches the gate.',
  '',
  'A receipt is a Schema-decoded document: one identity (commit, host, vitest, project, file, test, argv, workers) and',
  `${thresholds.trials} paired trials, each one a loaded run and the idle run after it, each recording the normalized 1-minute`,
  'load measured before it, its sampled time, the result (`pass`, `test-timeout`, `other`, `missing`) and any other failure.',
].join('\n')

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/** The receipt could not be read or is not one: no verdict exists, so the command fails instead of printing `no`. */
class ReceiptError extends Schema.TaggedError<ReceiptError>()('ReceiptError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

/** The hand-edit that turns a candidate into a quarantine entry; this command never does it, and never runs the gate. */
const handEdit =
  'This evidence is correlation, not proof: a person adds the entry to tooling/quarantine/quarantine.json with an owner, a reason and a plans/17-verification-debt.md row.'

/** The verdict as a person reads it: the subject and its identity, the thresholds applied, then the reasons or the yes. */
const report = (input: { readonly receipt: LoadReceipt; readonly verdict: LoadVerdict }): string => {
  const { identity } = input.receipt
  const { verdict } = input
  const head = [
    `load-candidate: ${verdict.subject}`,
    `  reviewed ${identity.commit} on ${identity.host}: vitest ${identity.vitest}, project ${identity.project}, ${String(identity.workers)} workers`,
    `  argv: ${identity.argv.join(' ')}`,
    `  thresholds: normalized 1m load >= ${thresholds.loadedMin} under load and <= ${thresholds.idleMax} at idle; ${thresholds.trials} paired trials; >= ${thresholds.loadedTimeouts} loaded TestTimeoutError`,
    `  trials ${String(verdict.trials)}, loaded test-timeouts ${String(verdict.loadedTimeouts)}`,
  ]
  const outcome = verdict.candidate
    ? ['candidate: yes', handEdit]
    : ['candidate: no', ...verdict.reasons.map(problem => `  [${problem.rule}] ${problem.detail}`), handEdit]
  return [...head, ...outcome].join('\n')
}

const decode = (input: { readonly text: string; readonly file: string }) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(LoadReceipt))(input.text).pipe(
    Effect.mapError(
      cause =>
        new ReceiptError({
          message: `load-candidate: ${input.file} is not a load-evidence receipt: ${cause.message}`,
          hint: 'Run `node tooling/quarantine/load-candidate.ts --help` for the receipt shape, or paste the error into the plan row that tracks the flake.',
        }),
    ),
  )

const judged = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = (yield* (yield* Stdio.Stdio).args)[0] ?? ''
  if (args === '--help' || args === '-h') return yield* Console.log(usage)
  if (args === '') {
    return yield* new UsageError({
      message: 'load-candidate: name the receipt to evaluate: node tooling/quarantine/load-candidate.ts <receipt.json>',
      hint: 'A receipt is a JSON document of paired loaded/idle trials; add --help for its shape. Nothing is measured from the repository.',
    })
  }
  const text = yield* fs.readFileString(args).pipe(
    Effect.mapError(
      cause =>
        new ReceiptError({
          message: `load-candidate: could not read ${args}: ${cause.message}`,
          hint: 'Write the trials to a file and pass its path: `node tooling/quarantine/load-candidate.ts <receipt.json>`. Nothing is measured from the repository.',
        }),
    ),
  )
  const receipt = yield* decode({ text, file: args })
  return yield* Console.log(report({ receipt, verdict: evaluate(receipt) }))
})

/** One line naming what went wrong, one naming the recovery; both errors report themselves, so the runtime prints once. */
const reported = (error: UsageError | ReceiptError) => Effect.andThen(Console.error(`${error.message}\n${error.hint}`), Effect.fail(error))

export const program = judged.pipe(Effect.catchTag('UsageError', reported), Effect.catchTag('ReceiptError', reported))

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
