import { Effect } from 'effect'

/**
 * The strings a change moved (an operation id, a label, a route) and the selected test files that spell one. A test that
 * imports the change through the whole runtime and names the moved string is the one that fails, yet nothing told it from
 * the thousand beside it: renaming `drafts.cursor` left both tests that list the operation ids to main's run (2026-12-23).
 *
 * A test spells a string in its own source, in a JSON file it imports, or in its Vitest snapshot.
 */

const quoted = /'((?:[^'\\\n]|\\.)+)'|"((?:[^"\\\n]|\\.)+)"|`((?:[^`\\$]|\\.)+)`/gu
const importedJson = /\bfrom\s*['"](\.[^'"\n]+\.json)['"]/gu

/** A module path moves with every import, and a short bare word (`read`, `default`) or a name `typeof` answers is in every other test. */
const telling = (literal: string) =>
  !/^(?:undefined$|function$|\.{1,2}\/|@|node:)/u.test(literal) && (literal.length >= 8 || (literal.length >= 4 && /\W/u.test(literal)))

const literalsOf = (text: string) => new Set([...text.matchAll(quoted)].map(match => match[1] ?? match[2] ?? match[3] ?? '').filter(telling))

const beside = (file: string, specifier: string) => {
  const parts = file.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
  }

  return parts.join('/')
}

export class MovedLiterals {
  /** The strings only one side of an edit holds. */
  static of(edits: ReadonlyArray<{ readonly before: string; readonly after: string }>): ReadonlySet<string> {
    const before = new Set(edits.flatMap(edit => [...literalsOf(edit.before)]))
    const after = new Set(edits.flatMap(edit => [...literalsOf(edit.after)]))
    return before.symmetricDifference(after)
  }

  /** Per test file that spells a moved string, the first one it spells. `text` reads a checkout path, `''` when there is none. */
  static readonly spelledBy = Effect.fnUntraced(function* <R>(input: {
    readonly literals: ReadonlySet<string>
    readonly files: ReadonlyArray<string>
    readonly text: (file: string) => Effect.Effect<string, never, R>
  }) {
    if (input.literals.size === 0) return new Map<string, string>()
    const literals = [...input.literals]
    const found = yield* Effect.forEach(
      input.files,
      Effect.fnUntraced(function* (file) {
        const own = yield* input.text(file)
        const slash = file.lastIndexOf('/')
        const data = [
          `${file.slice(0, slash)}/__snapshots__/${file.slice(slash + 1)}.snap`,
          ...[...own.matchAll(importedJson)].map(match => beside(file, match[1] ?? '')),
        ]
        const texts = [own, ...(yield* Effect.forEach(data, input.text))]
        const spelled = literals.find(literal => texts.some(text => text.includes(literal)))

        return spelled === undefined ? [] : [[file, spelled] as const]
      }),
      { concurrency: 32 },
    )

    return new Map(found.flat())
  })
}
