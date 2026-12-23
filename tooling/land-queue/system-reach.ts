import { Effect } from 'effect'

/**
 * The system files a change reaches without touching them. The selector answers for the `unit` project alone (no record
 * sees what a child process loaded), so until 2026-12-23 a gate ran a system file only when the line changed the file
 * itself: an edit to `tooling/test-leaks/run-root.ts` landed without `run-root-removal.system.test.ts`, the one test that
 * notices it.
 *
 * Read from the sources: a system file starts from the modules it imports and the paths it names in a string (what it
 * copies, or hands to a child), from the repository root or relative to itself, in any package; from there the relative
 * imports are followed. A change more than `limit` files lead to is one most of its package runs through: only the files
 * that import or name it themselves run then, when those are few, and the gate says how many stay with main's system run.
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
  /** Those of `files` that import or name the change themselves. */
  readonly direct: ReadonlyArray<string>
}

const limit = 3
const relativeImport = /(?:^|[^\w.])(?:import|export)(?!\s+type\b)\s*(?:\(\s*|[\w\s{},*$]*?(?:\bfrom\s*)?)['"](\.{1,2}\/[^'"\n]+)['"]/gu
const namedPath = /['"]((?:apps|packages|plugins|tooling|verification)\/[^'"\s]+)['"]/gu
const relativePath = /['"](\.{1,2}\/[^'"\s]+)['"]/gu
const systemFile = (file: string) => file.endsWith('.system.test.ts')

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
    for (const [start, text] of texts) {
      const named = tracked([...text.matchAll(namedPath)].map(match => match[1] ?? ''))
      const own = new Set([...named, ...pathsIn(start, text, relativePath)])
      const seen = new Set(own)
      const queue = [...own]
      // `queue` grows while it is walked.
      for (const file of queue) {
        if (changed.has(file)) {
          const entry = reached.get(file) ?? { files: [], direct: [] }
          entry.files.push(start)
          if (own.has(file)) entry.direct.push(start)
          reached.set(file, entry)
        }
        for (const next of yield* importsOf(file)) {
          if (seen.has(next)) continue
          seen.add(next)
          queue.push(next)
        }
      }
    }

    return [...reached].map(([file, entry]): ReachedChange => ({ changed: file, ...entry }))
  })

  /** What the gate runs, and what it leaves to main's system run with the reason. */
  static split(reached: ReadonlyArray<ReachedChange>, own: ReadonlySet<string>) {
    const kept = reached.map(entry => (entry.files.length <= limit ? entry.files : entry.direct.length <= limit ? entry.direct : []))
    const run = [...new Set(kept.flat())].filter(file => !own.has(file)).sort()
    const left = reached.flatMap((entry, index) => {
      const rest = entry.files.length - (kept[index]?.length ?? 0)
      return rest === 0 ? [] : [`${entry.changed}: ${String(rest)} system files lead to it, left to main's system run`]
    })

    return { run, left }
  }
}
