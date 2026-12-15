/**
 * `runs.simulate` (VISION 7.13): one durable workflow run against an in-memory journal, under virtual time, with the
 * seed deciding which crashes and duplicate signals the schedule injects.
 *
 * Why it exists. `verification/src/checks/runs.ts` proves the journal's write order by crashing a real SQLite journal
 * before every write (the fault sweep, plans/17 R7): minutes of machine time, a scratch database per schedule, and a
 * pass or a fail. This asks the same question of a model of the journal instead of a real one, so the answer is data —
 * the trace, the journal and the end of a seeded schedule — and it costs milliseconds. The same seed gives the same
 * trace byte for byte, which is what lets a person paste a seed into a report and an agent re-run it.
 *
 * What it is not. No kernel boot, no database, no plugin: a workflow's steps are data and its side effects are scripted,
 * which is what makes an answer free and repeatable. `runs.replay` is the other half (a real run, from its real
 * journal); a simulation is what a workflow author reads before a run exists. Nothing here reads a clock: virtual time
 * starts at zero and every step advances it, so the trace of a seed is the same tomorrow and on another machine.
 */
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { Effect, Schema } from 'effect'
import { RunLifecycle } from './run-machine.ts'
import { RunState } from './run-schemas.ts'

const HOUR = 3_600_000
const DAY = 86_400_000
/** The one simulated run; a simulation keeps no rows, so this id never reaches a database. */
const RUN_ID = 'simulated'

type Faults = 'none' | 'crash' | 'signal'
type WorkflowName = 'saga' | 'deploy'

interface ActivityStep {
  readonly _tag: 'activity'
  readonly name: string
  /** The virtual milliseconds the scripted side effect takes. */
  readonly millis: number
}

interface EventStep {
  readonly _tag: 'event'
  readonly name: string
  /** The wait's own timeout: past it the run wakes timed-out, as a durable event wait does. */
  readonly timeoutMillis: number
}

interface TimerStep {
  readonly _tag: 'timer'
  readonly name: string
  readonly millis: number
}

type Step = ActivityStep | EventStep | TimerStep

/** What the journal's results add up to: the run's output comes from the journal, never from the run's memory. */
interface Answers {
  readonly amounts: ReadonlyMap<string, number>
  readonly event: string
}

interface SimulatedWorkflow {
  readonly steps: ReadonlyArray<Step>
  readonly output: (answers: Answers) => typeof Schema.Json.Type
}

const sum = (amounts: ReadonlyMap<string, number>) => [...amounts.values()].reduce((total, amount) => total + amount, 0)

/**
 * Two shapes to crash. `saga` is the fault suite's own scenario (`plugins/runs/test/faults/harness.ts`: two compensable
 * activities around a named event, then two timers), so a seeded schedule here and a swept one there describe the same
 * run; `deploy` is the short one: provision, cool down, smoke test, promote.
 */
const workflows = {
  saga: {
    steps: [
      { _tag: 'activity', name: 'A', millis: 2_000 },
      { _tag: 'event', name: 'go', timeoutMillis: DAY },
      { _tag: 'activity', name: 'B', millis: 3_000 },
      { _tag: 'timer', name: 'settle', millis: HOUR },
      { _tag: 'activity', name: 'C', millis: 1_000 },
      { _tag: 'timer', name: 'cool-down', millis: HOUR },
    ],
    output: answers => ({ event: answers.event, total: sum(answers.amounts) }),
  },
  deploy: {
    steps: [
      { _tag: 'activity', name: 'provision', millis: 5_000 },
      { _tag: 'timer', name: 'cool-down', millis: 300_000 },
      { _tag: 'activity', name: 'smoke', millis: 2_000 },
      { _tag: 'activity', name: 'promote', millis: 1_000 },
    ],
    output: answers => ({ checks: answers.amounts.get('smoke') ?? 0, promoted: true }),
  },
} satisfies Readonly<Record<WorkflowName, SimulatedWorkflow>>

// ---------------------------------------------------------------------------------------------------------------
// The schedule a seed names: when each event arrives, which ones arrive twice, and which write never happens.

interface Script {
  /** Per event step index, the virtual millis after the wait began that the signal arrives; absent means it timed out. */
  readonly arrivals: ReadonlyMap<number, number>
  /** Event steps delivered twice: the second delivery is a duplicate the run must refuse, never apply. */
  readonly duplicated: ReadonlySet<number>
}

/**
 * A seeded generator: the schedule has to come from the seed alone, so nothing here may draw from a clock or a pool.
 * mulberry32: 32 bits of state, one multiply and three shifts per draw, and the same sequence in every process.
 */
const seeded = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

const scriptOf = (workflow: SimulatedWorkflow, seed: number, faults: Faults): Script => {
  const next = seeded(seed)
  const arrivals = new Map<number, number>()
  const duplicated = new Set<number>()
  workflow.steps.forEach((step, index) => {
    if (step._tag !== 'event') return
    // Well inside the wait, so a crash-free schedule always receives its signal rather than timing out: `signal` mode
    // spends the second half of the window on the duplicate instead.
    arrivals.set(
      index,
      Math.floor(next() * (faults === 'signal' ? step.timeoutMillis / 2 : step.timeoutMillis - 1)) +
        (faults === 'signal' ? Math.floor(step.timeoutMillis / 4) : 0),
    )
    // `signal` mode is at-least-once delivery: every named signal arrives twice, whatever the seed.
    if (faults === 'signal') duplicated.add(index)
  })
  return { arrivals, duplicated }
}

// ---------------------------------------------------------------------------------------------------------------
// The in-memory journal: what a restart reads and the only thing that decides where a run resumes.

type WaitEntry = { readonly step: number; readonly write: 'wait'; readonly name: string; readonly result: { readonly until: number } }
type CommitEntry = {
  readonly step: number
  readonly write: 'commit'
  readonly name: string
  readonly result: { readonly step: string; readonly amount: number }
}
type SignalEntry = { readonly step: number; readonly write: 'signal'; readonly name: string; readonly result: { readonly data: string } }
type WakeEntry = {
  readonly step: number
  readonly write: 'wake'
  readonly name: string
  readonly result: { readonly signal: string } | { readonly elapsed: number }
}

type JournalEntry = WaitEntry | CommitEntry | SignalEntry | WakeEntry

interface Trace {
  /** Virtual milliseconds since the simulated boot: the only clock this file has. */
  readonly at: number
  /** Which simulated process lifetime wrote it: 0 is the boot, 1 the boot after a crash. */
  readonly lifetime: number
  readonly kind: 'activity' | 'wait' | 'signal' | 'wake' | 'crash' | 'recover' | 'finish'
  readonly name: string
  readonly outcome: string
}

interface Sim {
  readonly workflow: SimulatedWorkflow
  readonly seed: number
  readonly script: Script
  readonly journal: Array<JournalEntry>
  readonly trace: Array<Trace>
  readonly crashes: Array<{ readonly lifetime: number; readonly at: number; readonly before: string }>
  readonly signals: Array<{ readonly at: number; readonly data: string; readonly delivered: boolean }>
  /** Idempotency keys whose side effect ran: a second execution reconciles instead of repeating the effect. */
  readonly applied: Set<string>
  /** The run's persisted actor snapshot, as the real journal keeps it: one JSON string, restored on every lifetime. */
  snapshot: string
  now: number
  lifetime: number
  /** Journal writes attempted in this lifetime. */
  writes: number
  /** The write of lifetime 0 that never happens, when the schedule arms one. */
  crashAt: number | undefined
}

/** One scripted answer per activity and seed: the run's steps answer the same on every attempt, as a reconciling side effect does. */
const amountOf = (seed: number, index: number) => (seed * 31 + (index + 1) * 17) % 97

const transition = (state: Sim, event: Parameters<typeof RunLifecycle.apply>[1]) => {
  const step = RunLifecycle.apply(state.snapshot, event)
  state.snapshot = step.persisted
  return step
}

/**
 * One journal write. A crash armed at this write ends the lifetime before it lands, which is the window a restart has
 * to survive: the effect happened, the journal never heard of it.
 */
const write = (state: Sim, entry: JournalEntry): boolean => {
  state.writes += 1
  if (state.crashAt === state.writes) {
    state.crashes.push({ lifetime: state.lifetime, at: state.writes, before: `${entry.write} ${entry.name}` })
    state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'crash', name: entry.name, outcome: 'crashed' })
    return false
  }
  state.journal.push(entry)
  return true
}

/** The wait a restart re-parks on: its journaled `until`, not a deadline recomputed from the current time. */
const parkedWait = (state: Sim, step: number): WaitEntry | undefined =>
  state.journal.find((entry): entry is WaitEntry => entry.step === step && entry.write === 'wait')

const activityStep = (state: Sim, step: ActivityStep, index: number): boolean => {
  const key = `${index}:${step.name}`
  const already = state.applied.has(key)
  // The side effect happens before its commit, so a crash between the two leaves the key applied and the journal
  // without the commit: the restart runs the step again and reconciles instead of repeating the effect (I1).
  state.applied.add(key)
  state.now += step.millis
  state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'activity', name: step.name, outcome: already ? 'reconciled' : 'applied' })
  return write(state, { step: index, write: 'commit', name: step.name, result: { step: step.name, amount: amountOf(state.seed, index) } })
}

const wake = (state: Sim, step: EventStep | TimerStep, index: number, result: WakeEntry['result']): boolean => {
  transition(state, { type: 'wake' })
  state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'wake', name: step.name, outcome: 'signal' in result ? 'received' : 'elapsed' })
  return write(state, { step: index, write: 'wake', name: step.name, result })
}

/** The signal an event step's script names: `go` at seed 7 is the same string on every call, duplicate included. */
const signalOf = (seed: number, index: number) => `signal-${(seed + index) % 10}`

const eventStep = (state: Sim, step: EventStep, index: number): boolean => {
  const parked = parkedWait(state, index)
  const until = parked?.result.until ?? state.now + step.timeoutMillis
  if (parked === undefined) {
    // The run parks in `waiting`: the real machine writes the wait and the journal records it, so a restart resumes
    // parked rather than re-deciding to wait.
    transition(state, { type: 'waitRequested', reason: null, key: `event:${step.name}`, kind: 'event', event: step.name, until })
    state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'wait', name: step.name, outcome: 'parked' })
    if (!write(state, { step: index, write: 'wait', name: step.name, result: { until } })) return false
  }
  const arrival = state.script.arrivals.get(index)
  if (arrival === undefined) {
    // The wait lapsed: the run wakes on its own deadline and the body reads a timed-out event.
    state.now = Math.max(state.now, until)
    return wake(state, step, index, { elapsed: until })
  }
  state.now = Math.max(state.now, until - step.timeoutMillis + arrival)
  const data = signalOf(state.seed, index)
  state.signals.push({ at: state.now, data, delivered: true })
  state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'signal', name: step.name, outcome: 'delivered' })
  if (!write(state, { step: index, write: 'signal', name: step.name, result: { data } })) return false
  if (!wake(state, step, index, { signal: data })) return false
  if (!state.script.duplicated.has(index)) return true
  // The duplicate arrives after the run already woke: it is recorded and its wake is refused, so the signal lands once
  // (I3) instead of waking the body twice.
  state.signals.push({ at: state.now, data, delivered: false })
  // A wake is legal only while the run is parked: asking the machine again from `running` would only warn.
  const parkedAgain = RunLifecycle.read(state.snapshot).state === 'waiting'
  if (parkedAgain) transition(state, { type: 'wake' })
  state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'signal', name: step.name, outcome: parkedAgain ? 'delivered' : 'refused' })
  return write(state, { step: index, write: 'signal', name: step.name, result: { data } })
}

const timerStep = (state: Sim, step: TimerStep, index: number): boolean => {
  const parked = parkedWait(state, index)
  const until = parked?.result.until ?? state.now + step.millis
  if (parked === undefined) {
    transition(state, { type: 'waitRequested', reason: null, key: `timer:${step.name}`, kind: 'timer', until, event: null })
    state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'wait', name: step.name, outcome: 'parked' })
    if (!write(state, { step: index, write: 'wait', name: step.name, result: { until } })) return false
  }
  state.now = Math.max(state.now, until)
  return wake(state, step, index, { elapsed: until })
}

/** The steps the journal holds whole: an activity's commit, or a wait with its wake. Healthy entries belong to one step. */
const completedOf = (state: Sim) => {
  let done = 0
  for (let index = 0; index < state.workflow.steps.length; index++) {
    const step = state.workflow.steps[index]
    if (step === undefined) break
    const written = state.journal.filter(entry => entry.step === index).length
    if (written >= (step._tag === 'activity' ? 1 : 2)) done = index + 1
  }
  return done
}

const stepOf = (state: Sim, index: number) => {
  const step = state.workflow.steps[index]
  if (step === undefined) return true
  if (step._tag === 'activity') return activityStep(state, step, index)
  if (step._tag === 'event') return eventStep(state, step, index)
  return timerStep(state, step, index)
}

const finish = (state: Sim) => {
  transition(state, { type: 'finish' })
  state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'finish', name: RUN_ID, outcome: RunLifecycle.read(state.snapshot).state })
}

/** One process lifetime: drive the steps the journal left, and boot again on the other side of a crash. */
const drive = (state: Sim) => {
  if (state.lifetime > 0) state.trace.push({ at: state.now, lifetime: state.lifetime, kind: 'recover', name: RUN_ID, outcome: 'resumed' })
  else transition(state, { type: 'start' })
  for (let index = completedOf(state); index < state.workflow.steps.length; index++) {
    if (stepOf(state, index)) continue
    state.lifetime += 1
    state.writes = 0
    // One crash per schedule: the recovery is what the schedule is asking about, not a second crash.
    state.crashAt = undefined
    drive(state)
    return
  }
  finish(state)
}

/** The run's output, read back from the journal: a recovered run computes it from what committed, not from memory. */
const answersOf = (journal: ReadonlyArray<JournalEntry>): Answers => {
  const amounts = new Map<string, number>()
  let event = 'timed-out'
  for (const entry of journal) {
    if (entry.write === 'commit') amounts.set(entry.name, entry.result.amount)
    if (entry.write === 'wake' && 'signal' in entry.result) event = entry.result.signal
  }
  return { amounts, event }
}

interface Run {
  readonly workflow: SimulatedWorkflow
  readonly workflowName: WorkflowName | 'custom'
  readonly seed: number
  readonly faults: Faults
  readonly script: Script
  readonly crashAt: number | undefined
}

const runOf = (options: Run) => {
  const state: Sim = {
    workflow: options.workflow,
    seed: options.seed,
    script: options.script,
    journal: [],
    trace: [],
    crashes: [],
    signals: [],
    applied: new Set(),
    snapshot: RunLifecycle.initial(RUN_ID).persisted,
    now: 0,
    lifetime: 0,
    writes: 0,
    crashAt: options.crashAt,
  }
  drive(state)
  const view = RunLifecycle.read(state.snapshot)
  return {
    workflow: options.workflowName,
    seed: options.seed,
    faults: options.faults,
    state: view.state,
    reason: view.reason,
    output: options.workflow.output(answersOf(state.journal)),
    journal: state.journal,
    trace: state.trace,
    crashes: state.crashes,
    signals: state.signals,
    virtualMillis: state.now,
  }
}

type Report = ReturnType<typeof runOf>

/**
 * Which journal write never happens: the seed's pick among the run's own activity commits — the windows where a crash
 * can repeat or lose a side effect, which is the question the fault sweep answers write by write.
 */
const crashAtOf = (options: Omit<Run, 'crashAt'>): number => {
  const clean = runOf({ ...options, crashAt: undefined })
  const commits = clean.journal.flatMap((entry, index) => (entry.write === 'commit' ? [index + 1] : []))
  const next = seeded(options.seed ^ 0x9e3779b9)
  return commits[Math.floor(next() * commits.length)] ?? commits[0] ?? 1
}

const simulate = (input: typeof SimulateInput.Type): Report => {
  const workflowName: WorkflowName | 'custom' = input.workflow ?? 'custom'
  const workflow =
    input.steps === undefined
      ? workflows[input.workflow]
      : { steps: input.steps, output: (answers: Answers) => ({ event: answers.event, total: sum(answers.amounts) }) }
  const faults = input.faults ?? 'none'
  const script = scriptOf(workflow, input.seed, faults)
  const options = { workflow, workflowName, seed: input.seed, faults, script }
  return runOf({ ...options, crashAt: faults === 'crash' ? crashAtOf(options) : undefined })
}

const StepName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))
const Millis = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: DAY * 365 }))
const SimulatedStep = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('activity'), name: StepName, millis: Millis }),
  Schema.Struct({ _tag: Schema.Literal('event'), name: StepName, timeoutMillis: Millis }),
  Schema.Struct({ _tag: Schema.Literal('timer'), name: StepName, millis: Millis }),
])
const SimulateInput = Schema.Union([
  Schema.Struct({
    workflow: Schema.Literals(['saga', 'deploy']),
    steps: Schema.optionalKey(Schema.Never),
    seed: Schema.Int,
    faults: Schema.optionalKey(Schema.Literals(['none', 'crash', 'signal'])),
  }),
  Schema.Struct({
    workflow: Schema.optionalKey(Schema.Never),
    steps: Schema.Array(SimulatedStep).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
    seed: Schema.Int,
    faults: Schema.optionalKey(Schema.Literals(['none', 'crash', 'signal'])),
  }),
]).annotate({ description: 'Choose built-in workflow saga or deploy, or provide 1 to 50 custom steps.' })

const SimulatedWrite = Schema.Struct({
  /** The workflow step the entry belongs to. */
  step: Schema.Int,
  write: Schema.Literals(['commit', 'wait', 'signal', 'wake']),
  name: Schema.String,
  result: Schema.Json,
})

const SimulatedTrace = Schema.Struct({
  /** Virtual milliseconds since the simulated boot; no wall clock is involved. */
  at: Schema.Int,
  /** The simulated process lifetime: 0 is the boot, 1 the boot after the crash. */
  lifetime: Schema.Int,
  kind: Schema.Literals(['activity', 'wait', 'signal', 'wake', 'crash', 'recover', 'finish']),
  name: Schema.String,
  outcome: Schema.String,
})

export const runsSimulate = defineOperation({
  id: 'runs.simulate',
  kind: 'query',
  description:
    'Runs a built-in or custom durable workflow against an in-memory journal under virtual time, with the seed deciding which crash or duplicate signal the schedule injects, and returns its step trace, its journal and its outcome. The same seed gives the same trace byte for byte; a crash changes the trace, never the end. Nothing is persisted, no database, plugin or clock is touched. Read-only.',
  input: SimulateInput,
  output: Schema.Struct({
    workflow: Schema.Literals(['saga', 'deploy', 'custom']),
    seed: Schema.Int,
    faults: Schema.Literals(['none', 'crash', 'signal']),
    /** Where the run ended: the lifecycle machine's own state, read back from its snapshot. */
    state: RunState,
    reason: Schema.NullOr(Schema.String),
    /** The workflow's output, computed from the committed journal alone. */
    output: Schema.Json,
    /** Every journal write, in order: the journal a restart replays instead of re-running effects. */
    journal: Schema.Array(SimulatedWrite),
    /** What happened, in order, across lifetimes. */
    trace: Schema.Array(SimulatedTrace),
    /** The crashes the schedule injected: the lifetime, the write, and the journal entry that never landed. */
    crashes: Schema.Array(Schema.Struct({ lifetime: Schema.Int, at: Schema.Int, before: Schema.String })),
    /** The signals the schedule delivered, duplicates included: `delivered: false` is one the run refused. */
    signals: Schema.Array(Schema.Struct({ at: Schema.Int, data: Schema.String, delivered: Schema.Boolean })),
    /** The virtual milliseconds the run took; a crash costs the re-run of the step it interrupted. */
    virtualMillis: Schema.Int,
  }),
})

/** Contributed by the runs plugin: the simulator is pure, so it needs nothing from the journal or the kernel. */
export const simulateRuns = [
  contribute(runsSimulate).impl({ name: 'simulator', run: (input: Parameters<typeof simulate>[0]) => Effect.sync(() => simulate(input)) }),
]
