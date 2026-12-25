import { Effect, Option, Schema } from 'effect'

/**
 * The system files a change reaches without touching them. The selector answers for the `unit` project alone (no record
 * sees what a child process loaded), so until 2026-12-23 a gate ran a system file only when the line changed the file
 * itself: an edit to `tooling/test-leaks/run-root.ts` landed without `run-root-removal.system.test.ts`, the one test that
 * notices it.
 *
 * Read from the sources: a system file starts from the modules it imports and the paths it names in a string (what it
 * copies, or hands to a child), from the repository root or relative to itself, in any package; from there the relative
 * imports are followed. An import by package name counts as an import of the file that package exports there.
 *
 * Every system file that imports or names a change itself is one the gate runs, as far as its time goes
 * (`system-plan.ts`; 2026-12-26, landing 3947: 29 of them were left out because more than `limit` led to each change).
 * A file that gets to a change only through other files runs when at most `limit` do: more, and it is a change most of
 * its package runs through. The gate says how many it leaves for that.
 */

interface ReachInput<R> {
  /** Every tracked path. */
  readonly files: ReadonlySet<string>
  readonly changed: ReadonlyArray<string>
  readonly text: (file: string) => Effect.Effect<string, never, R>
}

export interface ReachedChange {
  readonly changed: string
  readonly files: ReadonlyArray<string>
  /** The system files that import or name the change themselves; one that does so by package name is not in `files`. */
  readonly direct: ReadonlyArray<string>
}

const limit = 3
const relativeImport = /(?:^|[^\w.])(?:import|export)(?!\s+type\b)\s*(?:\(\s*|[\w\s{},*$]*?(?:\bfrom\s*)?)['"](\.{1,2}\/[^'"\n]+)['"]/gu
const packageImport = /(?:^|[^\w.])(?:import|export)(?!\s+type\b)\s*(?:\(\s*|[\w\s{},*$]*?(?:\bfrom\s*)?)['"]([@\w][^'"\n]*)['"]/gu
const namedPath = /['"]((?:apps|packages|plugins|tooling|verification)\/[^'"\s]+)['"]/gu
const relativePath = /['"](\.{1,2}\/[^'"\s]+)['"]/gu
const systemFile = (file: string) => file.endsWith('.system.test.ts')

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    exports: Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Struct({ default: Schema.String })]))]),
  }),
)
const decodeManifest = Schema.decodeUnknownOption(Manifest)

/** What a workspace package offers under each name it can be imported by. A manifest without exports offers nothing. */
const exportsOf = (manifest: string, text: string) =>
  Option.match(decodeManifest(text), {
    onNone: () => [],
    onSome: ({ name, exports }) =>
      Object.entries(typeof exports === 'string' ? { '.': exports } : exports).map(
        ([key, target]) => [`${name}${key.slice(1)}`, resolved(manifest, typeof target === 'string' ? target : target.default)] as const,
      ),
  })

/** `specifier` as the module `from` writes it, from the repository root. */
const resolved = (from: string, specifier: string) => {
  const parts = from.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
  }

  return parts.join('/')
}

export class SystemReach {
  /** For each changed file some unchanged system file leads to, those files. */
  static readonly of = Effect.fnUntraced(function* <R>(input: ReachInput<R>) {
    const changed = new Set(input.changed.filter(file => !file.endsWith('.test.ts')))
    if (changed.size === 0) return []
    const imports = new Map<string, ReadonlyArray<string>>()
    const tracked = (paths: ReadonlyArray<string>) => paths.filter(file => input.files.has(file))
    const pathsIn = (from: string, text: string, pattern: RegExp) => tracked([...text.matchAll(pattern)].map(match => resolved(from, match[1] ?? '')))
    const importsOf = Effect.fnUntraced(function* (file: string) {
      const known = imports.get(file)
      if (known !== undefined) return known
      const found = pathsIn(file, yield* input.text(file), relativeImport)
      imports.set(file, found)

      return found
    })
    const reached = new Map<string, { files: Array<string>; direct: Array<string> }>()
    const starts = [...input.files].filter(systemFile).sort()
    const texts = yield* Effect.forEach(starts, start => Effect.map(input.text(start), text => [start, text] as const), { concurrency: 32 })
    const manifests = [...input.files].filter(file => file.endsWith('/package.json'))
    const offered = new Map(
      (yield* Effect.forEach(manifests, manifest => Effect.map(input.text(manifest), text => exportsOf(manifest, text)), { concurrency: 32 })).flat(),
    )
    const entryOf = (file: string) => {
      const entry = reached.get(file) ?? { files: [], direct: [] }
      reached.set(file, entry)

      return entry
    }
    for (const [start, text] of texts) {
      const byName = new Set([...text.matchAll(packageImport)].map(match => offered.get(match[1] ?? '') ?? ''))
      const named = tracked([...text.matchAll(namedPath)].map(match => match[1] ?? ''))
      const own = new Set([...named, ...pathsIn(start, text, relativePath)])
      const seen = new Set(own)
      const queue = [...own]
      // `queue` grows while it is walked.
      for (const file of queue) {
        if (changed.has(file)) {
          const entry = entryOf(file)
          entry.files.push(start)
          if (own.has(file)) entry.direct.push(start)
        }
        for (const next of yield* importsOf(file)) {
          if (seen.has(next)) continue
          seen.add(next)
          queue.push(next)
        }
      }
      // Not followed further: the walk above counts what relative imports lead to, and that count decides the wide changes.
      for (const file of byName) if (changed.has(file) && !own.has(file)) entryOf(file).direct.push(start)
    }

    return [...reached].map(([file, entry]): ReachedChange => ({ changed: file, ...entry }))
  })

  /** What the gate runs, what it leaves for each change, and the files (`through`) no change of the line runs. */
  static split(reached: ReadonlyArray<ReachedChange>, own: ReadonlySet<string>) {
    const kept = reached.map(entry => new Set(entry.files.length <= limit ? [...entry.files, ...entry.direct] : entry.direct))
    const all = new Set(kept.flatMap(files => [...files]))
    const left = reached.flatMap((entry, index) => {
      const rest = entry.files.filter(file => kept[index]?.has(file) !== true).length
      return rest === 0 ? [] : [`${entry.changed}: ${String(rest)} system file(s) lead to it only through other files, not run`]
    })
    const through = [...new Set(reached.flatMap(entry => entry.files))].filter(file => !all.has(file) && !own.has(file)).sort()

    return { run: [...all].filter(file => !own.has(file)).sort(), left, through }
  }

  /** The verdict's clause for the files `split` leaves: empty when it leaves none. */
  static note({ through }: { readonly through: ReadonlyArray<string> }) {
    if (through.length === 0) return ''
    return `; ${String(through.length)} system file(s) that lead to the change only through other files not run (system.reach.log)`
  }
}
