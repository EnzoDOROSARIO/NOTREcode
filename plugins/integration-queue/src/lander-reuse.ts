import { Option, Schema } from 'effect'

/**
 * How many checks a gate took from an earlier pass and how many it ran, in the words of the verdict line:
 * `reused 291 of 640 checks (typecheck 282 of 283, regen 0 of 1, test files 9 of 355, system files 0 of 1); gate on Node v24.22.3`.
 *
 * A check is what the gate can reuse on its own: a package's typecheck, a static step, a test file. A step no changed path
 * reaches is no check of this gate. `map` keeps its own cache and does not say when it was served, so it is left out
 * instead of counted as run.
 */

const Report = Schema.Struct({ task: Schema.String, key: Schema.String, hit: Schema.optionalKey(Schema.String) })
const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(Report))
const staticSteps = ['typecheck', 'lint', 'fmt', 'regen', 'features'] as const

interface Count {
  readonly name: string
  readonly reused: number
  readonly all: number
}

const whole = (input: { readonly name: string; readonly reused: boolean }): Count => ({ name: input.name, reused: input.reused ? 1 : 0, all: 1 })
const regated = (log: string) => log.startsWith('regate: reused (')

/** One step from its log: one line per unit from `tooling/cache` (its total has the key `-`), or a plain run. */
const ofStep = (input: { readonly name: string; readonly log: string }): ReadonlyArray<Count> => {
  if (input.log.trim() === '' || input.log.startsWith('steps: skipped (')) return []
  if (regated(input.log)) return [whole({ name: input.name, reused: true })]
  const units = input.log
    .split('\n')
    .flatMap(line => (line.startsWith('{') ? Option.toArray(decodeReport(line)) : []))
    .filter(unit => unit.key !== '-')
  if (units.length === 0) return [whole({ name: input.name, reused: false })]

  return [{ name: input.name, reused: units.filter(unit => unit.hit !== undefined).length, all: units.length }]
}

const ofFiles = (input: { readonly name: string; readonly log: string; readonly ran: number; readonly reused: number }): ReadonlyArray<Count> => {
  if (regated(input.log)) return [whole({ name: input.name, reused: true })]

  return input.ran + input.reused === 0 ? [] : [{ name: input.name, reused: input.reused, all: input.ran + input.reused }]
}

const sum = (counts: ReadonlyArray<number>) => counts.reduce((total, count) => total + count, 0)

export const LanderReuse = {
  staticSteps,
  line: (input: {
    readonly logs: ReadonlyMap<string, string>
    /** Every test file whose line a log of this gate shows. */
    readonly ranFiles: ReadonlyArray<string>
    /** The files the cache plan served. System files have no stored pass. */
    readonly servedFiles: number
    /** The Node this gate ran on: hosts ran versions the repository does not pin and no log said so. */
    readonly node: string
  }) => {
    const log = (name: string) => input.logs.get(name) ?? ''
    const system = input.ranFiles.filter(file => file.endsWith('.system.test.ts')).length
    const counts = [
      ...staticSteps.flatMap(name => ofStep({ name, log: log(name) })),
      ...ofFiles({ name: 'test files', log: log('tests'), ran: input.ranFiles.length - system, reused: input.servedFiles }),
      ...ofFiles({ name: 'system files', log: log('system'), ran: system, reused: 0 }),
    ]
    const parts = counts.map(count => `${count.name} ${count.reused} of ${count.all}`).join(', ')

    return `reused ${sum(counts.map(count => count.reused))} of ${sum(counts.map(count => count.all))} checks${parts === '' ? '' : ` (${parts})`}; gate on Node ${input.node}`
  },
}
