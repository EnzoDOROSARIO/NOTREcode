import { Option, Schema } from 'effect'

/**
 * The gate's system step plan (plan item 51): which of the system files a stack reaches run in its gate and which go to
 * the main-system run after the push (fix forward, as Chromium's CQ leaves its slow suites to the post-submit bots). The
 * always files and every file no run has timed yet (a new test is never deferred unproven) run whatever the wall; the
 * timed rest is packed longest first onto the least loaded of `lanes` vitest workers while each lane stays inside
 * `wallSeconds`. A file over `maxFileSeconds` on its own is `slow` and a file that no longer fits is `over-wall`; both
 * are named in the gate note. The book is `<file>\t<millis>` lines, folded from each gate's vitest JSON report.
 */

interface PlanInput {
  readonly files: ReadonlyArray<string>
  readonly always: ReadonlyArray<string>
  /** Milliseconds each file last took, from the book. */
  readonly durations: ReadonlyMap<string, number>
  readonly wallSeconds: number
  readonly lanes: number
  readonly maxFileSeconds: number
  /** What a file the book does not name counts as on its lane. */
  readonly unknownSeconds: number
}

interface Deferred {
  readonly file: string
  readonly seconds: number
  readonly why: 'slow' | 'over-wall'
}

interface Plan {
  readonly run: ReadonlyArray<string>
  readonly deferred: ReadonlyArray<Deferred>
  /** The busiest lane's predicted seconds. */
  readonly wallSeconds: number
}

const VitestReport = Schema.fromJsonString(
  Schema.Struct({
    testResults: Schema.Array(Schema.Struct({ name: Schema.String, startTime: Schema.Number, endTime: Schema.Number })),
  }),
)
const decodeReport = Schema.decodeUnknownOption(VitestReport)

export class SystemPlan {
  static plan(input: PlanInput): Plan {
    const loads = Array.from({ length: Math.max(1, input.lanes) }, () => 0)
    const place = (seconds: number) => {
      const lane = loads.indexOf(Math.min(...loads))
      loads[lane] = (loads[lane] ?? 0) + seconds
    }
    const fits = (seconds: number) => Math.min(...loads) + seconds <= input.wallSeconds
    const wanted = [...new Set([...input.always, ...input.files])]
    const timed: Array<{ readonly file: string; readonly seconds: number }> = []
    const deferred: Array<Deferred> = []
    for (const file of wanted) {
      const millis = input.durations.get(file)
      if (input.always.includes(file) || millis === undefined) place(millis === undefined ? input.unknownSeconds : millis / 1000)
      else timed.push({ file, seconds: millis / 1000 })
    }
    for (const { file, seconds } of [...timed].sort((a, b) => b.seconds - a.seconds)) {
      if (seconds > input.maxFileSeconds) deferred.push({ file, seconds: Math.round(seconds), why: 'slow' })
      else if (!fits(seconds)) deferred.push({ file, seconds: Math.round(seconds), why: 'over-wall' })
      else place(seconds)
    }
    const left = new Set(deferred.map(entry => entry.file))

    return { run: wanted.filter(file => !left.has(file)), deferred, wallSeconds: Math.round(Math.max(...loads)) }
  }

  /** The gate note: empty when the plan defers nothing. */
  static note(plan: Plan) {
    if (plan.deferred.length === 0) return ''
    const named = (why: Deferred['why']) =>
      plan.deferred
        .filter(entry => entry.why === why)
        .map(entry => `${entry.file} (${String(entry.seconds)} s)`)
        .join(', ')
    const parts = [named('slow') === '' ? '' : `slow: ${named('slow')}`, named('over-wall') === '' ? '' : `over the wall: ${named('over-wall')}`]

    return `; system ${String(plan.run.length)} files in ~${String(plan.wallSeconds)} s, ${String(plan.deferred.length)} to main-system, ${parts.filter(part => part !== '').join('; ')}`
  }

  static readDurations(text: string) {
    const durations = new Map<string, number>()
    for (const line of text.split('\n')) {
      const [file = '', millis = ''] = line.split('\t')
      const value = Number(millis)
      if (file !== '' && millis !== '' && Number.isFinite(value) && value >= 0) durations.set(file, value)
    }

    return durations
  }

  static writeDurations(durations: ReadonlyMap<string, number>) {
    return [...durations].map(([file, millis]) => `${file}\t${String(Math.round(millis))}\n`).join('')
  }

  /** The book with one gate's report folded in: files named relative to `root`; a report that does not decode changes nothing. */
  static record(input: { readonly durations: ReadonlyMap<string, number>; readonly results: string; readonly root: string }) {
    const next = new Map(input.durations)
    const report = decodeReport(input.results)
    if (Option.isNone(report)) return next
    const prefix = input.root.endsWith('/') ? input.root : `${input.root}/`
    for (const result of report.value.testResults) {
      const file = result.name.startsWith(prefix) ? result.name.slice(prefix.length) : result.name
      if (result.endTime >= result.startTime) next.set(file, result.endTime - result.startTime)
    }

    return next
  }
}
