import { Effect, Option } from 'effect'
import { Related } from './related.ts'

/**
 * The operations a change joins or leaves: a `contribute(<operation>)` it adds or removes. A test that calls such an
 * operation gets another answer, and no import says so: a second doctor check of the workspace plugin landed with both
 * tests that list the doctor's checks left to main, because they load that plugin only through the built-ins (2026-12-25).
 *
 * It compares how often each operation is contributed to over the whole change, so a contribution that moves to another
 * file joins nothing. What an existing contribution does inside is not seen here.
 */

const contributed = /\bcontribute\(\s*([A-Za-z_$][\w$]*)\s*,?\s*\)\s*\.\s*(\w+)/gu
const specifierOf = (text: string, name: string) =>
  [...text.matchAll(/\b(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]([^'"\n]+)['"]/gu)].flatMap(match => {
    const taken = (match[1] ?? '').split(',').flatMap(entry => {
      const [from = '', to = from] = entry
        .trim()
        .replace(/^type\s+/u, '')
        .split(/\s+as\s+/u)
      return to === name ? [from] : []
    })
    return taken.map(original => ({ original, source: match[2] ?? '' }))
  })[0]
const definitionOf = (text: string, name: string) =>
  new RegExp(`\\bconst ${name.replaceAll('$', '\\$')}\\b[^=\\n]*=\\s*defineOperation\\(\\s*\\{[^}]*?\\bid:\\s*['"]([^'"\\n]+)['"]`, 'u').exec(text)?.[1]

/** How many re-exports are followed from a contribution to the operation it names. */
const hops = 5

interface Edit {
  readonly path: string
  readonly before: Option.Option<string>
  readonly after: Option.Option<string>
}

/** The operation ids the edits join or leave. `text` reads a checkout path; a name nothing defines in sight is left out. */
const of = Effect.fn('test-select joined operations')(function* <R>(input: {
  readonly edits: ReadonlyArray<Edit>
  readonly text: (path: string) => Effect.Effect<Option.Option<string>, never, R>
}) {
  const counts = new Map<string, { readonly name: string; readonly path: string; readonly side: string; count: number }>()
  for (const { path, before, after } of input.edits)
    for (const [text, step] of [
      [before, -1],
      [after, 1],
    ] as const)
      for (const [, name = '', phase = ''] of Option.getOrElse(text, () => '').matchAll(contributed)) {
        const key = `${name}.${phase}`
        const known = counts.get(key) ?? { name, path, side: Option.getOrElse(text, () => ''), count: 0 }
        known.count += step
        counts.set(key, known)
      }

  const resolved = Effect.fnUntraced(function* (from: string, source: string) {
    const folder = /^@notrecode\/([^/]+)/u.exec(source)?.[1]
    const workspaces =
      folder === undefined
        ? []
        : yield* Effect.forEach(['packages', 'plugins', 'apps'], parent =>
            Effect.map(input.text(`${parent}/${folder}/package.json`), text =>
              Option.toArray(text).flatMap(json => Related.workspaceOf(`${parent}/${folder}`, json)),
            ),
          )
    const target = Related.resolver(new Map(workspaces.flat()))(from, source)

    return target._tag === 'Path' ? Option.some(target.path) : Option.none<string>()
  })
  const idOf = Effect.fnUntraced(function* (start: { readonly name: string; readonly path: string; readonly side: string }) {
    let { name, path, side } = start
    for (let hop = 0; hop < hops; hop += 1) {
      const id = definitionOf(side, name)
      if (id !== undefined) return Option.some(id)
      const next = specifierOf(side, name)
      if (next === undefined) return Option.none<string>()
      const target = yield* resolved(path, next.source)
      const text = Option.isNone(target) ? Option.none<string>() : yield* input.text(target.value)
      if (Option.isNone(target) || Option.isNone(text)) return Option.none<string>()
      name = next.original
      path = target.value
      side = text.value
    }

    return Option.none<string>()
  })
  const moved = [...counts.values()].filter(each => each.count !== 0)
  const ids = yield* Effect.forEach(moved, idOf, { concurrency: 8 })

  return new Set(ids.flatMap(Option.toArray))
})

export class JoinedOperations {
  static readonly of = of
  /** The start of the reason a selected file carries; the operation id follows. */
  static readonly reason = Related.joins
}
