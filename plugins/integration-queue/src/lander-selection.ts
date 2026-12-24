import { Option, Schema } from 'effect'

/**
 * What the lander's unit gate reads from the test selector (one-landing-path P16, `unit_tests` in land-git.sh): the
 * answer `tooling/test-select/main.ts --json` wrote to `select.json`, read once. The shape is the selector's `Selection`
 * (`@notrecode/project-checks/contracts`), kept open here: a gated tree whose selector names a newer `added` reason
 * still runs its selection instead of refusing it as undecodable.
 */

const Selected = Schema.TaggedStruct('Selected', {
  files: Schema.Array(Schema.String),
  added: Schema.optionalKey(Schema.Array(Schema.String)),
  fallbacks: Schema.optionalKey(Schema.Array(Schema.String)),
  deferred: Schema.optionalKey(
    Schema.Struct({
      files: Schema.Array(Schema.String),
      seconds: Schema.Number,
      slow: Schema.Array(Schema.String),
      budgetSeconds: Schema.Number,
      refill: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  unrelated: Schema.optionalKey(Schema.Struct({ files: Schema.Array(Schema.String), seconds: Schema.Number })),
  bounded: Schema.optionalKey(Schema.Struct({ reason: Schema.String, paths: Schema.Array(Schema.String) })),
  close: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  direct: Schema.optionalKey(Schema.Struct({ count: Schema.Number, left: Schema.Array(Schema.String) })),
})
const Full = Schema.TaggedStruct('Full', { reason: Schema.String, paths: Schema.optionalKey(Schema.Array(Schema.String)) })
const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Union([Selected, Full])))
const decodeHits = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ hits: Schema.Number })))
const decodeListed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Struct({ file: Schema.String }))))

type Selection = Schema.Schema.Type<typeof Selected> | Schema.Schema.Type<typeof Full>

const uniqueSorted = (files: ReadonlyArray<string>) => [...new Set(files.filter(file => file !== ''))].toSorted()

/**
 * What starting a test file costs on top of its recorded time, on the scale of the records: 0.16 s on m1 at speed 12.7.
 * Fitted on 31 m1 gates that ran on one host (2026-12-23 and 24, load varied): without it 2 of them were priced over
 * 60 s and 20 took longer, with it 19 were.
 */
const fileStartMs = 2000

export const LanderSelection = {
  decode: (text: string) => decodeSelection(text),
  /** Why the selector refused, as the verdict names it: `selector-failed` for an answer it could not read. */
  reason: (selection: Option.Option<Selection>) => {
    const full = Option.getOrElse(selection, (): Selection => ({ _tag: 'Full', reason: 'selector-failed' }))
    if (full._tag === 'Selected') return ''

    return `${full.reason} ${(full.paths ?? []).slice(0, 3).join(',')}`
  },
  /** The tree guards join a selection whose tree's selector did not add them; a re-gate reruns its unit (not system) files. */
  files: (input: {
    readonly files: ReadonlyArray<string>
    readonly added?: ReadonlyArray<string> | undefined
    readonly treeGuards: ReadonlyArray<string>
    readonly regate: ReadonlyArray<string>
  }) =>
    uniqueSorted([
      ...input.files,
      ...((input.added ?? []).includes('tree-guards') ? [] : input.treeGuards),
      ...input.regate.filter(file => !file.endsWith('.system.test.ts')),
    ]),
  /** The direct tests (`close`) among the files a gate runs, nearest first: it runs them first and cuts them last. */
  direct: (input: { readonly files: ReadonlyArray<string>; readonly close?: Readonly<Record<string, number>> | undefined }) => {
    const distance = new Map(Object.entries(input.close ?? {}))

    return input.files.filter(file => distance.has(file)).toSorted((a, b) => (distance.get(a) ?? 0) - (distance.get(b) ?? 0))
  },
  /** What a verdict says of the direct tests no result came from, so nobody reads "passed" as "everything related passed". */
  directNote: (input: { readonly count: number; readonly unrun: ReadonlyArray<string> }) => {
    if (input.unrun.length === 0) return ''
    const named = input.unrun.slice(0, 3).join(' ')
    const more = input.unrun.length > 3 ? ` and ${input.unrun.length - 3} more in direct.unrun` : ''

    return `NOT every related test ran: ${input.unrun.length} of ${input.count} test files that import a changed file, or a file that imports one, did not (${named}${more})`
  },
  note: (input: {
    readonly count: number
    readonly fileMax: string
    readonly added?: ReadonlyArray<string> | undefined
    readonly bounded?: { readonly reason: string; readonly paths: ReadonlyArray<string> } | undefined
    readonly deferred?:
      | {
          readonly files: ReadonlyArray<string>
          readonly seconds: number
          readonly slow: ReadonlyArray<string>
          readonly budgetSeconds: number
          readonly refill?: ReadonlyArray<string> | undefined
        }
      | undefined
    readonly unrelated?: { readonly files: ReadonlyArray<string>; readonly seconds: number } | undefined
    readonly fallbacks?: ReadonlyArray<string> | undefined
  }) => {
    const why =
      [...(input.bounded ? [`bounded ${input.bounded.reason} ${input.bounded.paths.slice(0, 2).join(',')}`] : []), ...(input.added ?? [])].join('+') || 'record'
    const slow =
      input.deferred && input.deferred.slow.length > 0 ? `; slow over ${input.fileMax}s, main-check only: ${input.deferred.slow.slice(0, 3).join(',')}` : ''
    const refill = input.deferred?.refill === undefined ? '' : `, ${input.deferred.refill.length} of them left out with room to spare (test_refill)`
    const deferred = input.deferred
      ? `; deferred ${input.deferred.files.length} (${input.deferred.seconds}s recorded) to main-check over the ${input.deferred.budgetSeconds}s budget${refill}${slow}`
      : ''
    const unrelated = input.unrelated
      ? `; not related ${input.unrelated.files.length} (${input.unrelated.seconds}s recorded): they read nothing that moved`
      : ''
    const fallbacks = (input.fallbacks ?? []).slice(0, 5).join(',')

    return `selected ${input.count} (${why})${deferred}${unrelated}${fallbacks === '' ? '' : `; fallback: ${fallbacks}`}`
  },
  /**
   * Seconds a selection costs one host: recorded durations (3 s for a file with none) and what starting each file costs,
   * over the host's speed.
   */
  work: (input: { readonly durations: ReadonlyMap<string, number>; readonly files: ReadonlyArray<string>; readonly speed: number }) =>
    Math.round(input.files.reduce((sum, file) => sum + (input.durations.get(file) ?? 3000) + fileStartMs, 0) / 1000 / input.speed),
  /** The hits of the cache plan's last line, 0 for a plan it cannot read. */
  cacheHits: (text: string) =>
    decodeHits(text.trim().split('\n').at(-1) ?? '').pipe(
      Option.map(plan => plan.hits),
      Option.getOrElse(() => 0),
    ),
  /** `vitest list --json` files, relative to the root they ran in. */
  listedFiles: (input: { readonly json: string; readonly root: string }) =>
    decodeListed(input.json).pipe(
      Option.map(entries => entries.map(entry => (entry.file.startsWith(`${input.root}/`) ? entry.file.slice(input.root.length + 1) : entry.file))),
      Option.getOrElse((): ReadonlyArray<string> => []),
    ),
} as const
